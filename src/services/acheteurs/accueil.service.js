const {
  Produit, Boutique, Utilisateur, Favori, Avis, PreferenceClient, Categorie, BoutiqueCategorie,
} = require('../../models');
const CategorieService = require('../categories/categorie.service');
const CategorieBoutiqueService = require('../categories/categorieBoutique.service');
const CatalogueService = require('../catalogue/catalogue.service');
const { Op, Sequelize, fn, col } = require('sequelize');
const logger = require('../../utils/logger');
const echecIgnore = require('../../utils/echecIgnore');

/**
 * Accueil personnalisé, orienté BOUTIQUES.
 *
 * L'accueil historique (`AcheteurService.accueil`) listait d'abord des
 * produits. Ici on présente d'abord des boutiques — c'est ce qu'on choisit
 * dans une marketplace locale — et les produits n'apparaissent que pour les
 * boutiques auxquelles le client est abonné.
 *
 * La sélection doit bouger dans le temps. Trois leviers :
 *   1. les centres d'intérêt déclarés (à l'inscription, modifiables) ;
 *   2. les affinités, recalculées à chaque geste réel (consultation d'un
 *      produit, recherche, abonnement, achat) ;
 *   3. une rotation quotidienne, pour qu'un client qui ne fait rien de
 *      spécial ne retrouve pas exactement le même écran chaque matin.
 */

// Poids d'un geste dans le calcul d'affinité. Un achat pèse beaucoup plus
// qu'une simple consultation : c'est le signal le moins ambigu.
const POIDS = {
  vue: 1,
  recherche: 2,
  abonnement: 5,
  achat: 10,
};

// Les affinités s'érodent : sans quoi un intérêt d'il y a six mois pèserait
// autant qu'un intérêt d'hier, et l'accueil se figerait.
const DECROISSANCE = 0.98;

const MAX_RECHERCHES = 20;
const RAYON_DEFAUT_KM = 10;

// Combien de visites font un produit « consulté ».
//
// Cinq, et non une : la première visite d'un produit est souvent celle de son
// propre vendeur ou d'un passant. À un, le rayon « Les plus consultés »
// remonterait des articles que personne n'a vraiment regardés, et dirait donc
// le contraire de son titre. Les ventes, elles, se comptent à partir d'une :
// une vente est une vente.
const SEUIL_VUES = 5;

class AccueilService {
  // ==========================================================
  // PRÉFÉRENCES
  // ==========================================================

  /** Crée la ligne à la volée : tout client connecté en a une. */
  static async _preferences(utilisateurId) {
    const [pref] = await PreferenceClient.findOrCreate({
      where: { utilisateurId },
      defaults: { utilisateurId },
    });
    return pref;
  }

