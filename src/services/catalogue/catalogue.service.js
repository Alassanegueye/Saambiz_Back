const { Op, literal } = require('sequelize');
const {
  Produit, Boutique, Utilisateur, Categorie, Promotion, ProduitImage, Avis,
} = require('../../models');
const { NotFoundError, BadRequestError } = require('../../errors/AppError');
const CategorieService = require('../categories/categorie.service');
const choisirDansTable = require('../../utils/choixDansTable');
const rechercheFloue = require('./rechercheFloue');
const VarianteService = require('../produits/variante.service');
const AvisService = require('../avis/avis.service');
const ReputationService = require('../reputation/reputation.service');
const { videoPublique } = require('../../utils/video');

/**
 * Catalogue public : ce que voit un client, connecté ou non.
 *
 * Une seule forme de produit pour toute l'application cliente (accueil,
 * catégories, recherche, fiche, promotions) : prix payé, prix barré, remise,
 * fin de promotion pour le compte à rebours, boutique, options à choisir.
 *
 * Un produit est visible quand il est approuvé et que sa boutique ET son
 * vendeur sont actifs. Ce filtre est écrit en SQL (sous-requête) plutôt
 * qu'en `include` imbriqué : avec une pagination, Sequelize transforme les
 * include obligatoires en sous-requêtes fragiles.
 */

const VENDEUR_VISIBLE = literal(`"Produit"."vendeur_id" IN (
  SELECT b.vendeur_id FROM boutique b
    JOIN utilisateur u ON u.id = b.vendeur_id
   WHERE b.statut = 'actif' AND b.deleted_at IS NULL AND u.statut = 'actif'
)`);

const PROMO_ACTIVE = `EXISTS (
  SELECT 1 FROM promotion pr
   WHERE pr."produitId" = "Produit"."id" AND pr.active = TRUE
     AND pr."dateDebut" <= NOW() AND pr."dateFin" >= NOW()
     AND pr."prixPromo" < "Produit"."prix"
)`;

const EN_PROMO = literal(`(("Produit"."prix_promo" IS NOT NULL AND "Produit"."prix_promo" < "Produit"."prix") OR ${PROMO_ACTIVE})`);

const PRIX_EFFECTIF = `COALESCE(NULLIF(LEAST(
  COALESCE("Produit"."prix_promo", "Produit"."prix"),
  COALESCE((SELECT MIN(pr."prixPromo") FROM promotion pr
             WHERE pr."produitId" = "Produit"."id" AND pr.active = TRUE
               AND pr."dateDebut" <= NOW() AND pr."dateFin" >= NOW()), "Produit"."prix")
), 0), "Produit"."prix")`;

// Ce qui est VRAIMENT achetable maintenant : en ligne, et il en reste.
//
// Sert à ranger les promotions : un article épuisé garde sa place dans le
// catalogue — le client voit qu'il existe, peut l'aimer et suivre la
// boutique pour son retour — mais il n'a rien à faire en tête du carrousel
// « Promotions du moment », où il occupait les deux premières cartes
// pendant que des promos disponibles attendaient derrière.
//
// `COALESCE` des deux côtés : `disponible` et `quantite` acceptent NULL, et
// un NULL dans un `ORDER BY ... DESC` remonterait en PREMIER sous Postgres
// — exactement l'inverse de ce qu'on veut.
const ACHETABLE = literal(
  '(COALESCE("Produit"."disponible", TRUE) AND COALESCE("Produit"."quantite", 0) > 0)'
);

const TRIS = {
  recents: [['createdAt', 'DESC']],
  populaires: [['nombre_ventes', 'DESC'], ['vues', 'DESC'], ['createdAt', 'DESC']],
  // `ventes` et `vues` à côté de `populaires`, qui mêle les deux.
  //
  // Les rayons « Top des ventes » et « Les plus consultés » ne disent pas la
  // même chose, et c'est tout leur intérêt : un article très regardé et peu
  // acheté est un article dont le prix ou la photo ne va pas. Les fondre
  // dans un seul tri effacerait précisément l'écart qui informe.
  ventes: [['nombre_ventes', 'DESC'], ['createdAt', 'DESC']],
  vues: [['vues', 'DESC'], ['createdAt', 'DESC']],
  prix_asc: [[literal(PRIX_EFFECTIF), 'ASC']],
  prix_desc: [[literal(PRIX_EFFECTIF), 'DESC']],
  promos: [[literal(PRIX_EFFECTIF + ' / NULLIF("Produit"."prix", 0)'), 'ASC']],
};

