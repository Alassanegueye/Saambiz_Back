// services/vitrine/vitrine.service.js
//
// La vitrine : le site web public d'une boutique, servi sur
// saambiz.com/b/<slug>. Tout ici est accessible SANS COMPTE — c'est le point
// de la fonctionnalité : le client d'un vendeur arrive par un lien WhatsApp
// ou un QR code, voit le catalogue et commande, sans rien installer. Ce
// n'est qu'ensuite qu'on lui propose l'application, pour suivre la boutique
// et recevoir ses notifications.
//
// Deux conséquences sur l'écriture de ce service :
//
//   1. Aucune donnée qui ne soit pas destinée au public ne doit sortir d'ici.
//      Le vendeur publie un téléphone et un WhatsApp de boutique ; son email
//      de compte, son statut d'abonnement et ses pièces d'identité ne sont
//      jamais dans une réponse. D'où les listes ATTRIBUTS_* explicites : un
//      `include` sans `attributes` ferait sortir la ligne utilisateur entière.
//
//   2. Les entrées viennent d'inconnus. Les identifiants sont vérifiés,
//      la pagination est plafonnée, et le passage en caisse repasse par
//      CommandeService — qui tient déjà les verrous de stock et la règle
//      « une commande = une boutique ».

const { Op, fn, col, literal } = require('sequelize');
const {
  Boutique, Produit, ProduitImage, Categorie, Utilisateur, Avis,
  Commande, LigneCommande, Promotion, MessageSite,
} = require('../../models');
const NotificationService = require('../notifications/notification.service');
const CommandeService = require('../commandes/commande.service');
const FactureService = require('../facture/facture.service');
const AvisService = require('../avis/avis.service');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../errors/AppError');
const logger = require('../../utils/logger');
const { normaliserTelephone, erreurTelephone } = require('../../utils/telephone');
const { prixDevisesPublics } = require('../../utils/devises');
const { videoPublique } = require('../../utils/video');
const { estEmailValide } = require('../../utils/email');
const choisirDansTable = require('../../utils/choixDansTable');

// Mises en page proposées au vendeur. Trois suffisent à couvrir ce que
// vendent les boutiques sénégalaises : du prêt-à-porter qui se montre en
// grand, de l'électronique qui se compare en liste, et le reste.
const MODELES_VITRINE = ['classique', 'galerie', 'catalogue'];

// Icônes que le vendeur peut poser sur ses catégories et ses avantages. Le
// site et l'application traduisent chaque clé en pictogramme ; une clé
// inconnue est refusée à l'enregistrement.
const ICONES_VITRINE = [
  'tous', 'vetements', 'tshirt', 'chaussures', 'sacs', 'accessoires', 'montres', 'lunettes',
  'bijoux', 'beaute', 'parfums', 'enfants', 'maison', 'meubles', 'cuisine', 'electronique',
  'telephones', 'informatique', 'alimentation', 'boissons', 'sante', 'sport', 'livres',
  'jeux', 'auto', 'outils', 'animaux', 'fleurs', 'couture', 'art', 'autres',
  'livraison', 'paiement', 'service', 'retours', 'qualite', 'cadeau', 'promo', 'garantie',
  'local', 'rapide', 'coeur', 'etoile',
];

// Plafond de pagination : sans lui, `?limit=100000` fait sortir tout le
// catalogue en une requête, sur une route ouverte à tout le monde.
//
// Ces deux valeurs sont propres à la VITRINE WEB, et volontairement
// différentes des dix par page de l'application : la grille du site a trois
// ou quatre colonnes, et douze les remplit sans laisser de rangée bancale.
// Elles portent un nom distinct pour ne plus masquer les constantes du même
// nom dans `utils/paginate`, qui règlent les listes de l'application.
const LIMITE_MAX_VITRINE = 48;
const PRODUITS_PAR_PAGE_VITRINE = 12;

// Ce qu'on publie d'un produit. Rien de plus : ni le vendeurId, ni les
// compteurs internes.
const ATTRIBUTS_PRODUIT = [
  'id', 'nom', 'description', 'prix', 'prix_promo', 'prix_devises', 'image', 'marque',
  'attributs', 'quantite', 'disponible', 'categorieId', 'createdAt', 'videoUrl',
];

// Ce qu'on publie du vendeur : de quoi afficher « Vendu par … », pas plus.
const ATTRIBUTS_VENDEUR = ['id', 'nom', 'prenom', 'statutValidation'];

class VitrineService {

  // ══════════════════════════════════════════════════════════════════
  //  HELPERS
  // ══════════════════════════════════════════════════════════════════

  /**
   * Prix réellement demandé au client.
   *
   * `prix_promo` est le prix soldé et `prix` le prix barré (voir le modèle
   * Produit). La vitrine affiche donc `prix_promo` quand il est renseigné et
   * inférieur — et c'est ce montant que CommandeService facture, sans quoi
   * le site annoncerait un prix et en prélèverait un autre.
   */
  static prixEffectif(produit) {
    const prix = parseFloat(produit.prix);
    const promo = produit.prix_promo != null ? parseFloat(produit.prix_promo) : null;
    return (promo != null && promo > 0 && promo < prix) ? promo : prix;
  }