  /**
   * Centres d'intérêt → noms actuels des catégories actives. Accepte des
   * identifiants, des slugs, des noms ou les anciens libellés de
   * l'application ; ce qui ne correspond à rien est écarté.
   */
  static async _normaliserInterets(valeurs) {
    const propres = (Array.isArray(valeurs) ? valeurs : [])
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim())
      .slice(0, 24);
    if (!propres.length) return [];
    const categories = await CategorieBoutiqueService.resoudre(propres);
    return categories.map((c) => c.nom);
  }

  static async getPreferences(utilisateurId) {
    const pref = await this._preferences(utilisateurId);
    return {
      interets: pref.interets || [],
      position: pref.latitude && pref.longitude
        ? { latitude: Number(pref.latitude), longitude: Number(pref.longitude), ville: pref.ville }
        : null,
      recherchesRecentes: pref.recherchesRecentes || [],
    };
  }

  /**
   * Mise à jour depuis l'application : centres d'intérêt choisis à
   * l'inscription, ou position transmise après acceptation de la
   * géolocalisation. Les deux sont indépendants et facultatifs.
   */
  static async majPreferences(utilisateurId, { interets, latitude, longitude, ville }) {
    const pref = await this._preferences(utilisateurId);
    const champs = {};

    if (Array.isArray(interets)) {
      champs.interets = (await this._normaliserInterets(interets)).slice(0, 12);
      // Les centres d'intérêt déclarés amorcent les affinités, sinon un
      // nouveau client verrait un accueil totalement générique.
      const affinites = { ...(pref.affinites || {}) };
      champs.interets.forEach((cat) => {
        affinites[cat] = Math.max(affinites[cat] || 0, POIDS.abonnement);
      });
      champs.affinites = affinites;
    }

    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      champs.latitude = lat;
      champs.longitude = lng;
      champs.positionMajLe = new Date();
    }
    if (typeof ville === 'string' && ville.trim()) champs.ville = ville.trim();

    await pref.update(champs);
    return this.getPreferences(utilisateurId);
  }

  /**
   * Enregistre un geste et fait évoluer l'affinité de la catégorie.
   * Appelé sans await par les autres services : un échec ici ne doit
   * jamais faire échouer l'action de l'utilisateur.
   */
  static async enregistrerAffinite(utilisateurId, categorie, type = 'vue') {
    if (!utilisateurId || !categorie) return;
    try {
      const pref = await this._preferences(utilisateurId);
      const affinites = { ...(pref.affinites || {}) };

      // Érosion de l'existant, puis ajout du geste du jour.
      Object.keys(affinites).forEach((cle) => {
        affinites[cle] = Math.round(affinites[cle] * DECROISSANCE * 100) / 100;
      });
      affinites[categorie] = (affinites[categorie] || 0) + (POIDS[type] || 1);

      await pref.update({ affinites });
    } catch (err) {
      logger.error('accueil.enregistrerAffinite', { message: err.message });
    }
  }

  /**
   * Plusieurs catégories d'un coup — une seule lecture, une seule écriture.
   *
   * Une commande de cinq produits appelait `enregistrerAffinite` cinq fois à
   * la suite : dix requêtes, et cinq lecture-modification-écriture sur la
   * même ligne. Ici l'érosion n'est appliquée qu'une fois, ce qui correspond
   * à la réalité : un achat est UN geste, pas cinq.
   */
  static async enregistrerAffinites(utilisateurId, categories, type = 'vue') {
    const uniques = [...new Set((categories || []).filter(Boolean))];
    if (!utilisateurId || uniques.length === 0) return;
    try {
      const pref = await this._preferences(utilisateurId);
      const affinites = { ...(pref.affinites || {}) };
      Object.keys(affinites).forEach((cle) => {
        affinites[cle] = Math.round(affinites[cle] * DECROISSANCE * 100) / 100;
      });
      for (const categorie of uniques) {
        affinites[categorie] = (affinites[categorie] || 0) + (POIDS[type] || 1);
      }
      await pref.update({ affinites });
    } catch (err) {
      logger.error('accueil.enregistrerAffinites', { message: err.message });
    }
  }

  /**
   * Affinités issues d'un achat : la catégorie de chaque produit commandé.
   * Déplacé depuis le contrôleur de commandes, qui interrogeait lui-même les
   * modèles (une route ne doit parler qu'aux services).
   */
  static async enregistrerAffinitesAchat(acheteurId, items) {
    try {
      const ids = [...new Set((items || []).map((i) => i?.produitId).filter(Boolean))];
      if (!acheteurId || !ids.length) return;
      const produits = await Produit.findAll({
        where: { id: ids },
        attributes: ['id'],
        include: [{ model: Categorie, as: 'categorie', attributes: ['nom'], required: false }],
      });
      await this.enregistrerAffinites(
        acheteurId,
        produits.map((p) => p.categorie?.nom),
        'achat',
      );
    } catch (err) {
      // Personnalisation best-effort : ne bloque jamais une commande.
      logger.error('accueil.enregistrerAffinitesAchat', { message: err.message });
    }
  }

  /** Affinité pour la catégorie d'une boutique (abonnement à ses nouveautés). */
  static async enregistrerAffiniteBoutique(utilisateurId, boutiqueId, type = 'abonnement') {
    try {
      if (!utilisateurId || !boutiqueId) return;
      const boutique = await Boutique.findByPk(boutiqueId, { attributes: ['categorie'] });
      await this.enregistrerAffinite(utilisateurId, boutique?.categorie, type);
    } catch (err) {
      logger.error('accueil.enregistrerAffiniteBoutique', { message: err.message });
    }
  }

  /** Mémorise une recherche : elle nourrit les suggestions du lendemain. */
  static async enregistrerRecherche(utilisateurId, terme) {
    if (!utilisateurId || !terme || !terme.trim()) return;
    try {
      const pref = await this._preferences(utilisateurId);
      const propre = terme.trim().slice(0, 80);
      const precedentes = (pref.recherchesRecentes || [])
        .filter((r) => r.terme?.toLowerCase() !== propre.toLowerCase());
      await pref.update({
        recherchesRecentes: [{ terme: propre, date: new Date() }, ...precedentes]
          .slice(0, MAX_RECHERCHES),
      });
    } catch (err) {
      logger.error('accueil.enregistrerRecherche', { message: err.message });
    }
  }

  // ==========================================================
  // ACCUEIL
  // ==========================================================

  /**
   * Construit l'accueil.
   *
   * @param {object|null} utilisateur  acheteur connecté, ou null (invité)
   * @param {string[]}    interetsInvite centres d'intérêt transmis par un invité
   * @param {number|null} latitude
   * @param {number|null} longitude
   */
  /**
   * Contexte de personnalisation partagé par l'accueil et les pages « Voir
   * tout » : intérêts, affinités et position du client (ou de l'invité).
   */
  static async _contexte({ utilisateur, interetsInvite = [], latitude, longitude }) {
    const utilisateurId = utilisateur?.id || null;
    // L'invité transmet ses choix tels que l'application les connaît —
    // identifiants, slugs, ou anciens libellés ('Mode') : on les ramène aux
    // noms actuels des catégories.
    interetsInvite = await this._normaliserInterets(interetsInvite);

    let interets = interetsInvite;
    let affinites = {};
    let position = { latitude, longitude };
    let recherches = [];

    if (utilisateurId) {
      const pref = await this._preferences(utilisateurId);
      affinites = pref.affinites || {};
      interets = (pref.interets || []).length ? pref.interets : interetsInvite;
      recherches = (pref.recherchesRecentes || []).map((r) => r.terme).filter(Boolean);
      // La position transmise dans la requête est plus fraîche que la
      // dernière enregistrée : elle prime.
      if (position.latitude == null && pref.latitude != null) {
        position = { latitude: Number(pref.latitude), longitude: Number(pref.longitude) };
      }
    } else {
      // Invité : ses choix de l'écran d'accueil font office d'affinités.
      interetsInvite.forEach((cat) => { affinites[cat] = POIDS.abonnement; });
    }

    // Catégories retenues, des plus fortes affinités aux plus faibles.
    const categories = Object.entries(affinites)
      .sort((a, b) => b[1] - a[1])
      .map(([cat]) => cat)
      .slice(0, 6);
    const categoriesRetenues = categories.length ? categories : interets.slice(0, 6);
    return { utilisateurId, position, categoriesRetenues, recherches };
  }

  /**
   * Tout le contenu d'une section de l'accueil (bouton « Voir tout »).
   * Mêmes règles que l'accueil, sans la limite d'un carrousel.
   */
  static async section(cle, params) {
    const { utilisateurId, position, categoriesRetenues, recherches } = await this._contexte(params);
    const limite = Math.min(Math.max(parseInt(params.limit, 10) || 60, 1), 100);
    const boutiques = (elements) => ({ type: 'boutiques', elements });
    const produits = (elements) => ({ type: 'produits', elements });

    switch (cle) {
      case 'promotions':
        return produits((await CatalogueService.promotions({ limit: limite })).produits);
      case 'nouveautes':
        return produits((await CatalogueService.lister({ tri: 'recents', limit: limite })).produits);
      case 'topVentes':
        return produits((await CatalogueService.lister({
          tri: 'ventes', ventesMin: 1, limit: limite,
        })).produits);
      case 'plusConsultes':
        return produits((await CatalogueService.lister({
          tri: 'vues', vuesMin: SEUIL_VUES, limit: limite,
        })).produits);
      case 'produitsPourVous':
        return produits((await this._produitsPourVous(categoriesRetenues, limite)).produits);
      case 'dapresRecherches':
        return produits(await this._produitsDesRecherches(recherches, limite));
      case 'abonnements':
        return produits((await this._sectionAbonnements(utilisateurId, limite)).produits);
      case 'suivies':
        return boutiques(await this._boutiquesSuivies(utilisateurId, limite));
      case 'pourVous':
        return boutiques(await this._boutiquesParCategories(categoriesRetenues, utilisateurId, limite));
      case 'proches':
        return boutiques(await this._boutiquesProches(position.latitude, position.longitude, RAYON_DEFAUT_KM, limite));
      case 'meilleures':
        return boutiques(await this._meilleuresBoutiques(limite));
      case 'nouvelles':
        return boutiques(await this._nouvellesBoutiques(limite));
      case 'aDecouvrir':
        return boutiques(await this._aDecouvrir(categoriesRetenues, limite));
      default:
        return null;
    }
  }

  static async construire(params) {
    // Le contexte et les boutiques suivies ne dépendent pas l'un de l'autre :
    // ils partent ensemble, donc la lecture des favoris ne coûte aucune
    // latence supplémentaire — et elle en économise deux plus bas.
    const [{ utilisateurId, position, categoriesRetenues, recherches }, favoris] =
      await Promise.all([
        this._contexte(params),
        this._favorisOrdonnes(params?.utilisateur?.id || null),
      ]);
    const idsSuivies = new Set(favoris);

    const [
      listeCategories, promotionsBrutes, nouveautesBrutes, produitsPourVous, dapresRecherches,
      abonnements, suivies, pourVous, proches, meilleures, nouvelles, aDecouvrir,
      topVentesBrutes, plusConsultesBrutes,
    ] = await Promise.all([
      CategorieService.getAllCategories().then((r) => r.categories),
      // Produits au format du catalogue : mêmes cartes, même fiche, avec la
      // fin de promotion pour le compte à rebours. On en prend plus que
      // n'en montre le carrousel : le tri personnalisé choisit ensuite.
      CatalogueService.promotions({ limit: 40 }).then((r) => r.produits),
      CatalogueService.lister({ tri: 'recents', limit: 40 }).then((r) => r.produits),
      this._produitsPourVous(categoriesRetenues).then((r) => r.produits),
      this._produitsDesRecherches(recherches),
      // Les deux reçoivent les favoris déjà lus : sans cela, chacune
      // relançait la même requête sur `favori`.
      this._sectionAbonnements(utilisateurId, undefined, favoris),
      this._boutiquesSuivies(utilisateurId, undefined, favoris),
      this._boutiquesParCategories(categoriesRetenues, utilisateurId),
      this._boutiquesProches(position.latitude, position.longitude),
      this._meilleuresBoutiques(),
      this._nouvellesBoutiques(),
      this._aDecouvrir(categoriesRetenues),
      // Les deux rayons classés. Chacun porte son seuil : un « Top des
      // ventes » qui remonte des articles à zéro vente ment sur son titre.
      CatalogueService.lister({ tri: 'ventes', ventesMin: 1, limit: 40 })
        .then((r) => r.produits),
      CatalogueService.lister({ tri: 'vues', vuesMin: SEUIL_VUES, limit: 40 })
        .then((r) => r.produits),
    ]);

    // Promotions et nouveautés pour tout le monde, mais dans l'ordre du
    // client : ses boutiques suivies d'abord, puis ses catégories.
    const promotions = this._prioriser(promotionsBrutes, idsSuivies, categoriesRetenues).slice(0, 12);
    const nouveautes = this._prioriser(nouveautesBrutes, idsSuivies, categoriesRetenues).slice(0, 12);
    const promosSuivies = promotions.filter((p) => idsSuivies.has(p.boutique?.id)).length;

    // Coupés à douze comme les autres carrousels, mais SANS `_prioriser` :
    // voir le commentaire au-dessus des deux sections.
    const topVentes = topVentesBrutes.slice(0, 12);
    const plusConsultes = plusConsultesBrutes.slice(0, 12);

    const sections = [];

    // Les promotions en cours : le premier carrousel, ce qui donne une
    // raison d'ouvrir l'application même sans rien chercher.
    if (promotions.length) {
      sections.push({
        cle: 'promotions',
        titre: 'Promotions du moment',
        // Le client voit pourquoi ces promotions sont en tête.
        ...(promosSuivies
          ? { sousTitre: `${promosSuivies} chez vos boutiques` }
          : categoriesRetenues.length ? { sousTitre: 'Vos catégories d’abord' } : {}),
        type: 'produits',
        elements: promotions,
      });
    }
    // Les produits des catégories choisies à l'inscription (puis des
    // affinités apprises) : sans cette rangée, deux nouveaux clients aux
    // goûts opposés voyaient exactement les mêmes produits en tête.
    if (produitsPourVous.length) {
      sections.push({
        cle: 'produitsPourVous',
        titre: 'Pour vous',
        sousTitre: categoriesRetenues.slice(0, 3).join(' · '),
        type: 'produits',
        elements: produitsPourVous,
      });
    }
    // Ce que le client vient de chercher : la rangée qui bouge le plus vite,
    // d'une recherche à l'autre.
    if (dapresRecherches.length) {
      sections.push({
        cle: 'dapresRecherches',
        titre: 'D’après vos recherches',
        sousTitre: recherches.slice(0, 3).join(' · '),
        type: 'produits',
        elements: dapresRecherches,
      });
    }
    // Des produits dès l'ouverture, même pour un invité sans préférence :
    // un accueil fait seulement de boutiques paraissait vide.
    // Les boutiques suivies passent juste après : c'est la
    // demande explicite du client, pas une suggestion de notre part.
    if (abonnements.produits.length) {
      sections.push({
        cle: 'abonnements',
        titre: 'Chez vos boutiques',
        type: 'produits',
        elements: abonnements.produits,
      });
    }
    if (nouveautes.length) {
      sections.push({
        cle: 'nouveautes',
        titre: 'Nouveautés',
        type: 'produits',
        elements: nouveautes,
      });
    }
    // ── LES DEUX RAYONS CLASSÉS, ET POURQUOI ILS NE SONT PAS PERSONNALISÉS ──
    //
    // `_prioriser` remonterait les boutiques suivies du client en tête. Ce
    // serait une erreur ici : « Top des ventes » est censé dire ce que TOUTE
    // la place achète, et c'est précisément ce qui le rend utile — une
    // découverte, pas un reflet de ses propres habitudes, que les rangées
    // « Chez vos boutiques » et « Pour vous » lui renvoient déjà.
    //
    // Les deux restent donc dans leur ordre brut, et ils sont les mêmes pour
    // tout le monde.
    if (topVentes.length) {
      sections.push({
        cle: 'topVentes',
        titre: 'Top des ventes',
        sousTitre: 'Ce qui part le plus sur SaamBiz',
        type: 'produits',
        elements: topVentes,
      });
    }
    if (plusConsultes.length) {
      sections.push({
        cle: 'plusConsultes',
        titre: 'Les plus consultés',
        type: 'produits',
        elements: plusConsultes,
      });
    }
    // Les boutiques suivies d'abord parmi les boutiques : c'est le choix
    // explicite du client. Placées en tête, elles échappent à la rotation.
    if (suivies.length) {
      sections.push({
        cle: 'suivies',
        titre: 'Vos boutiques suivies',
        type: 'boutiques',
        elements: suivies,
      });
    }
    if (pourVous.length) {
      sections.push({
        cle: 'pourVous',
        titre: 'Sélectionné pour vous',
        sousTitre: categoriesRetenues.slice(0, 3).join(' · '),
        type: 'boutiques',
        elements: pourVous,
      });
    }
    if (proches.length) {
      sections.push({
        cle: 'proches',
        // « Près de chez vous » se mérite : si tout est hors du rayon, la
        // liste est un repli, et le titre doit le dire.
        titre: proches.some((b) => b.distanceKm <= RAYON_DEFAUT_KM)
          ? 'Près de chez vous'
          : 'Les plus proches de vous',
        type: 'boutiques',
        elements: proches,
      });
    }
    if (meilleures.length) {
      sections.push({
        cle: 'meilleures',
        titre: 'Les mieux notées',
        type: 'boutiques',
        elements: meilleures,
      });
    }
    if (nouvelles.length) {
      sections.push({
        cle: 'nouvelles',
        titre: 'Nos boutiques',
        type: 'boutiques',
        elements: nouvelles,
      });
    }
    if (aDecouvrir.length) {
      sections.push({
        cle: 'aDecouvrir',
        titre: 'À découvrir',
        sousTitre: 'En dehors de vos habitudes',
        type: 'boutiques',
        elements: aDecouvrir,
      });
    }

    return {
      invite: !utilisateurId,
      // Rangée de catégories en tête d'accueil (ordre fixé par l'admin).
      categories: listeCategories,
      interets: categoriesRetenues,
      positionConnue: position.latitude != null,
      sections: this._rotationDuJour(sections, utilisateurId),
    };
  }

  /**
   * Fait tourner l'ordre des sections d'un jour à l'autre.
   *
   * Les deux premières restent en place — ce sont les plus pertinentes et
   * les déplacer désorienterait. Les suivantes sont permutées selon le jour
   * et le client, pour que l'accueil respire sans devenir imprévisible.
   */
  static _rotationDuJour(sections, utilisateurId) {
    // Les rangées de produits (promotions, boutiques suivies, nouveautés)
    // gardent leur place en tête ; seules les rangées de boutiques tournent,
    // la première (la plus pertinente) restant fixe.
    const produits = sections.filter((x) => x.type === 'produits');
    const boutiques = sections.filter((x) => x.type !== 'produits');
    if (boutiques.length <= 2) return [...produits, ...boutiques];

    const jour = Math.floor(Date.now() / 86400000);
    const graine = (utilisateurId || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const decalage = (jour + graine) % (boutiques.length - 1);

    const tete = boutiques.slice(0, 1);
    const reste = boutiques.slice(1);
    return [...produits, ...tete, ...reste.slice(decalage), ...reste.slice(0, decalage)];
  }

  // ==========================================================
  // SECTIONS
  // ==========================================================

  /** Boutique visible : active, et rattachée à un vendeur non suspendu. */
  static get _boutiqueVisible() {
    return {
      where: { statut: 'actif' },
      include: [{
        model: Utilisateur,
        as: 'vendeur',
        attributes: ['id', 'prenom', 'nom', 'statutValidation'],
        where: { statut: 'actif' },
        required: true,
      }],
    };
  }

  /** Ajoute le badge de confiance sans exposer l'état interne. */
  static _formater(boutique, extra = {}) {
    const brut = boutique.toJSON ? boutique.toJSON() : boutique;
    return {
      id: brut.id,
      nom: brut.nom,
      slug: brut.slug,
      logo: brut.logo,
      banniere: brut.banniere,
      categorie: brut.categorie,
      localisation: brut.localisation || brut.ville,
      slogan: brut.slogan,
      verifiee: brut.vendeur?.statutValidation === 'approuve',
      ...extra,
    };
  }

  /** Produits des catégories retenues pour le client, les plus vus d'abord. */
  static async _produitsPourVous(categories, limite = 12) {
    if (!categories.length) return { produits: [] };
    return CatalogueService.lister({ categories, tri: 'populaires', limit: limite });
  }

  /**
   * Produits correspondant aux trois dernières recherches, la plus récente
   * d'abord, sans doublon. Vide pour un invité (rien n'est mémorisé).
   */
  static async _produitsDesRecherches(recherches, limite = 12) {
    const termes = (recherches || []).slice(0, 3);
    if (!termes.length) return [];
    const parTerme = await Promise.all(termes.map((q) =>
      CatalogueService.lister({ q, tri: 'populaires', limit: limite })
        .then((r) => r.produits)
        .catch(echecIgnore('produits des dernières recherches', []))));
    // Un produit par terme à tour de rôle, pour ne pas laisser une seule
    // recherche occuper toute la rangée.
    const vus = new Set();
    const melange = [];
    for (let i = 0; melange.length < limite && parTerme.some((l) => l[i]); i++) {
      for (const liste of parTerme) {
        const p = liste[i];
        if (p && !vus.has(p.id)) { vus.add(p.id); melange.push(p); }
      }
    }
    return melange.slice(0, limite);
  }

  /** Identifiants des boutiques suivies (ensemble vide pour un invité). */
  /**
   * Les boutiques suivies par ce client, de la plus récente à la plus
   * ancienne. UNE SEULE LECTURE pour tout l'accueil.
   *
   * Trois sections en avaient besoin — « Vos boutiques », « Chez les
   * boutiques que vous suivez », et le classement des promotions — et
   * chacune interrogeait `favori` de son côté : trois allers-retours
   * identiques, avec le même `where`, à chaque ouverture de l'application.
   * L'ordre est celui de « Vos boutiques » ; les deux autres n'en ont pas
   * besoin et s'en accommodent.
   */
  static async _favorisOrdonnes(utilisateurId) {
    if (!utilisateurId) return [];
    const favoris = await Favori.findAll({
      where: { acheteurId: utilisateurId },
      attributes: ['boutiqueId'],
      order: [['createdAt', 'DESC']],
    });
    return favoris.map((f) => f.boutiqueId);
  }

  /**
   * Range des produits pour un client sans en retirer aucun : ceux de ses
   * boutiques suivies d'abord, puis ceux de ses catégories (la plus forte
   * affinité d'abord), puis le reste. L'ordre d'origine (fin de promotion,
   * date) est conservé à l'intérieur de chaque groupe.
   */
  static _prioriser(produits, idsSuivies, categories) {
    const rangCategorie = new Map(categories.map((c, i) => [c, i]));
    const score = (p) => {
      if (idsSuivies.has(p.boutique?.id)) return 0;
      const r = rangCategorie.get(p.categorie?.nom);
      return r == null ? 1000 : 1 + r;
    };
    return produits
      .map((p, i) => ({ p, i, s: score(p) }))
      .sort((a, b) => a.s - b.s || a.i - b.i)
      .map((x) => x.p);
  }

  /** Boutiques suivies par le client, la dernière suivie d'abord. */
  static async _boutiquesSuivies(utilisateurId, limite = 12, favorisDejaLus) {
    if (!utilisateurId) return [];
    const ordre = favorisDejaLus ?? await this._favorisOrdonnes(utilisateurId);
    if (!ordre.length) return [];
    const base = this._boutiqueVisible;
    const boutiques = await Boutique.findAll({
      ...base,
      where: { ...base.where, id: { [Op.in]: ordre } },
    });
    const parId = new Map(boutiques.map((b) => [b.id, b]));
    return ordre
      .map((id) => parId.get(id))
      .filter(Boolean)
      .slice(0, limite)
      .map((b) => this._formater(b, { suivie: true }));
  }

  /** Derniers produits publiés par les boutiques suivies. */
  static async _sectionAbonnements(utilisateurId, limite = 12, favorisDejaLus) {
    if (!utilisateurId) return { produits: [] };

    const ids = favorisDejaLus ?? await this._favorisOrdonnes(utilisateurId);
    if (!ids.length) return { produits: [] };

    const boutiques = await Boutique.findAll({
      where: { id: { [Op.in]: ids }, statut: 'actif' },
      attributes: ['id', 'nom', 'logo', 'vendeurId'],
    });
    if (!boutiques.length) return { produits: [] };

    const vendeurIds = [...new Set(boutiques.map((b) => b.vendeurId))];
    const produits = await Produit.findAll({
      where: { vendeurId: { [Op.in]: vendeurIds }, disponible: true, statut: 'approuve' },
      include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom', 'slug', 'icone', 'specifications'] }],
      order: [['createdAt', 'DESC']],
      limit: limite,
    });

    return { produits: await CatalogueService._enrichir(produits) };
  }

  /** Identifiants des boutiques rangées dans ces catégories (par nom). */
  static async _liensParNoms(noms) {
    if (!noms.length) return [];
    const categories = await Categorie.findAll({
      where: { nom: { [Op.in]: noms }, active: true },
      attributes: ['id', 'nom'],
    });
    if (!categories.length) return [];
    const nomParId = new Map(categories.map((c) => [c.id, c.nom]));
    const liens = await BoutiqueCategorie.findAll({
      where: { categorieId: { [Op.in]: [...nomParId.keys()] } },
      attributes: ['boutiqueId', 'categorieId'],
    });
    return liens.map((l) => ({ boutiqueId: l.boutiqueId, nom: nomParId.get(l.categorieId) }));
  }

  /** Boutiques rangées dans les catégories pour lesquelles le client a une affinité. */
  static async _boutiquesParCategories(categories, utilisateurId, limite = 12) {
    if (!categories.length) return [];

    const liens = await this._liensParNoms(categories);
    if (!liens.length) return [];

    // Déjà suivies : inutile de les reproposer dans « pour vous ».
    let dejaSuivies = new Set();
    if (utilisateurId) {
      const favoris = await Favori.findAll({
        where: { acheteurId: utilisateurId }, attributes: ['boutiqueId'],
      });
      dejaSuivies = new Set(favoris.map((f) => f.boutiqueId));
    }

    const ids = [...new Set(liens.map((l) => l.boutiqueId))].filter((id) => !dejaSuivies.has(id));
    if (!ids.length) return [];

    const base = this._boutiqueVisible;
    const boutiques = await Boutique.findAll({
      ...base,
      where: { ...base.where, id: { [Op.in]: ids } },
      order: Sequelize.literal('RANDOM()'),
      limit: Math.max(40, limite * 3),
    });
    const parId = new Map(boutiques.map((b) => [b.id, b]));

    // On respecte l'ordre des affinités : la catégorie la plus forte
    // d'abord, puis une par une, pour éviter un bloc monocatégorie. Une
    // boutique rangée dans deux catégories n'apparaît qu'une fois.
    const parCategorie = new Map(categories.map((c) => [c, []]));
    liens.forEach((l) => {
      const b = parId.get(l.boutiqueId);
      if (b) parCategorie.get(l.nom)?.push(b);
    });

    const melange = [];
    const vues = new Set();
    let reste = true;
    for (let i = 0; reste && melange.length < limite; i++) {
      reste = false;
      for (const cat of categories) {
        const b = (parCategorie.get(cat) || [])[i];
        if (!b) continue;
        reste = true;
        if (!vues.has(b.id)) { vues.add(b.id); melange.push(b); }
      }
    }
    return melange.slice(0, limite).map((b) => this._formater(b));
  }

  /**
   * Page d'une catégorie : ses boutiques, les plus proches d'abord si la
   * position est connue, sinon les plus récentes.
   */
  static async boutiquesDeCategorie(idOuSlug, { page = 1, limit = 20, latitude, longitude } = {}) {
    const categorie = await CategorieService.trouver(idOuSlug);
    const taille = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
    const numero = Math.max(parseInt(page, 10) || 1, 1);

    const liens = await BoutiqueCategorie.findAll({
      where: { categorieId: categorie.id }, attributes: ['boutiqueId'],
    });
    const ids = liens.map((l) => l.boutiqueId);
    const enTete = {
      id: categorie.id, nom: categorie.nom, slug: categorie.slug,
      description: categorie.description, icone: categorie.icone, image: categorie.image,
    };
    if (!ids.length) {
      return { categorie: enTete, boutiques: [], pagination: { page: numero, limit: taille, total: 0 } };
    }

    const base = this._boutiqueVisible;
    const where = { ...base.where, id: { [Op.in]: ids } };
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    const positionValide = !isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

    const options = { ...base, where, limit: taille, offset: (numero - 1) * taille, distinct: true };
    if (positionValide) {
      // Coordonnées validées ci-dessus avant interpolation dans le littéral.
      const distance = Sequelize.literal(`CASE WHEN "Boutique"."latitude" IS NULL THEN NULL ELSE
        6371 * acos(LEAST(1, GREATEST(-1,
          cos(radians(${lat})) * cos(radians(CAST("Boutique"."latitude" AS float))) *
          cos(radians(CAST("Boutique"."longitude" AS float)) - radians(${lng})) +
          sin(radians(${lat})) * sin(radians(CAST("Boutique"."latitude" AS float)))
        ))) END`);
      options.attributes = { include: [[distance, 'distance']] };
      options.order = [[Sequelize.literal('distance'), 'ASC NULLS LAST'], ['createdAt', 'DESC']];
    } else {
      options.order = [['createdAt', 'DESC']];
    }

    const { rows, count } = await Boutique.findAndCountAll(options);
    return {
      categorie: enTete,
      boutiques: rows.map((b) => {
        const d = b.get('distance');
        return this._formater(b, d != null ? { distanceKm: Math.round(Number(d) * 10) / 10 } : {});
      }),
      pagination: { page: numero, limit: taille, total: count },
    };
  }

  /** Boutiques les plus proches, si la position est connue. */
  static async _boutiquesProches(latitude, longitude, rayonKm = RAYON_DEFAUT_KM, limite = 12) {
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return [];
    }

    // Coordonnées validées ci-dessus avant interpolation dans le littéral.
    const distance = Sequelize.literal(`
      6371 * acos(
        LEAST(1, GREATEST(-1,
          cos(radians(${lat})) * cos(radians(CAST(latitude AS float))) *
          cos(radians(CAST(longitude AS float)) - radians(${lng})) +
          sin(radians(${lat})) * sin(radians(CAST(latitude AS float)))
        ))
      )
    `);

    const base = this._boutiqueVisible;
    const boutiques = await Boutique.findAll({
      ...base,
      attributes: { include: [[distance, 'distance']] },
      where: {
        ...base.where,
        latitude: { [Op.ne]: null },
        longitude: { [Op.ne]: null },
      },
      order: [[Sequelize.literal('distance'), 'ASC']],
      limit: limite,
    });

    const formatees = boutiques.map((b) => this._formater(b, {
      distanceKm: Math.round(Number(b.get('distance')) * 10) / 10,
    }));

    // Repli : hors des grandes villes, la boutique la plus proche peut être
    // à quarante kilomètres. Mieux vaut la proposer, distance affichée, que
    // de ne rien montrer à quelqu'un qui vient d'activer sa géolocalisation.
    // L'appelant lit les distances pour titrer la section en conséquence.
    const dansLeRayon = formatees.filter((b) => b.distanceKm <= rayonKm);
    return dansLeRayon.length ? dansLeRayon : formatees;
  }

  /** Meilleures notes, à partir d'au moins trois avis. */
  static async _meilleuresBoutiques(limite = 12) {
    const notes = await Avis.findAll({
      attributes: [
        'boutiqueId',
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      group: ['boutiqueId'],
      having: Sequelize.literal('COUNT(id) >= 3'),
      order: [[Sequelize.literal('AVG(note)'), 'DESC']],
      limit: limite,
      raw: true,
    });
    if (!notes.length) return [];

    const base = this._boutiqueVisible;
    const boutiques = await Boutique.findAll({
      ...base,
      where: { ...base.where, id: { [Op.in]: notes.map((n) => n.boutiqueId) } },
    });

    const parId = new Map(notes.map((n) => [n.boutiqueId, n]));
    return boutiques
      .map((b) => this._formater(b, {
        note: Math.round(Number(parId.get(b.id).moyenne) * 10) / 10,
        nombreAvis: Number(parId.get(b.id).total),
      }))
      .sort((a, b) => b.note - a.note);
  }

  static async _nouvellesBoutiques(limite = 10) {
    const base = this._boutiqueVisible;
    const boutiques = await Boutique.findAll({
      ...base,
      order: [['createdAt', 'DESC']],
      limit: limite,
    });
    return boutiques.map((b) => this._formater(b));
  }

  /**
   * Boutiques hors des catégories habituelles du client.
   * Sans cette section, l'accueil se referme peu à peu sur trois catégories
   * et le client ne découvre plus rien.
   */
  static async _aDecouvrir(categoriesConnues, limite = 8) {
    const base = this._boutiqueVisible;
    const connues = [...new Set((await this._liensParNoms(categoriesConnues)).map((l) => l.boutiqueId))];
    const boutiques = await Boutique.findAll({
      ...base,
      where: {
        ...base.where,
        ...(connues.length ? { id: { [Op.notIn]: connues } } : {}),
      },
      order: Sequelize.literal('RANDOM()'),
      limit: limite,
    });
    return boutiques.map((b) => this._formater(b));
  }
}

module.exports = AccueilService;