/**
 * L'ordre demandé par l'appelant : la ressemblance d'abord pour une
 * recherche floue sans tri explicite, sinon le tri choisi.
 *
 * `choisirDansTable` et non `TRIS[f.tri] ||` : la recherche directe traverse
 * la chaîne des prototypes, et `tri=constructor` renvoyait la fonction
 * `Object` — vraie, donc le repli ne jouait pas.
 */
const ordreDemande = (f, pertinence, enPromo) =>
  pertinence && !f.tri
    ? [[pertinence, 'DESC'], ...choisirDansTable(TRIS, null, TRIS.recents)]
    : choisirDansTable(TRIS, f.tri, enPromo ? TRIS.promos : TRIS.recents);

const ATTRIBUTS = [
  'id', 'nom', 'description', 'prix', 'prix_promo', 'prix_devises', 'quantite', 'image', 'marque',
  'attributs', 'disponible', 'vues', 'nombre_ventes', 'vendeurId', 'categorieId', 'createdAt',
  // Sans cette ligne, `_formater` lit `p.videoUrl` sur une instance où la
  // colonne n'a jamais été sélectionnée : pas d'erreur, juste `undefined`,
  // donc `video: null` pour TOUS les produits. La vidéo n'apparaissait
  // nulle part côté acheteur — ni en liste, ni sur la fiche, ni dans les
  // sections d'une boutique — alors que la vitrine, elle, l'affichait.
  'videoUrl',
];

const { prixDevisesPublics } = require('../../utils/devises');

const nombre = (v) => (v == null ? null : Number(v));

class CatalogueService {
  /** Boutiques actives des vendeurs donnés, par vendeur. */
  static async _boutiquesParVendeur(vendeurIds) {
    if (!vendeurIds.length) return new Map();
    const boutiques = await Boutique.findAll({
      where: { vendeurId: { [Op.in]: vendeurIds }, statut: 'actif' },
      attributes: ['id', 'nom', 'slug', 'logo', 'localisation', 'ville', 'telephone', 'whatsapp', 'vendeurId'],
      include: [{ model: Utilisateur, as: 'vendeur', attributes: ['id', 'statutValidation'] }],
    });
    return new Map(boutiques.map((b) => [b.vendeurId, b]));
  }

  /** Meilleure promotion en cours par produit (prix le plus bas). */
  static async _promotionsEnCours(produitIds) {
    if (!produitIds.length) return new Map();
    const now = new Date();
    const promos = await Promotion.findAll({
      where: {
        produitId: { [Op.in]: produitIds },
        active: true,
        dateDebut: { [Op.lte]: now },
        dateFin: { [Op.gte]: now },
      },
      attributes: ['produitId', 'prixPromo', 'dateFin', 'titre'],
      order: [['prixPromo', 'ASC']],
    });
    const parProduit = new Map();
    for (const p of promos) if (!parProduit.has(p.produitId)) parProduit.set(p.produitId, p);
    return parProduit;
  }