  /** Forme publique d'un produit, prix déjà résolu pour l'affichage. */
  /**
   * Libellés des variantes (« Pointures disponibles ») et caractéristiques
   * informatives (« État : Neuf ») tirées des spécifications de la
   * catégorie. Sans spécifications (listes), rien n'est ajouté.
   */
  static _caracteristiques(attributs, specifications) {
    if (!Array.isArray(specifications) || !specifications.length) return {};
    const valeurs = attributs || {};
    const libelles = {};
    const caracteristiques = [];
    for (const s of specifications) {
      libelles[s.cle] = s.libelle;
      const v = valeurs[s.cle];
      if (s.type === 'variantes' || v == null || v === '' || v === false) continue;
      let texte;
      if (s.type === 'oui_non') texte = 'Oui';
      else if (s.type === 'nombre') texte = s.unite ? `${v} ${s.unite}` : String(v);
      else texte = String(v);
      caracteristiques.push({ cle: s.cle, libelle: s.libelle, valeur: texte });
    }
    return { libelles, caracteristiques };
  }

  static _exposerProduit(produit) {
    const p = produit.get ? produit.get({ plain: true }) : produit;
    const prix = parseFloat(p.prix);
    const promo = p.prix_promo != null ? parseFloat(p.prix_promo) : null;
    const enPromo = promo != null && promo > 0 && promo < prix;

    return {
      id: p.id,
      nom: p.nom,
      description: p.description,
      // `prix` est ce que le client paie ; `prixBarre` n'est là que pour
      // l'affichage. Le front n'a ainsi aucun calcul de promo à refaire.
      prix: enPromo ? promo : prix,
      prixBarre: enPromo ? prix : null,
      remise: enPromo ? Math.round(((prix - promo) / prix) * 100) : 0,
      // Les mêmes prix en devises que dans l'application, sous la même
      // forme : le site d'une boutique et sa fiche produit dans l'app ne
      // doivent pas annoncer des choses différentes.
      prixDevises: prixDevisesPublics(p.prix_devises),
      image: p.image,
      images: (p.images || []).map((i) => i.url),
      // La vidéo du produit, sous la même forme que dans l'application : le
      // site d'une boutique et sa fiche dans l'app ne doivent pas montrer des
      // choses différentes.
      video: videoPublique(p.videoUrl),
      marque: p.marque,
      attributs: p.attributs || null,
      // On publie « en stock / bientôt épuisé / épuisé », pas le nombre
      // exact : le stock d'un concurrent n'a pas à être lisible en clair.
      disponible: !!p.disponible && p.quantite > 0,
      stockFaible: p.quantite > 0 && p.quantite <= 3,
      categorieId: p.categorieId,
      categorie: p.categorie ? { id: p.categorie.id, nom: p.categorie.nom } : null,
      ...VitrineService._caracteristiques(p.attributs, p.categorie?.specifications),
      nouveaute: p.createdAt ? (Date.now() - new Date(p.createdAt).getTime()) < 14 * 864e5 : false,
    };
  }

