const CatalogueService = require('../../services/catalogue/catalogue.service');
const AccueilService = require('../../services/acheteurs/accueil.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const VisiteService = require('../../services/visites/visite.service');
const echecIgnore = require('../../utils/echecIgnore');

/**
 * Ce que le client connecté regarde et cherche dans le catalogue nourrit ses
 * goûts, donc son accueil. Toujours après la réponse et sans await : la
 * personnalisation ne doit jamais ralentir ni faire échouer la navigation.
 */
const apprendre = (req, geste) => {
  if (!req.user?.id) return;
  Promise.resolve().then(geste).catch(echecIgnore('apprentissage des goûts du client'));
};

/** Catalogue public : ouvert aux invités, enrichi si le client est connecté. */
exports.lister = asyncHandler(async (req, res) => {
  const {
    categorie, boutique, q, tri, promo, page, limit, codeBarres,
  } = req.query;
  const resultat = await CatalogueService.lister({
    categorie, boutique, q, tri, promo, page, limit, codeBarres,
  });
  res.json({ success: true, ...resultat });

  // Seule la première page compte : faire défiler n'est pas un nouveau geste.
  if (Number(page || 1) !== 1) return;
  const terme = String(q || '').trim();
  apprendre(req, async () => {
    if (terme) {
      // Une recherche oriente vers les catégories des premiers résultats.
      await AccueilService.enregistrerRecherche(req.user.id, terme);
      await AccueilService.enregistrerAffinites(
        req.user.id,
        resultat.produits.slice(0, 5).map((p) => p.categorie?.nom),
        'recherche',
      );
    } else if (resultat.categorie) {
      await AccueilService.enregistrerAffinite(req.user.id, resultat.categorie.nom, 'vue');
    }
  });
});

exports.detail = asyncHandler(async (req, res) => {
  const resultat = await CatalogueService.detail(req.params.id);
  res.json({ success: true, ...resultat });
  VisiteService.compterVueProduit({
    produitId: resultat.produit?.id,
    vendeurId: resultat.produit?.vendeurId,
    utilisateurId: req.user?.id,
    userAgent: req.get('user-agent'),
  });
  apprendre(req, () => AccueilService.enregistrerAffinite(
    req.user.id, resultat.produit?.categorie?.nom, 'vue',
  ));
});

exports.promotions = asyncHandler(async (req, res) => {
  const { page, limit } = req.query;
  res.json({ success: true, ...(await CatalogueService.promotions({ page, limit })) });
});

exports.rechercherBoutiques = asyncHandler(async (req, res) => {
  const { q, limit, page } = req.query;
  const resultat = await CatalogueService.rechercherBoutiques({ q, limit, page });
  res.json({ success: true, ...resultat });
  // Parcourir la liste sans rien chercher n'apprend rien sur les goûts.
  if (!String(q || '').trim()) return;
  // Le terme lui-même est mémorisé par la recherche de produits lancée en
  // même temps ; ici, seules les catégories des boutiques trouvées comptent.
  apprendre(req, () => AccueilService.enregistrerAffinites(
    req.user.id, resultat.boutiques.slice(0, 5).map((b) => b.categorie), 'recherche',
  ));
});

/**
 * Les boutiques à épingler sur une carte, autour d'un point.
 *
 * Aucune visite n'est enregistrée ici, contrairement à la fiche : regarder
 * une épingle n'est pas entrer dans une boutique, et compter l'un pour
 * l'autre gonflerait les statistiques du vendeur d'un trafic qui n'existe pas.
 */
exports.boutiquesSurCarte = asyncHandler(async (req, res) => {
  const resultat = await CatalogueService.boutiquesSurCarte({
    lat: req.query.lat,
    lng: req.query.lng,
    rayon: req.query.rayon,
    limit: req.query.limit,
  });
  res.json({ success: true, ...resultat });
});

exports.boutique = asyncHandler(async (req, res) => {
  const resultat = await CatalogueService.boutique(req.params.id);
  res.json({ success: true, ...resultat });
  // Une visite seulement quand l'application la signale : la page de la
  // boutique envoie `X-Visiteur` ; la fiche d'une commande, qui relit aussi
  // la boutique pour l'afficher, ne l'envoie pas.
  const appareil = VisiteService.identifiantAppareil(req.get('x-visiteur'));
  if (appareil) {
    VisiteService.enregistrer({
      boutiqueId: resultat.boutique?.id,
      vendeurId: resultat.boutique?.vendeurId,
      canal: 'app',
      utilisateurId: req.user?.id,
      appareil,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }
  apprendre(req, () => AccueilService.enregistrerAffinite(
    req.user.id, resultat.boutique?.categorie, 'vue',
  ));
});