  /** Forme unique d'un produit côté client. */
  static _formater(produit, { boutique, promotion, specifications, variantes, note } = {}) {
    const p = produit.toJSON ? produit.toJSON() : produit;
    const prix = nombre(p.prix) || 0;

    // Prix payé : le plus bas entre le prix soldé du produit et la
    // promotion en cours — même règle que le serveur à la commande.
    let prixPromo = null;
    let finPromotion = null;
    const solde = nombre(p.prix_promo);
    if (solde != null && solde > 0 && solde < prix) prixPromo = solde;
    if (promotion) {
      const pp = nombre(promotion.prixPromo);
      if (pp > 0 && pp < prix && (prixPromo == null || pp <= prixPromo)) {
        prixPromo = pp;
        finPromotion = promotion.dateFin;
      }
    }

    // Options à choisir (tableaux) et informations (le reste), avec les
    // libellés de la catégorie quand ils existent.
    const libelles = Object.fromEntries((specifications || []).map((s) => [s.cle, s.libelle]));
    const options = [];
    const caracteristiques = [];
    for (const [cle, valeur] of Object.entries(p.attributs || {})) {
      const libelle = libelles[cle] || cle;
      if (Array.isArray(valeur)) {
        // Les couleurs sont des objets `{ code, nom }`, pas des textes :
        // `String(objet)` rendait « [object Object] », et c'est ce que
        // l'acheteur aurait lu. `valeurs` garde les NOMS — c'est ce que le
        // client choisit, ce qui part dans le panier et ce que le vendeur
        // lit sur sa commande — et `teintes` porte les codes à côté, pour
        // les pastilles. Une application qui ignore `teintes` affiche donc
        // les noms, comme avant.
        const couleurs = valeur.filter((x) => x && typeof x === 'object');
        if (couleurs.length) {
          const valeurs = couleurs.map((c) => String(c.nom || c.code || '')).filter(Boolean);
          if (valeurs.length) {
            options.push({
              cle,
              libelle,
              valeurs,
              teintes: couleurs.map((c) => c.code || null),
            });
          }
          continue;
        }
        const valeurs = valeur.map(String).filter(Boolean);
        if (valeurs.length) options.push({ cle, libelle, valeurs });
      } else if (valeur !== null && valeur !== '' && valeur !== false) {
        caracteristiques.push({ cle, libelle, valeur: valeur === true ? 'Oui' : String(valeur) });
      }
    }

    const b = boutique ? (boutique.toJSON ? boutique.toJSON() : boutique) : null;
    return {
      id: p.id,
      nom: p.nom,
      description: p.description || '',
      prix,
      prixPromo,
      remise: prixPromo != null && prix > 0 ? Math.round((1 - prixPromo / prix) * 100) : 0,
      finPromotion,
      // Prix d'affichage dans d'autres devises. Informatifs : le client
      // paie `prixPromo ?? prix`, en francs, et rien d'autre. Une remise ne
      // s'y applique pas — ce sont des montants saisis à la main.
      prixDevises: prixDevisesPublics(p.prix_devises),
      image: p.image || '',
      images: (p.images || []).sort((x, y) => (x.ordre || 0) - (y.ordre || 0)).map((i) => i.url).filter(Boolean),
      // La vidéo du produit, `null` quand il n'y en a pas. `source` dit s'il
      // faut la jouer sur place (`fichier`) ou ouvrir le réseau social.
      // Jointe aussi aux listes, et pas seulement à la fiche : c'est ce qui
      // permet d'afficher une pastille « Vidéo » sur une carte produit.
      video: videoPublique(p.videoUrl),
      marque: p.marque || null,
      disponible: p.disponible !== false,
      stock: p.quantite ?? 0,
      enRupture: p.disponible !== false && (p.quantite ?? 0) <= 0,
      options,
      // STOCK PAR DÉCLINAISON. `null` quand le vendeur n'en déclare pas : la
      // fiche se comporte alors exactement comme avant. Sinon, `variantes`
      // porte le compte de chaque combinaison et `stockParValeur` dit, pour
      // chaque valeur proposée, ce qu'il en reste — c'est ce qui permet de
      // barrer « XL » au lieu de laisser le client le découvrir au paiement.
      ...(VarianteService.formaterPourFiche(p.attributs, variantes) || {
        variantes: null, stockParValeur: null,
      }),
      caracteristiques,
      categorie: p.categorie ? { id: p.categorie.id, nom: p.categorie.nom, slug: p.categorie.slug, icone: p.categorie.icone } : null,
      categorieId: p.categorieId,
      vendeurId: p.vendeurId,
      boutique: b ? {
        id: b.id,
        nom: b.nom,
        slug: b.slug,
        logo: b.logo,
        localisation: b.localisation || b.ville || '',
        telephone: b.whatsapp || b.telephone || '',
        verifiee: b.vendeur?.statutValidation === 'approuve',
      } : null,
      nombreVentes: p.nombre_ventes || 0,
      // Avis sur CE produit — pas sur la boutique : les deux notes sont
      // comptées à part (voir `avis.service.js`). Zéro quand personne ne
      // s'est encore prononcé, et l'application n'affiche alors pas d'étoiles.
      note: note ? note.moyenne : 0,
      nombreAvis: note ? note.total : 0,
      vues: p.vues || 0,
      nouveau: p.createdAt ? (Date.now() - new Date(p.createdAt).getTime()) < 14 * 864e5 : false,
    };
  }