  /** Forme publique de la boutique + son thème. */
  static _exposerBoutique(boutique, extra = {}) {
    const b = boutique.get ? boutique.get({ plain: true }) : boutique;
    const modele = MODELES_VITRINE.includes(b.vitrineModele) ? b.vitrineModele : 'classique';

    return {
      id: b.id,
      slug: b.slug,
      nom: b.nom,
      slogan: b.slogan,
      description: b.description,
      logo: b.logo,
      // Comment poser le logo dans l'en-tête : 'rond' (pastille), 'carre'
      // (tuile arrondie), 'bandeau' (pleine largeur, le nom écrit est déjà
      // dedans) ou 'libre' (tel quel). Déduit du logo par l'assistant — un
      // logo rond rogné en carré perd ses bords.
      logoForme: b.vitrineLogoForme || 'libre',
      banniere: b.banniere,
      // Les photos du haut du site, dans l'ordre où elles défilent. Seules
      // les adresses sortent : les identifiants ne servent qu'au vendeur.
      photos: (Array.isArray(b.vitrinePhotos) ? b.vitrinePhotos : [])
        .map((p) => p && p.url)
        .filter((url) => /^https:\/\//i.test(String(url || '')))
        .slice(0, 10),
      categorie: b.categorie,
      ville: b.ville,
      localisation: b.localisation,
      telephone: b.telephone,
      whatsapp: b.whatsapp,
      // Le badge « Boutique vérifiée » vient de la validation du VENDEUR par
      // un administrateur, pas d'un réglage que le vendeur pourrait cocher.
      verifiee: b.vendeur?.statutValidation === 'approuve',
      vendeur: b.vendeur ? { nom: b.vendeur.nom, prenom: b.vendeur.prenom } : null,

      theme: {
        modele,
        // vitrineAccent l'emporte, couleur_theme sert de repli : les
        // boutiques d'avant la vitrine ont déjà choisi une couleur.
        accent: b.vitrineAccent || b.couleur_theme || '#0D1B3D',
        sections: {
          apropos:    b.vitrineSections?.apropos    !== false,
          categories: b.vitrineSections?.categories !== false,
          avis:       b.vitrineSections?.avis       !== false,
          contact:    b.vitrineSections?.contact    !== false,
          nouveautes: b.vitrineSections?.nouveautes !== false,
          meilleures: b.vitrineSections?.meilleures !== false,
        },
      },

      // Avantages et icônes : ce que le vendeur a composé.
      blocs: VitrineService._blocsPublics(b.vitrineBlocs),
      // « Vente en ligne depuis 2024 ».
      depuis: b.createdAt ? new Date(b.createdAt).getFullYear() : null,

      apropos: b.vitrineApropos,
      annonce: b.vitrineAnnonce,
      horaires: b.vitrineHoraires,
      reseaux: b.vitrineReseaux || {},

      // Le client doit savoir avant de remplir son panier si la caisse est
      // ouverte, et s'il pourra payer à la livraison.
      commandeActivee: b.vitrineCommande !== false,
      paiementLivraison: b.vitrinePaiementLivraison !== false,

      ...extra,
    };
  }

  /**
   * Les produits en promo : prix promo renseigné et inférieur au prix (voir
   * prixEffectif), et encore achetables — une remise sur un article épuisé
   * déçoit plus qu'elle n'attire.
   */
  static _filtrePromo() {
    return {
      prix_promo: { [Op.gt]: 0, [Op.lt]: col('Produit.prix') },
      disponible: true,
      quantite: { [Op.gt]: 0 },
    };
  }

  /** La plus forte remise d'abord, puis la plus récente. */
  static _ordrePromo() {
    return [
      [literal('"Produit"."prix_promo" / NULLIF("Produit"."prix", 0)'), 'ASC'],
      ['createdAt', 'DESC'],
    ];
  }

  /**
   * Date de fin de la promotion en cours de chaque produit, pour afficher
   * « Jusqu'au 23 nov. » sur le site. Une seule requête pour toute la liste.
   */
  static async _finsDePromo(produitIds) {
    const ids = [...new Set(produitIds)].filter(Boolean);
    if (!ids.length) return new Map();
    const maintenant = new Date();
    const lignes = await Promotion.findAll({
      where: {
        produitId: ids,
        active: true,
        dateDebut: { [Op.lte]: maintenant },
        dateFin: { [Op.gte]: maintenant },
      },
      attributes: ['produitId', 'dateFin'],
      raw: true,
    });
    const fins = new Map();
    for (const l of lignes) {
      const fin = new Date(l.dateFin);
      if (!fins.has(l.produitId) || fin > fins.get(l.produitId)) fins.set(l.produitId, fin);
    }
    return fins;
  }

  /** Ajoute `finPromo` aux produits exposés qui sont en promo. */
  static _avecFinPromo(produits, fins) {
    return produits.map((p) => (p.prixBarre != null && fins.has(p.id)
      ? { ...p, finPromo: fins.get(p.id).toISOString() }
      : p));
  }

  static _blocsPublics(blocs) {
    const b = blocs && typeof blocs === 'object' ? blocs : {};
    return {
      icones: b.icones && typeof b.icones === 'object' ? b.icones : {},
      avantages: Array.isArray(b.avantages) ? b.avantages : [],
    };
  }

  /**
   * Charge une boutique publiable depuis son slug.
   *
   * Une boutique suspendue par un administrateur, mise en pause par son
   * vendeur, ou dont la vitrine n'est pas publiée, répond 404 et non 403 :
   * l'existence d'une boutique fermée n'a pas à être confirmée à un visiteur.
   */
  static async _chargerBoutique(slug) {
    if (!slug || typeof slug !== 'string' || slug.length > 80) {
      throw new NotFoundError("Cette boutique n'existe pas.");
    }

    const boutique = await Boutique.findOne({
      where: { slug: slug.toLowerCase() },
      include: [{ model: Utilisateur, as: 'vendeur', attributes: ATTRIBUTS_VENDEUR }],
    });

    if (!boutique || boutique.statut !== 'actif' || boutique.vitrineActive === false) {
      throw new NotFoundError("Cette boutique n'existe pas ou n'est plus en ligne.");
    }
    return boutique;
  }

  /** Filtre commun : ce qu'un visiteur a le droit de voir du catalogue. */
  static _filtreCatalogue(vendeurId) {
    return { vendeurId, statut: 'approuve' };
  }

  // ══════════════════════════════════════════════════════════════════
  //  PAGE D'ACCUEIL DE LA BOUTIQUE
  // ══════════════════════════════════════════════════════════════════

  static async accueil(slug) {
    const boutique = await VitrineService._chargerBoutique(slug);
    return VitrineService._accueilDe(boutique);
  }

  /**
   * Aperçu du site pour son vendeur, publié ou non : la page d'accueil telle
   * qu'un client la verrait, plus tout le catalogue (l'aperçu ne peut pas
   * interroger l'API publique d'un site qui n'est pas encore en ligne).
   */
  static async apercu(vendeurId) {
    const boutique = await Boutique.findOne({
      where: { vendeurId },
      include: [{ model: Utilisateur, as: 'vendeur', attributes: ATTRIBUTS_VENDEUR }],
    });
    if (!boutique) throw new NotFoundError("Créez d'abord votre boutique pour ouvrir votre site.");
    const accueil = await VitrineService._accueilDe(boutique);
    const tous = await Produit.findAll({
      where: VitrineService._filtreCatalogue(boutique.vendeurId),
      include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
      attributes: ATTRIBUTS_PRODUIT,
      order: [['createdAt', 'DESC']],
      limit: 200,
    });
    return { ...accueil, catalogue: tous.map(VitrineService._exposerProduit) };
  }

  static async _accueilDe(boutique) {
    const where = VitrineService._filtreCatalogue(boutique.vendeurId);

    const [produits, total, categoriesBrutes, avis, nouveautes, promosBrutes] = await Promise.all([
      // Les produits mis en avant : ce qui se vend d'abord. Un catalogue
      // trié par date met en tête ce que le vendeur a saisi en dernier,
      // pas ce que ses clients achètent.
      Produit.findAll({
        where: { ...where, disponible: true },
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
        attributes: [...ATTRIBUTS_PRODUIT, 'nombre_ventes'],
        order: [['nombre_ventes', 'DESC'], ['vues', 'DESC'], ['createdAt', 'DESC']],
        limit: PRODUITS_PAR_PAGE_VITRINE,
      }),
      Produit.count({ where }),
      // Seules les catégories qui contiennent réellement quelque chose : un
      // filtre qui ne renvoie rien fait douter le visiteur du site entier.
      Produit.findAll({
        where: { ...where, disponible: true },
        attributes: ['categorieId', [fn('COUNT', col('Produit.id')), 'nombre']],
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
        group: ['Produit.categorie_id', 'categorie.id', 'categorie.nom'],
        raw: true,
        nest: true,
      }),
      Avis.findAll({
        where: { boutiqueId: boutique.id },
        include: [{ model: Utilisateur, as: 'acheteur', attributes: ['nom', 'prenom'] }],
        order: [['createdAt', 'DESC']],
        limit: 6,
      }),
      Produit.findAll({
        where: { ...where, disponible: true },
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
        attributes: ATTRIBUTS_PRODUIT,
        order: [['createdAt', 'DESC']],
        // Large exprès : les produits déjà mis en avant sont retirés juste
        // après, et il doit en rester quelque chose.
        limit: PRODUITS_PAR_PAGE_VITRINE + 8,
      }),
      // Les promos du moment, pour la ligne « Nos promos » de l'accueil et
      // le point à côté du lien « Nos promos » du menu.
      Produit.findAll({
        where: { ...where, ...VitrineService._filtrePromo() },
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
        attributes: ATTRIBUTS_PRODUIT,
        order: VitrineService._ordrePromo(),
        limit: PRODUITS_PAR_PAGE_VITRINE,
      }),
    ]);

    // Une boutique qui vient d'ouvrir a six produits. Sans ce retrait, « Les
    // plus demandés » et « Nouveautés » affichent la même chose, et le site
    // paraît tourner en boucle. La section disparaît d'elle-même côté front
    // quand il ne reste rien à y montrer.
    const idsEnAvant = new Set(produits.map((p) => p.id));
    const nouveautesInedites = nouveautes.filter((p) => !idsEnAvant.has(p.id)).slice(0, 8);

    const notes = avis.map((a) => a.note);
    const noteMoyenne = notes.length
      ? Math.round((notes.reduce((s, n) => s + n, 0) / notes.length) * 10) / 10
      : null;

    // Sections du vendeur, dans son ordre, avec les produits visibles qu'il
    // y a placés. Une section vide (produits retirés, épuisés) n'apparaît pas.
    const sectionsPerso = Array.isArray(boutique.vitrineSectionsPerso) ? boutique.vitrineSectionsPerso : [];
    const idsSections = [...new Set(sectionsPerso.flatMap((s) => s.produitIds || []))];
    const produitsSections = idsSections.length
      ? await Produit.findAll({
        where: { ...where, id: idsSections },
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
        attributes: ATTRIBUTS_PRODUIT,
      })
      : [];
    const parId = new Map(produitsSections.map((p) => [p.id, p]));

    // Une seule requête pour les dates de fin de toutes les promos affichées.
    const enPromo = [...produits, ...nouveautes, ...promosBrutes, ...produitsSections]
      .filter((p) => VitrineService.prixEffectif(p) < parseFloat(p.prix))
      .map((p) => p.id);
    const fins = await VitrineService._finsDePromo(enPromo);
    const exposer = (liste) => VitrineService._avecFinPromo(liste.map(VitrineService._exposerProduit), fins);

    const sections = sectionsPerso
      .map((s) => ({
        id: s.id,
        titre: s.titre,
        produits: exposer((s.produitIds || []).map((id) => parId.get(id)).filter(Boolean)),
      }))
      .filter((s) => s.produits.length);

    // Badge « achat vérifié » : même définition que la liste d'avis du
    // tableau de bord et de l'application (service des avis), pour que les
    // trois façades disent la même chose. Calculé à la lecture.
    const avisVerifies = await AvisService.acheteursAvecAchat(
      boutique.vendeurId, avis.map((a) => a.acheteurId),
    );

    return {
      boutique: VitrineService._exposerBoutique(boutique, {
        stats: { produits: total, avis: notes.length, note: noteMoyenne },
      }),
      sections,
      categories: categoriesBrutes
        .filter((c) => c.categorie && c.categorie.id)
        .map((c) => ({ id: c.categorie.id, nom: c.categorie.nom, nombre: Number(c.nombre) })),
      produitsVedettes: exposer(produits),
      // Les promos du moment, la plus forte remise d'abord.
      promos: exposer(promosBrutes),
      nouveautes: exposer(nouveautesInedites),
      // Sections « Nouveautés » et « Meilleures ventes » du site : les dix
      // derniers produits, et ceux qui se sont réellement vendus (une
      // boutique qui démarre n'a pas encore de meilleures ventes).
      derniersProduits: exposer(nouveautes.slice(0, 10)),
      meilleuresVentes: exposer(produits.filter((p) => Number(p.get ? p.get('nombre_ventes') : p.nombre_ventes) > 0)
        .slice(0, 10)),
      avis: avis.map((a) => ({
        id: a.id,
        note: a.note,
        commentaire: a.commentaire,
        date: a.createdAt,
        // Prénom + initiale : de quoi rendre l'avis crédible sans publier
        // l'identité complète d'un client.
        auteur: a.acheteur
          ? `${a.acheteur.prenom || ''} ${(a.acheteur.nom || '').charAt(0)}.`.trim()
          : 'Client',
        achatVerifie: avisVerifies.has(a.acheteurId),
      })),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  //  CATALOGUE
  // ══════════════════════════════════════════════════════════════════

  static async listerProduits(slug, { q, categorie, tri = 'pertinence', page = 1, limit = PRODUITS_PAR_PAGE_VITRINE, promo } = {}) {
    const boutique = await VitrineService._chargerBoutique(slug);

    const l = Math.min(Math.max(parseInt(limit, 10) || PRODUITS_PAR_PAGE_VITRINE, 1), LIMITE_MAX_VITRINE);
    const p = Math.max(parseInt(page, 10) || 1, 1);

    const where = VitrineService._filtreCatalogue(boutique.vendeurId);

    if (q && String(q).trim()) {
      // iLike et non une recherche plein texte : le catalogue d'une boutique
      // se compte en dizaines de produits, un index tsvector n'apporterait
      // rien et coûterait une colonne à maintenir.
      const motif = `%${String(q).trim().slice(0, 60)}%`;
      where[Op.or] = [
        { nom: { [Op.iLike]: motif } },
        { description: { [Op.iLike]: motif } },
        { marque: { [Op.iLike]: motif } },
      ];
    }

    if (categorie && /^[0-9a-f-]{36}$/i.test(String(categorie))) {
      where.categorieId = categorie;
    }

    // « Nos promos » : seulement les produits dont le prix est réduit.
    const enPromo = ['1', 'true', true].includes(promo);
    if (enPromo) Object.assign(where, VitrineService._filtrePromo());

    const ORDRES = {
      pertinence: [['disponible', 'DESC'], ['nombre_ventes', 'DESC'], ['createdAt', 'DESC']],
      nouveaute:  [['createdAt', 'DESC']],
      prix_asc:   [['prix', 'ASC']],
      prix_desc:  [['prix', 'DESC']],
      populaire:  [['vues', 'DESC']],
    };

    const { rows, count } = await Produit.findAndCountAll({
      where,
      include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
      attributes: ATTRIBUTS_PRODUIT,
      // Voir utils/choixDansTable : `ORDRES[tri] ||` laissait passer
      // `tri=constructor` et `tri=__proto__`.
      order: enPromo
        ? VitrineService._ordrePromo()
        : choisirDansTable(ORDRES, tri, ORDRES.pertinence),
      limit: l,
      offset: (p - 1) * l,
      distinct: true,
    });

    const fins = await VitrineService._finsDePromo(
      rows.filter((r) => VitrineService.prixEffectif(r) < parseFloat(r.prix)).map((r) => r.id),
    );

    return {
      produits: VitrineService._avecFinPromo(rows.map(VitrineService._exposerProduit), fins),
      total: count,
      page: p,
      pages: Math.ceil(count / l) || 1,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  //  FICHE PRODUIT
  // ══════════════════════════════════════════════════════════════════

  static async getProduit(slug, produitId) {
    const boutique = await VitrineService._chargerBoutique(slug);

    if (!/^[0-9a-f-]{36}$/i.test(String(produitId || ''))) {
      throw new NotFoundError("Ce produit n'existe pas.");
    }

    const produit = await Produit.findOne({
      // Le vendeurId dans le WHERE, pas seulement l'id : sans lui, l'adresse
      // d'une boutique servirait à lire le produit d'une autre.
      where: { id: produitId, ...VitrineService._filtreCatalogue(boutique.vendeurId) },
      attributes: ATTRIBUTS_PRODUIT,
      include: [
        // Les spécifications donnent les libellés (« Pointures disponibles »)
        // et la liste des caractéristiques affichées sur la fiche.
        { model: Categorie, as: 'categorie', attributes: ['id', 'nom', 'specifications'] },
        { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] },
      ],
      order: [[{ model: ProduitImage, as: 'images' }, 'ordre', 'ASC']],
    });

    if (!produit) throw new NotFoundError("Ce produit n'existe pas ou n'est plus en vente.");

    // La vue est comptée par le contrôleur (VisiteService) : il connaît le
    // navigateur, et donc les robots.

    const similaires = await Produit.findAll({
      where: {
        ...VitrineService._filtreCatalogue(boutique.vendeurId),
        categorieId: produit.categorieId,
        id: { [Op.ne]: produit.id },
        disponible: true,
      },
      attributes: ATTRIBUTS_PRODUIT,
      include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }],
      order: [['nombre_ventes', 'DESC']],
      limit: 4,
    });

    const fins = await VitrineService._finsDePromo([produit.id]);
    const [produitExpose] = VitrineService._avecFinPromo([VitrineService._exposerProduit(produit)], fins);

    return {
      boutique: VitrineService._exposerBoutique(boutique),
      produit: produitExpose,
      similaires: similaires.map(VitrineService._exposerProduit),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  //  PASSAGE EN CAISSE — SANS COMPTE
  // ══════════════════════════════════════════════════════════════════

  /**
   * Normalise un numéro sénégalais pour en faire une clé de recherche
   * stable : « 77 123 45 67 », « +221771234567 » et « 00221771234567 »
   * désignent la même personne et doivent retomber sur le même compte.
   */
  static normaliserTelephone(brut) {
    // Règles communes à toute l'application : utils/telephone.js.
    return normaliserTelephone(brut);
  }

  static estTelephoneValide(tel) {
    return erreurTelephone(tel) === null;
  }

  /**
   * Valide et met en forme les coordonnées du client.
   *
   * Aucun compte n'est créé. Le site d'une boutique existe pour épargner au
   * client cette étape : il laisse son nom et son numéro, il commande. Ces
   * coordonnées sont portées par la commande elle-même — c'est tout ce dont
   * le vendeur a besoin pour rappeler et livrer, et c'est aussi la clé de
   * suivi (référence + téléphone).
   *
   * `commande.acheteurId` est donc facultatif. Un « compte invité » ouvert en
   * coulisse fabriquerait des comptes que personne n'a demandés, avec des
   * adresses email inventées, et ferait coexister deux sortes de comptes.
   */
  static _preparerClient({ nom, prenom, telephone, email }) {
    const tel = VitrineService.normaliserTelephone(telephone);
    if (!VitrineService.estTelephoneValide(tel)) {
      throw new BadRequestError('Le numéro de téléphone est invalide. Exemple : 77 123 45 67.');
    }

    const nomNet = String(nom || '').trim().slice(0, 120);
    const prenomNet = String(prenom || '').trim().slice(0, 120);
    if (nomNet.length < 2 || prenomNet.length < 2) {
      throw new BadRequestError('Indiquez votre prénom et votre nom.');
    }

    // L'email reste facultatif : l'exiger ferait abandonner des commandes
    // pour une information dont le vendeur n'a pas besoin — il appelle.
    const emailNet = String(email || '').trim().toLowerCase();
    const emailValide = emailNet && estEmailValide(emailNet) ? emailNet : null;

    return { nom: nomNet, prenom: prenomNet, telephone: tel, email: emailValide };
  }

  /**
   * Commande passée depuis le site d'une boutique.
   *
   * Le calcul des montants, les verrous de stock et la règle « une commande
   * = une boutique » restent chez CommandeService : cette méthode se limite
   * à identifier le client, vérifier que les produits appartiennent bien à
   * CETTE boutique, et marquer la provenance.
   */
  static async creerCommande(slug, payload = {}) {
    const boutique = await VitrineService._chargerBoutique(slug);

    if (boutique.vitrineCommande === false) {
      throw new ForbiddenError("Cette boutique ne prend pas les commandes en ligne. Contactez-la directement.");
    }

    const { client = {}, items, modeLivraison = 'livraison', modePaiement, adresseLivraison, note } = payload;

    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestError('Votre panier est vide.');
    }
    if (items.length > 30) {
      throw new BadRequestError('Un panier ne peut pas dépasser 30 articles différents.');
    }
    if (!['livraison', 'retrait'].includes(modeLivraison)) {
      throw new BadRequestError('Mode de livraison invalide.');
    }
    if (modeLivraison === 'livraison' && !String(adresseLivraison || '').trim()) {
      throw new BadRequestError('Indiquez une adresse de livraison.');
    }

    // Le paiement en ligne suppose une passerelle branchée sur le compte du
    // vendeur ; sur le site public on s'en tient au paiement à la livraison
    // tant que la boutique l'accepte — c'est aussi ce que le marché attend.
    const paiement = modePaiement === 'en_ligne' ? 'en_ligne' : 'a_la_livraison';
    if (paiement === 'a_la_livraison' && boutique.vitrinePaiementLivraison === false) {
      throw new BadRequestError("Cette boutique n'accepte pas le paiement à la livraison.");
    }

    // Les produits doivent tous venir de CETTE boutique. CommandeService
    // vérifie déjà qu'ils partagent un vendeur, mais pas lequel : sans ce
    // contrôle, le site d'un vendeur servirait à commander chez un autre.
    const ids = [...new Set(items.map((i) => i && i.produitId).filter(Boolean))];
    if (ids.length === 0) throw new BadRequestError('Votre panier est vide.');

    const nbValides = await Produit.count({
      where: { id: { [Op.in]: ids }, ...VitrineService._filtreCatalogue(boutique.vendeurId) },
    });
    if (nbValides !== ids.length) {
      throw new BadRequestError("Un des articles de votre panier n'est plus vendu par cette boutique.");
    }

    const coordonnees = VitrineService._preparerClient(client);

    const commande = await CommandeService.creerCommande({
      // Pas de compte : la commande porte elle-même les coordonnées.
      acheteurId: null,
      client: coordonnees,
      items,
      modeLivraison,
      modePaiement: paiement,
      adresseLivraison: adresseLivraison ? String(adresseLivraison).trim().slice(0, 240) : null,
      numeroTelephone: coordonnees.telephone,
      note: note ? String(note).trim().slice(0, 500) : null,
      origine: 'vitrine',
    });

    return {
      reference: commande.referenceCommande,
      // Le téléphone repart dans la réponse : c'est la clé de suivi, et le
      // client a pu le saisir sous une autre forme que celle enregistrée.
      telephone: coordonnees.telephone,
      montantProduits: commande.montantProduits,
      fraisLivraison: commande.fraisLivraison,
      montantTotal: commande.montantTotal,
      statut: commande.statut,
      modePaiement: commande.modePaiement,
      modeLivraison: commande.modeLivraison,
      boutique: {
        nom: boutique.nom,
        slug: boutique.slug,
        whatsapp: boutique.whatsapp,
        telephone: boutique.telephone,
      },
    };
  }

  // ══════════════════════════════════════════════════════════════════
  //  MESSAGE DEPUIS LA PAGE CONTACT
  // ══════════════════════════════════════════════════════════════════

  /**
   * Le visiteur écrit au vendeur sans compte : son nom (facultatif), son
   * numéro (pour qu'on puisse lui répondre) et son message. Le message
   * rejoint « Messages » chez le vendeur, qui est prévenu par une
   * notification.
   *
   * `site` est un piège à robots : un champ caché que personne ne remplit
   * à la main. S'il l'est, on répond comme si tout s'était bien passé, sans
   * rien enregistrer — un refus apprendrait au robot ce qui le trahit.
   */
  static async envoyerMessage(slug, { nom, telephone, message, site } = {}) {
    const boutique = await VitrineService._chargerBoutique(slug);
    if (site) return { envoye: true };

    const tel = VitrineService.normaliserTelephone(telephone);
    if (!VitrineService.estTelephoneValide(tel)) {
      throw new BadRequestError('Le numéro de téléphone est invalide. Exemple : 77 123 45 67.');
    }
    const contenu = String(message || '').trim();
    if (contenu.length < 2) {
      throw new BadRequestError('Écrivez votre message.');
    }
    if (contenu.length > 2000) {
      throw new BadRequestError('Votre message est trop long (2 000 caractères au plus).');
    }
    const nomNet = String(nom || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120) || null;

    const enregistre = await MessageSite.create({
      vendeurId: boutique.vendeurId,
      nom: nomNet,
      telephone: tel,
      contenu,
    });

    // Prévenir le vendeur ne doit pas faire échouer l'envoi : le message est
    // déjà enregistré, il le verra dans « Messages » de toute façon.
    const extrait = contenu.length > 90 ? `${contenu.slice(0, 87)}…` : contenu;
    NotificationService.creerNotification({
      utilisateurId: boutique.vendeurId,
      titre: `✉️ Message de ${nomNet || 'un visiteur'} via votre site`,
      message: extrait,
      type: 'systeme',
      data: { categorie: 'message_site', messageId: enregistre.id },
    }).catch((err) => logger.warn('vitrine:message_notification', { message: err.message }));

    return { envoye: true };
  }

  // ══════════════════════════════════════════════════════════════════
  //  SUIVI DE COMMANDE — SANS COMPTE (saambiz.com)
  // ══════════════════════════════════════════════════════════════════
  //
  // Le client qui n'a pas l'application suit sa commande sur saambiz.com avec
  // son NUMÉRO DE COMMANDE et le TÉLÉPHONE donné en commandant. Les deux sont
  // exigés pour tout : voir la commande, modifier l'adresse, le téléphone de
  // livraison ou la note tant que la boutique ne l'a pas acceptée, l'annuler
  // tant qu'elle n'est pas en préparation.
  //
  // Le numéro (`CMD-XXXX-XXXX-XXXX`, 60 bits tirés au hasard) ne se devine
  // pas ; le téléphone vérifie que c'est bien la personne qui a commandé.
  // Les anciens numéros (`CMD-2026-XXXXXX`) suivent la même règle.

  static _introuvable() {
    return new NotFoundError('Aucune commande ne correspond à ce numéro. Vérifiez-le : il figure sur la page de confirmation de votre commande.');
  }

  /** Le téléphone de la personne qui a commandé (compte, ou coordonnées laissées sur le site). */
  static _telephonesDuClient(commande) {
    return [
      commande.acheteur && commande.acheteur.telephone,
      commande.clientTelephone,
      // Anciennes commandes du site sans coordonnées client : le numéro de livraison.
      commande.clientTelephone ? null : commande.numeroTelephone,
    ].filter(Boolean);
  }

  /** La commande d'un numéro, après vérification du téléphone de celui qui l'a passée. */
  static async _commandeDuNumero(saisie, telephone) {
    const tel = VitrineService.normaliserTelephone(telephone);
    if (!VitrineService.estTelephoneValide(tel)) {
      throw new BadRequestError('Indiquez le numéro de téléphone utilisé pour passer la commande. Exemple : 77 123 45 67.', { code: 'TELEPHONE_REQUIS' });
    }
    const ref = CommandeService.normaliserReference(saisie)
      || (/^CMD-\d{4}-[0-9A-Z]{6}$/.test(String(saisie || '').trim().toUpperCase().replace(/\s+/g, ''))
        ? String(saisie).trim().toUpperCase().replace(/\s+/g, '')
        : null);
    if (!ref) throw VitrineService._introuvable();

    const commande = await Commande.findOne({
      where: { referenceCommande: ref },
      include: [
        { model: LigneCommande, as: 'lignes' },
        { model: Utilisateur, as: 'acheteur', attributes: ['id', 'telephone'], required: false },
      ],
    });
    if (!commande) throw VitrineService._introuvable();
    if (!VitrineService._telephonesDuClient(commande).includes(tel)) {
      throw new ForbiddenError(
        'Le numéro de téléphone entré ne correspond pas à cette commande. Indiquez celui que vous avez donné en commandant.',
        { code: 'TELEPHONE_INCORRECT' },
      );
    }
    return commande;
  }

  /** Ce que le client voit de sa commande, et ce qu'il peut y faire. */
  static async _vueCommande(commande) {
    const boutique = await Boutique.findOne({
      where: { vendeurId: commande.vendeurId },
      attributes: ['nom', 'slug', 'logo', 'telephone', 'whatsapp', 'vitrineActive'],
    });
    // Commande passée dans l'application : elle se gère dans l'application.
    const sansCompte = !commande.acheteurId;
    return {
      reference: commande.referenceCommande,
      statut: commande.statut,
      statutPaiement: commande.statutPaiement,
      modeLivraison: commande.modeLivraison,
      modePaiement: commande.modePaiement,
      adresseLivraison: commande.adresseLivraison,
      telephone: commande.numeroTelephone || commande.clientTelephone || null,
      note: commande.note || null,
      client: sansCompte ? { prenom: commande.clientPrenom, nom: commande.clientNom } : null,
      montantProduits: commande.montantProduits,
      fraisLivraison: commande.fraisLivraison,
      montantTotal: commande.montantTotal,
      date: commande.createdAt,
      misAJour: commande.updatedAt,
      annulationMotif: commande.statut === 'annulee' ? commande.annulationMotif || null : null,
      lignes: (commande.lignes || []).map((l) => ({
        nom: l.nomProduit,
        image: l.imageProduit,
        prixUnitaire: l.prixUnitaire,
        quantite: l.quantite,
        sousTotal: l.sousTotal,
      })),
      boutique: boutique ? {
        nom: boutique.nom,
        slug: boutique.vitrineActive ? boutique.slug : null,
        logo: boutique.logo,
        telephone: boutique.telephone,
        whatsapp: boutique.whatsapp,
      } : null,
      actions: {
        modifier: sansCompte && commande.statut === 'en_attente',
        annuler: sansCompte && ['en_attente', 'acceptee', 'confirmee'].includes(commande.statut)
          && commande.statutPaiement !== 'paye',
        raison: sansCompte ? null : "Cette commande a été passée dans l'application SaamBiz : gérez-la depuis l'application.",
      },
    };
  }

  /** GET /vitrine/suivi/:reference?telephone= — numéro de commande ET téléphone. */
  static async suivreParNumero(saisie, telephone) {
    const commande = await VitrineService._commandeDuNumero(saisie, telephone);
    return VitrineService._vueCommande(commande);
  }

  /**
   * GET /vitrine/suivi/:reference/facture?telephone= — la pièce d'une commande
   * passée sans compte.
   *
   * Même porte que le suivi : référence ET téléphone, vérifiés par
   * `_commandeDuNumero`, avec le même plafond d'appels. Le client sans compte
   * a droit à sa facture comme celui qui en a un ; ce qu'il n'a pas, c'est un
   * jeton d'authentification, et la paire référence+téléphone en tient lieu.
   */
  static async factureParNumero(saisie, telephone) {
    const commande = await VitrineService._commandeDuNumero(saisie, telephone);
    // `accesVitrine` dit au service de facturation que cette commande-ci a
    // déjà été prouvée. Il ne porte pas d'identité : il ne vaut que pour elle.
    return FactureService.pourCommande(commande.id, { accesVitrine: commande.id });
  }

  /** Les actions de modification : commande passée sans compte seulement. */
  static async _commandeModifiable(saisie, telephone) {
    const commande = await VitrineService._commandeDuNumero(saisie, telephone);
    if (commande.acheteurId) {
      throw new ForbiddenError("Cette commande a été passée dans l'application SaamBiz : gérez-la depuis l'application.");
    }
    return commande;
  }

  /**
   * PATCH /vitrine/suivi/:reference — adresse, téléphone de livraison, note.
   * Seulement tant que la boutique n'a pas accepté la commande : ensuite,
   * elle prépare sur la foi de ce qu'elle a lu.
   *
   * `telephoneClient` prouve que c'est la personne qui a commandé ; `telephone`
   * est le numéro où la joindre pour la livraison. Changer ce dernier ne
   * change pas le téléphone qui ouvre le suivi.
   */
  static async modifierParNumero(saisie, { telephoneClient, adresseLivraison, telephone, note } = {}) {
    const commande = await VitrineService._commandeModifiable(saisie, telephoneClient);
    if (commande.statut !== 'en_attente') {
      throw new BadRequestError('La boutique a déjà pris en charge votre commande : contactez-la pour la modifier.');
    }

    const avant = {
      adresseLivraison: commande.adresseLivraison,
      numeroTelephone: commande.numeroTelephone,
      note: commande.note,
    };
    const changes = {};
    if (adresseLivraison !== undefined) {
      const adresse = String(adresseLivraison || '').trim().slice(0, 240);
      if (commande.modeLivraison === 'livraison' && !adresse) {
        throw new BadRequestError('Indiquez une adresse de livraison.');
      }
      changes.adresseLivraison = adresse || null;
    }
    if (telephone !== undefined) {
      const tel = VitrineService.normaliserTelephone(telephone);
      if (!VitrineService.estTelephoneValide(tel)) {
        throw new BadRequestError('Le numéro de téléphone est invalide. Exemple : 77 123 45 67.');
      }
      changes.numeroTelephone = tel;
    }
    if (note !== undefined) changes.note = String(note || '').trim().slice(0, 500) || null;

    const modifies = Object.keys(changes).filter((k) => avant[k] !== changes[k]);
    if (modifies.length === 0) return VitrineService._vueCommande(commande);

    await commande.update(changes);

    CommandeService._historiser({
      commandeId: commande.id,
      auteurRole: 'acheteur',
      operation: 'modification',
      statutAvant: commande.statut,
      statutApres: commande.statut,
      details: { origine: 'suivi_site', champs: modifies },
    });
    const quoi = modifies.map((k) => ({ adresseLivraison: "l'adresse", numeroTelephone: 'le téléphone', note: 'la note' })[k]).join(', ');
    CommandeService._notifierUtilisateur(
      commande.vendeurId,
      'Commande modifiée par le client',
      `${commande.referenceCommande} : le client a changé ${quoi}.`,
      { data: CommandeService._donneesNotification(commande, null, 'Client', { pourVendeur: true }) },
    ).catch((err) => logger.warn('vitrine:modification_notification', { message: err.message }));
    CommandeService._diffuserStatut(commande);

    return VitrineService._vueCommande(commande);
  }

  /** POST /vitrine/suivi/:reference/annuler — avant la préparation seulement. */
  static async annulerParNumero(saisie, { telephoneClient, motif } = {}) {
    const commande = await VitrineService._commandeModifiable(saisie, telephoneClient);
    if (commande.statut === 'annulee') return VitrineService._vueCommande(commande);
    if (commande.statutPaiement === 'paye') {
      throw new BadRequestError('Cette commande est payée : contactez la boutique pour l’annuler.');
    }
    if (!['en_attente', 'acceptee', 'confirmee'].includes(commande.statut)) {
      throw new BadRequestError('Votre commande est déjà en préparation : contactez la boutique pour l’annuler.');
    }
    const raison = String(motif || '').trim().slice(0, 500) || 'Annulée par le client depuis saambiz.com';
    await CommandeService._annuler(commande, 'acheteur', 'annulee', { motif: raison });
    const recharge = await Commande.findByPk(commande.id, { include: [{ model: LigneCommande, as: 'lignes' }] });
    return VitrineService._vueCommande(recharge);
  }

  /** Ancienne route (sites des boutiques) : même règle, numéro ET téléphone. */
  static async suivreCommande(reference, telephone) {
    return VitrineService.suivreParNumero(reference, telephone);
  }
}

module.exports = VitrineService;
module.exports.MODELES_VITRINE = MODELES_VITRINE;
module.exports.ICONES_VITRINE = ICONES_VITRINE;