  /** Complète une liste de produits (boutiques, promotions) puis la formate. */
  static async _enrichir(produits) {
    // Quatre requêtes par PAGE, jamais par produit : c'est la page la plus
    // consultée de l'application.
    const [boutiques, promos, variantes, notes] = await Promise.all([
      this._boutiquesParVendeur([...new Set(produits.map((p) => p.vendeurId))]),
      this._promotionsEnCours(produits.map((p) => p.id)),
      VarianteService.pourProduits(produits.map((p) => p.id)),
      AvisService.moyennesPourProduits(produits.map((p) => p.id)),
    ]);
    return produits.map((p) => this._formater(p, {
      boutique: boutiques.get(p.vendeurId),
      promotion: promos.get(p.id),
      specifications: p.categorie?.specifications,
      variantes: variantes.get(p.id),
      note: notes.get(p.id),
    }));
  }

  /**
   * Liste paginée.
   * @param {object} f categorie (id ou slug), categories (noms, pour l'accueil),
   *                   boutique (id), q, tri, promo, page, limit, exclure
   */
  static async lister(f = {}) {
    const limit = Math.min(Math.max(parseInt(f.limit, 10) || 20, 1), 50);
    const page = Math.max(parseInt(f.page, 10) || 1, 1);
    const et = [VENDEUR_VISIBLE];
    const where = { statut: 'approuve' };

    let categorie = null;
    if (f.categorie) {
      categorie = await CategorieService.trouver(f.categorie);
      where.categorieId = categorie.id;
    }
    // Plusieurs catégories à la fois, par leur nom : les centres d'intérêt
    // du client, pour la rangée « Pour vous » de l'accueil.
    if (Array.isArray(f.categories)) {
      const noms = f.categories.filter((n) => typeof n === 'string' && n.trim());
      const trouvees = noms.length
        ? await Categorie.findAll({ where: { nom: { [Op.in]: noms } }, attributes: ['id'] })
        : [];
      if (!trouvees.length) {
        return { categorie: null, produits: [], pagination: { page, limit, total: 0, pages: 0 } };
      }
      where.categorieId = { [Op.in]: trouvees.map((c) => c.id) };
    }
    if (f.boutique) {
      const b = await Boutique.findByPk(f.boutique, { attributes: ['vendeurId'] });
      if (!b) throw new NotFoundError('Boutique introuvable');
      where.vendeurId = b.vendeurId;
    }
    const enPromo = f.promo === true || f.promo === 'true' || f.promo === '1';
    if (enPromo) et.push(EN_PROMO);
    if (f.exclure) where.id = { [Op.ne]: f.exclure };

    // ── POURQUOI UN SEUIL SUR LES RAYONS CLASSÉS ──
    //
    // « Top des ventes » trié sans filtre remonte, sur une place jeune, des
    // articles à zéro vente : le tri n'a rien à départager, alors il rend
    // n'importe quoi dans l'ordre d'arrivée. Le rayon affiche donc les mêmes
    // produits que « Nouveautés » sous un titre qui promet autre chose — et
    // l'acheteur qui s'en aperçoit cesse de croire aux deux.
    //
    // Avec le seuil, le rayon est parfois court, parfois vide. C'est
    // préférable : l'accueil n'affiche pas une section vide (voir
    // `accueil.service`), et ce qu'il affiche est vrai.
    if (f.ventesMin) where.nombre_ventes = { [Op.gte]: Number(f.ventesMin) };
    if (f.vuesMin) where.vues = { [Op.gte]: Number(f.vuesMin) };

    // Le code-barres scanné par l'acheteur en rayon.
    //
    // Égalité stricte, et seulement des chiffres : un code-barres est une
    // suite de chiffres, et le passer en `iLike` avec des `%` transformerait
    // un scan en recherche partielle — « 618 » rendrait tout le catalogue
    // d'un fabricant.
    //
    // La recherche porte sur TOUTE la place, pas sur une boutique : l'intérêt
    // du scan est justement de savoir qui d'autre vend cet article, et à
    // quel prix.
    if (f.codeBarres) {
      const chiffres = String(f.codeBarres).replace(/[^0-9]/g, '').slice(0, 32);
      // Une chaîne vide rendrait `code_barres = ''`, donc aucun résultat, ce
      // qui est la bonne réponse : un scan illisible ne trouve rien.
      where.code_barres = chiffres;
    }

    // ── La recherche, et sa tolérance aux fautes ──
    //
    // Avant : une comparaison littérale, et rien d'autre. « chaussre » ne
    // rendait aucun produit, et le client en concluait qu'il n'y en avait pas.
    //
    // Maintenant : ce qui CONTIENT le mot, ou ce qui lui RESSEMBLE (pg_trgm,
    // voir `rechercheFloue.js`). Si l'extension n'est pas installée sur la
    // base, la seconde moitié disparaît d'elle-même et on retrouve exactement
    // le comportement d'avant — aucune recherche ne tombe en panne.
    const q = String(f.q || '').trim().slice(0, 80);
    let pertinence = null;
    if (q) {
      const flou = await rechercheFloue.disponible();
      const { motif, ressemblance, pertinence: rang } = rechercheFloue.conditions(q, flou);
      const ou = [
        { nom: { [Op.iLike]: motif } },
        { description: { [Op.iLike]: motif } },
        { marque: { [Op.iLike]: motif } },
        { '$categorie.nom$': { [Op.iLike]: motif } },
      ];
      if (ressemblance) {
        ou.push(ressemblance);
        // Le seuil de l'opérateur `%` vit dans la session, et le pool recycle
        // les connexions : il se repose avant chaque recherche floue.
        await rechercheFloue.appliquerSeuil();
        pertinence = rang;
      }
      where[Op.or] = ou;
    }
    where[Op.and] = et;

    const { rows, count } = await Produit.findAndCountAll({
      where,
      attributes: ATTRIBUTS,
      include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom', 'slug', 'icone', 'specifications'] }],
      // Les promotions passent d'abord par « est-ce encore achetable ? », et
      // seulement ensuite par la remise ou le tri demandé. Ailleurs, l'ordre
      // ne bouge pas : une catégorie ou une boutique montre son catalogue
      // tel qu'il est, épuisés compris, là où ils se trouvent.
      order: enPromo
        ? [[ACHETABLE, 'DESC'], ...ordreDemande(f, pertinence, enPromo)]
        : ordreDemande(f, pertinence, enPromo),
      limit,
      offset: (page - 1) * limit,
      distinct: true,
      subQuery: false,
    });

    return {
      categorie: categorie ? { id: categorie.id, nom: categorie.nom, slug: categorie.slug, icone: categorie.icone, description: categorie.description } : null,
      produits: await this._enrichir(rows),
      pagination: { page, limit, total: count, pages: Math.ceil(count / limit) },
    };
  }

  /** Fiche produit + produits similaires (même catégorie). */
  static async detail(id) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new NotFoundError('Produit introuvable');
    const produit = await Produit.findOne({
      where: { id, statut: 'approuve', [Op.and]: [VENDEUR_VISIBLE] },
      attributes: ATTRIBUTS,
      include: [
        { model: Categorie, as: 'categorie', attributes: ['id', 'nom', 'slug', 'icone', 'specifications'] },
        { model: ProduitImage, as: 'images', attributes: ['url', 'ordre'] },
      ],
    });
    if (!produit) throw new NotFoundError("Ce produit n'existe pas ou n'est plus en vente.");

    // La vue est comptée par le contrôleur (VisiteService), qui sait si c'est
    // le vendeur ou un robot.

    const [fiche] = await this._enrichir([produit]);

    // Similaires : même catégorie, la même boutique d'abord.
    const similaires = produit.categorieId
      ? (await this.lister({ categorie: produit.categorieId, exclure: produit.id, tri: 'populaires', limit: 12 })).produits
      : [];
    similaires.sort((a, b) => (b.vendeurId === produit.vendeurId) - (a.vendeurId === produit.vendeurId));

    return { produit: fiche, similaires: similaires.slice(0, 10) };
  }

  /** Promotions en cours, celles qui finissent le plus tôt d'abord. */
  static async promotions({ limit = 20, page = 1 } = {}) {
    const res = await this.lister({ promo: true, limit, page, tri: 'promos' });
    // Ce tri-ci reclasse la page reçue par urgence (la promo qui finit le
    // plus tôt d'abord). Sans sa première ligne, il défaisait l'ordre que
    // la requête venait d'établir et les articles épuisés remontaient en
    // tête du carrousel dès qu'ils avaient une date de fin.
    const achetable = (p) => p.disponible !== false && !p.enRupture;
    res.produits.sort((a, b) => {
      if (achetable(a) !== achetable(b)) return achetable(a) ? -1 : 1;
      if (a.finPromotion && b.finPromotion) return new Date(a.finPromotion) - new Date(b.finPromotion);
      if (a.finPromotion) return -1;
      if (b.finPromotion) return 1;
      return b.remise - a.remise;
    });
    return res;
  }

  /** Fiche publique d'une boutique (sans ses produits, chargés à part). */
  /**
   * Boutiques en ligne, pour la recherche de l'accueil (« un produit, une
   * boutique ») et l'onglet Boutiques de l'explorateur.
   *
   * - Avec `q` : celles dont le nom, le slogan, la catégorie ou la ville le
   *   contient, par ordre alphabétique.
   * - Sans `q` : toutes, les plus récentes d'abord — de quoi parcourir les
   *   boutiques sans savoir ce qu'on cherche.
   *
   * Paginé (`page`, `limit` ≤ 30). `verifiee` : vendeur approuvé par
   * l'administration.
   */
  static async rechercherBoutiques({ q, limit, page } = {}) {
    const texte = String(q || '').trim().slice(0, 80);
    const parPage = Math.min(Math.max(Number(limit) || 10, 1), 30);
    const numero = Math.max(parseInt(page, 10) || 1, 1);

    const where = { statut: 'actif' };
    if (texte) {
      const motif = `%${texte.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      where[Op.or] = [
        { nom: { [Op.iLike]: motif } },
        { slogan: { [Op.iLike]: motif } },
        { categorie: { [Op.iLike]: motif } },
        { ville: { [Op.iLike]: motif } },
      ];
    }

    const { rows, count } = await Boutique.findAndCountAll({
      where,
      attributes: ['id', 'nom', 'slug', 'slogan', 'logo', 'ville', 'localisation', 'categorie'],
      include: [{
        model: Utilisateur, as: 'vendeur', attributes: ['statutValidation'],
        where: { statut: 'actif' }, required: true,
      }],
      order: texte ? [['nom', 'ASC']] : [['createdAt', 'DESC']],
      limit: parPage,
      offset: (numero - 1) * parPage,
      distinct: true,
    });

    return {
      boutiques: rows.map((b) => {
        const { vendeur, ...boutique } = b.toJSON();
        return { ...boutique, verifiee: vendeur?.statutValidation === 'approuve' };
      }),
      total: count,
      page: numero,
      pages: Math.ceil(count / parPage),
    };
  }

  /**
   * Les boutiques à placer sur une carte, autour d'un point.
   *
   * ── POURQUOI UNE MÉTHODE À PART, ET PAS `boutiquesProches` ──
   *
   * `AcheteurService.boutiquesProches` existait déjà, mais ne convient pas à
   * une carte, pour quatre raisons :
   *
   *  • elle exige un compte, alors qu'un visiteur sans compte parcourt tout
   *    le catalogue — lui fermer la carte, c'est lui cacher précisément ce
   *    qui pourrait le décider à s'inscrire ;
   *  • elle ne filtre ni `statut` ni le vendeur : une boutique suspendue
   *    apparaissait sur le résultat ;
   *  • elle n'a aucune limite : à 500 km de rayon, elle rend toute la base ;
   *  • elle renvoie la ligne entière, blocs de vitrine compris — des dizaines
   *    de kilo-octets par épingle, pour afficher un nom et un logo.
   *
   * Elle reste en place pour ses appelants ; celle-ci sert la carte.
   *
   * ── LES COORDONNÉES SONT RENDUES, ET C'EST LE SEUL ENDROIT ──
   *
   * Nulle part ailleurs l'API publique ne donne la position d'une boutique.
   * Ici il le faut : une épingle sans coordonnées ne se pose pas. Ce n'est pas
   * une fuite — c'est l'adresse d'un commerce, que son vendeur a saisie pour
   * être trouvé. Les boutiques qui n'en ont pas saisi restent absentes de la
   * carte, ce qui est la bonne réponse : on ne devine pas une position.
   */
  static async boutiquesSurCarte({ lat, lng, rayon, limit } = {}) {
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    // 25 km par défaut : de quoi couvrir Dakar et sa banlieue d'un seul
    // écran. Plafonné à 200 — au-delà, la carte montre un pays, et une
    // épingle n'y veut plus rien dire.
    const rayonKm = Math.min(Math.max(parseFloat(rayon) || 25, 1), 200);
    const limite = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300);

    if (
      Number.isNaN(latitude) || Number.isNaN(longitude)
      || latitude < -90 || latitude > 90
      || longitude < -180 || longitude > 180
    ) {
      throw new BadRequestError('Coordonnées GPS invalides');
    }

    // `LEAST`/`GREATEST` autour de l'argument de `acos` : les arrondis en
    // virgule flottante produisent parfois 1.0000000000000002 pour un point
    // confondu avec le centre, et `acos` rend alors NaN — donc une distance
    // nulle devenait une boutique sans distance.
    const formule = `
      6371 * acos(
        LEAST(1, GREATEST(-1,
          cos(radians(${latitude})) * cos(radians(CAST(latitude AS float))) *
          cos(radians(CAST(longitude AS float)) - radians(${longitude})) +
          sin(radians(${latitude})) * sin(radians(CAST(latitude AS float)))
        ))
      )`;

    const boutiques = await Boutique.findAll({
      attributes: [
        'id', 'nom', 'slug', 'logo', 'categorie', 'ville', 'localisation',
        'latitude', 'longitude', 'telephone', 'whatsapp',
        [literal(formule), 'distance'],
      ],
      where: {
        statut: 'actif',
        enPause: false,
        latitude: { [Op.ne]: null },
        longitude: { [Op.ne]: null },
        // Le rayon est appliqué DANS le WHERE et non en `having` : sans
        // `group by`, PostgreSQL accepte `having`, mais il s'évalue après le
        // tri et la limite — on rendait donc les 100 plus proches, puis on en
        // écartait, et la carte arrivait à moitié vide.
        [Op.and]: [literal(`${formule} <= ${rayonKm}`)],
      },
      include: [{
        model: Utilisateur,
        as: 'vendeur',
        attributes: ['id', 'statutValidation'],
        where: { statut: 'actif' },
        required: true,
      }],
      order: [[literal('distance'), 'ASC']],
      limit: limite,
    });

    return {
      centre: { latitude, longitude },
      rayonKm,
      boutiques: boutiques.map((b) => {
        const brut = b.toJSON();
        return {
          id: brut.id,
          nom: brut.nom,
          slug: brut.slug,
          logo: brut.logo,
          categorie: brut.categorie,
          localisation: brut.localisation || brut.ville || '',
          telephone: brut.telephone,
          whatsapp: brut.whatsapp,
          latitude: Number(brut.latitude),
          longitude: Number(brut.longitude),
          distanceKm: Math.round(Number(brut.distance) * 10) / 10,
          verifiee: brut.vendeur?.statutValidation === 'approuve',
        };
      }),
    };
  }

  static async boutique(id) {
    const b = await Boutique.findOne({
      where: { id, statut: 'actif' },
      attributes: [
        'id', 'nom', 'slug', 'description', 'slogan', 'logo', 'banniere', 'localisation', 'ville', 'telephone', 'whatsapp',
        'categorie', 'vendeurId', 'createdAt', 'couleur_theme', 'vitrineAccent', 'vitrineApropos', 'vitrineHoraires',
        // `vitrineActive` dit si le site de la boutique est EN LIGNE. Sans
        // lui, l'application ne pouvait pas proposer le lien a l'acheteur
        // sans risquer de l'envoyer sur une adresse morte : le `slug`
        // existe des la creation de la boutique, bien avant la mise en ligne.
        'vitrineActive',
        'vitrineReseaux', 'vitrineSectionsPerso', 'vitrineBlocs', 'vitrineSections',
      ],
      include: [{
        model: Utilisateur, as: 'vendeur', attributes: ['id', 'prenom', 'nom', 'statutValidation'],
        where: { statut: 'actif' }, required: true,
      }],
    });
    if (!b) throw new NotFoundError("Cette boutique n'existe pas ou n'est plus en ligne.");
    const brut = b.toJSON();
    const [nombreProduits, avis, reputation] = await Promise.all([
      Produit.count({ where: { vendeurId: b.vendeurId, statut: 'approuve' } }),
      Avis.findAll({ where: { boutiqueId: b.id }, attributes: ['note'], raw: true }),
      // Le score de fiabilité et le badge. Une lecture sur index unique : le
      // calcul, lui, tourne la nuit (voir `reputation.service`). `null` tant
      // que la boutique n'a pas assez d'historique — l'application n'affiche
      // alors rien, plutôt que des zéros qui se liraient « mauvais vendeur ».
      ReputationService.pourBoutique(b.id),
    ]);
    const notes = avis.map((a) => Number(a.note)).filter((n) => !Number.isNaN(n));

    // La page de la boutique dans l'application est la même que son site :
    // les sections choisies par le vendeur, dans son ordre, avec leurs
    // produits. Une section sans produit visible n'est pas renvoyée.
    const sectionsPerso = Array.isArray(brut.vitrineSectionsPerso) ? brut.vitrineSectionsPerso : [];
    const ids = [...new Set(sectionsPerso.flatMap((s) => s.produitIds || []))].filter((x) => /^[0-9a-f-]{36}$/i.test(String(x)));
    const produits = ids.length
      ? await Produit.findAll({
        where: { id: ids, vendeurId: b.vendeurId, statut: 'approuve', [Op.and]: [VENDEUR_VISIBLE] },
        attributes: ATTRIBUTS,
        include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom', 'slug', 'icone', 'specifications'] }],
      })
      : [];
    const parId = new Map((await this._enrichir(produits)).map((p) => [p.id, p]));
    const sections = sectionsPerso
      .map((s) => ({ id: s.id, titre: s.titre, produits: (s.produitIds || []).map((pid) => parId.get(pid)).filter(Boolean) }))
      .filter((s) => s.produits.length);

    const blocs = brut.vitrineBlocs && typeof brut.vitrineBlocs === 'object' ? brut.vitrineBlocs : {};
    const {
      vitrineSectionsPerso, vitrineBlocs, vitrineSections, vitrineAccent, vitrineApropos, vitrineHoraires,
      vitrineReseaux, vitrineActive, couleur_theme: couleurTheme, ...publique
    } = brut;

    // L'ADRESSE DU SITE, quand il est en ligne.
    //
    // Construite ici, et pas dans l'application : la base publique vit dans
    // la configuration du serveur (VITRINE_BASE_URL), et le vendeur reçoit
    // déjà la sienne de la même façon. La dupliquer côté mobile ferait deux
    // sources à tenir d'accord.
    //
    // `null` quand le site n'est pas publié : le `slug` existe dès la
    // création de la boutique, bien avant la mise en ligne, et proposer ce
    // lien enverrait l'acheteur sur une adresse morte.
    const siteUrl = vitrineActive && brut.slug
      ? `${(process.env.VITRINE_BASE_URL || 'https://saambiz.com').replace(/\/+$/, '')}/b/${brut.slug}`
      : null;

    return {
      boutique: {
        ...publique,
        localisation: brut.localisation || brut.ville || '',
        verifiee: brut.vendeur?.statutValidation === 'approuve',
        nombreProduits,
        depuis: brut.createdAt ? new Date(brut.createdAt).getFullYear() : null,
        note: notes.length ? Math.round((notes.reduce((t, n) => t + n, 0) / notes.length) * 10) / 10 : null,
        nombreAvis: notes.length,
        accent: vitrineAccent || couleurTheme || '#0D1B3D',
        apropos: vitrineSections?.apropos === false ? null : (vitrineApropos || null),
        horaires: vitrineHoraires || null,
        reseaux: vitrineReseaux || {},
        avantages: Array.isArray(blocs.avantages) ? blocs.avantages : [],
        siteUrl,
        sections,
        // S'AJOUTE à la fiche : aucun champ existant ne change de sens.
        reputation,
      },
    };
  }
}

module.exports = CatalogueService;
