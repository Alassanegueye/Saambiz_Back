const AdminService = require('../../services/admin/admin.service');
const AdminCatalogueService = require('../../services/admin/adminCatalogue.service');
const ConfigService = require('../../services/config/config.service');
const formatUser = require('../../utils/formatUser');
const DemandeRetourService = require('../../services/commandes/demandeRetour.service');
const AuditService = require('../../services/audit.service');
const VersementService = require('../../services/portefeuille/versement.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { BadRequestError } = require('../../errors/AppError');
const echecIgnore = require('../../utils/echecIgnore');

/**
 * Administration de la plateforme.
 *
 * Le service lève des erreurs typées (404 introuvable, 403 compte protégé,
 * 409 ressource encore référencée) : le contrôleur ne compare plus de chaînes
 * de caractères pour deviner un code HTTP.
 *
 * Chaque action sensible est tracée dans le journal d'audit. L'écriture est
 * volontairement détachée (`echecIgnore`) : une panne du journal ne doit pas
 * annuler une action déjà effectuée, elle laisse seulement un avertissement
 * dans les journaux du serveur.
 */

/** Trace une action d'administration sans jamais faire échouer la requête. */
const tracer = (req, action, cible, cibleId, details = {}) =>
  AuditService.enregistrer({ adminId: req.user.id, action, cible, cibleId, details })
    .catch(echecIgnore('journal d\'audit (admin)'));

// -------------------- LISTE DES VENDEURS --------------------
exports.listeVendeur = asyncHandler(async (req, res) => {
  const { statut, recherche, page, limit } = req.query;
  const result = await AdminService.listerVendeur({ statut, recherche, page, limit });
  return res.status(200).json({
    ...result,
    vendeurs: result.vendeurs.map((vendeur) => formatUser(vendeur)),
  });
});

// -------------------- NOMBRE DE VENDEURS ACTIF --------------------
exports.nombreVendeursActif = asyncHandler(async (req, res) => {
  const result = await AdminService.nombreVendeursActif();
  return res.status(200).json(result);
});

// -------------------- NOMBRE DE VENDEURS inactif--------------------
exports.nombreVendeursInactif = asyncHandler(async (req, res) => {
  const result = await AdminService.nombreVendeursInactif();
  return res.status(200).json(result);
});

// -------------------- LISTE DES PRODUITS ACTIFS --------------------
exports.listeProduitsActifs = asyncHandler(async (req, res) => {
  const result = await AdminService.listerProduitsActifs();
  return res.status(200).json({ message: result.message, produits: result.produits });
});

// -------------------- NOMBRE DE PRODUITS ACTIFS --------------------
exports.nombreProduitsActifs = asyncHandler(async (req, res) => {
  const result = await AdminService.nombreProduitsActifs();
  return res.status(200).json(result);
});

// -------------------- LISTE DES CLIENTS --------------------
exports.listeClients = asyncHandler(async (req, res) => {
  const { statut, recherche, page, limit } = req.query;
  const result = await AdminService.listerClients({ statut, recherche, page, limit });
  return res.status(200).json(result);
});

// -------------------- NOMBRE DE CLIENTS --------------------
exports.nombreClientsActifs = asyncHandler(async (req, res) => {
  const result = await AdminService.nombreClientsActifs();
  return res.status(200).json(result);
});

// -------------------- NOMBRE DE CLIENTS --------------------
exports.nombreClientsInactifs = asyncHandler(async (req, res) => {
  const result = await AdminService.nombreClientsInactifs();
  return res.status(200).json(result);
});

exports.ajoutCategorie = asyncHandler(async (req, res) => {
  const result = await AdminService.creerCategorie(req.body);
  res.status(201).json(result);
});

// -------------------- SUSPENDRE VENDEUR --------------------
exports.suspendreVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.suspendreVendeur(req.params.id);
  tracer(req, 'suspendre_vendeur', 'vendeur', req.params.id);
  return res.status(200).json(result);
});

// -------------------- ACTIVER VENDEUR --------------------
exports.activerVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.activerVendeur(req.params.id);
  tracer(req, 'activer_vendeur', 'vendeur', req.params.id);
  return res.status(200).json(result);
});

// -------------------- SUSPENDRE ACHETEUR --------------------
exports.suspendreAcheteur = asyncHandler(async (req, res) => {
  const result = await AdminService.suspendreAcheteur(req.params.id);
  tracer(req, 'suspendre_acheteur', 'acheteur', req.params.id);
  return res.status(200).json(result);
});

// -------------------- LISTE ABONNEMENTS --------------------
exports.getAbonnements = asyncHandler(async (req, res) => {
  const { statut, recherche, page, limit } = req.query;
  const result = await AdminService.getAbonnements({ statut, recherche, page, limit });
  return res.status(200).json(result);
});

// -------------------- STATS GLOBALES --------------------
exports.getStatsGlobales = asyncHandler(async (req, res) => {
  const result = await AdminService.getStatsGlobales();
  return res.status(200).json(result);
});

// -------------------- APPROUVER PRODUIT --------------------
exports.approuverProduit = asyncHandler(async (req, res) => {
  const result = await AdminService.approuverProduit(req.params.id);
  tracer(req, 'approuver_produit', 'produit', req.params.id);
  return res.status(200).json(result);
});

// -------------------- REJETER PRODUIT --------------------
exports.rejeterProduit = asyncHandler(async (req, res) => {
  const result = await AdminService.rejeterProduit(req.params.id);
  tracer(req, 'rejeter_produit', 'produit', req.params.id);
  return res.status(200).json(result);
});

// -------------------- SUPPRIMER PRODUIT --------------------
exports.supprimerProduit = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerProduit(req.params.id);
  tracer(req, 'supprimer_produit', 'produit', req.params.id);
  return res.status(200).json(result);
});

// -------------------- SUPPRIMER BOUTIQUE --------------------
exports.supprimerBoutique = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerBoutique(req.params.id);
  tracer(req, 'supprimer_boutique', 'boutique', req.params.id);
  return res.status(200).json(result);
});

// -------------------- SUPPRIMER UTILISATEUR --------------------
exports.supprimerUtilisateur = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerUtilisateur(req.params.id);
  tracer(req, 'supprimer_utilisateur', 'utilisateur', req.params.id);
  return res.status(200).json(result);
});

// -------------------- METTRE À JOUR LE PRIX D'ABONNEMENT --------------------
exports.updatePrixAbonnement = asyncHandler(async (req, res) => {
  const num = parseInt(req.body.prix, 10);
  if (Number.isNaN(num) || num <= 0) {
    throw new BadRequestError('Le prix doit être un entier positif');
  }

  const result = await ConfigService.modifierConfig({
    cle: 'prix_abonnement',
    valeur: String(num),
    adminId: req.user.id,
  });
  tracer(req, 'modifier_prix_abonnement', 'config', 'prix_abonnement', { prix: num });
  return res.status(200).json({ ...result, prix: num });
});

// ── Validation des profils vendeurs (pièce justificative) ──
exports.vendeursAValider = asyncHandler(async (req, res) => {
  const result = await AdminService.vendeursAValider();
  return res.status(200).json(result);
});

exports.validerProfilVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.validerProfilVendeur(req.params.id, req.user.id);
  tracer(req, 'valider_profil_vendeur', 'vendeur', req.params.id);
  return res.status(200).json(result);
});

exports.rejeterProfilVendeur = asyncHandler(async (req, res) => {
  const motif = req.body?.motif;
  const result = await AdminService.rejeterProfilVendeur(req.params.id, req.user.id, motif);
  tracer(req, 'rejeter_profil_vendeur', 'vendeur', req.params.id, { motif });
  return res.status(200).json(result);
});

// -------------------- VÉRIFIER VENDEUR --------------------
exports.verifierVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.verifierVendeur(req.params.id);
  tracer(req, 'verifier_vendeur', 'vendeur', req.params.id);
  return res.status(200).json(result);
});

// -------------------- SIGNALEMENTS --------------------
exports.getSignalements = asyncHandler(async (req, res) => {
  const result = await AdminService.getSignalements();
  return res.status(200).json(result);
});

exports.traiterSignalement = asyncHandler(async (req, res) => {
  const result = await AdminService.traiterSignalement(req.params.id);
  tracer(req, 'traiter_signalement', 'signalement', req.params.id);
  return res.status(200).json(result);
});

exports.rejeterSignalement = asyncHandler(async (req, res) => {
  const result = await AdminService.rejeterSignalement(req.params.id);
  tracer(req, 'rejeter_signalement', 'signalement', req.params.id);
  return res.status(200).json(result);
});

// -------------------- KPIs --------------------

exports.revenusParMois = asyncHandler(async (req, res) => {
  const result = await AdminService.revenusParMois(req.query.annee);
  return res.status(200).json(result);
});

exports.inscriptionsMensuelles = asyncHandler(async (req, res) => {
  const result = await AdminService.inscriptionsMensuelles(req.query.annee);
  return res.status(200).json(result);
});

exports.abonnementsExpirationProche = asyncHandler(async (req, res) => {
  const result = await AdminService.abonnementsExpirationProche(req.query.jours);
  return res.status(200).json(result);
});

// -------------------- PAIEMENTS --------------------

exports.tousLesPaiements = asyncHandler(async (req, res) => {
  const result = await AdminService.tousLesPaiements(req.query);
  return res.status(200).json(result);
});

exports.paiementsEchoues = asyncHandler(async (req, res) => {
  const result = await AdminService.paiementsEchoues(req.query);
  return res.status(200).json(result);
});

// -------------------- ABONNEMENT MANUEL --------------------

exports.abonnementManuel = asyncHandler(async (req, res) => {
  const result = await AdminService.abonnementManuel(req.params.vendeurId, req.user.id);
  tracer(req, 'abonnement_manuel', 'abonnement', req.params.vendeurId);
  return res.status(201).json(result);
});

exports.revoquerAbonnement = asyncHandler(async (req, res) => {
  const result = await AdminService.revoquerAbonnement(req.params.id);
  tracer(req, 'revoquer_abonnement', 'abonnement', req.params.id);
  return res.status(200).json(result);
});

// -------------------- CATÉGORIES --------------------

exports.modifierCategorie = asyncHandler(async (req, res) => {
  const result = await AdminService.modifierCategorie(req.params.id, req.body);
  return res.status(200).json(result);
});

exports.supprimerCategorie = asyncHandler(async (req, res) => {
  // `remplacerPar` (query ou corps) : catégorie qui reprend produits et boutiques.
  const remplacerPar = req.query.remplacerPar || req.body?.remplacerPar || null;
  const result = await AdminService.supprimerCategorie(req.params.id, { remplacerPar });
  tracer(req, 'supprimer_categorie', 'categorie', req.params.id);
  return res.status(200).json(result);
});

exports.listerCategories = asyncHandler(async (req, res) => {
  const result = await AdminService.listerCategories();
  return res.status(200).json({ success: true, ...result });
});

exports.reordonnerCategories = asyncHandler(async (req, res) => {
  const result = await AdminService.reordonnerCategories(req.body?.ids);
  return res.status(200).json({ success: true, ...result });
});

// -------------------- NOTIFICATION BROADCAST --------------------

exports.notificationGlobale = asyncHandler(async (req, res) => {
  const { titre, message, type, cible } = req.body;
  if (!titre || !message) throw new BadRequestError('titre et message sont requis');

  const result = await AdminService.notificationGlobale({ titre, message, type, cible });
  return res.status(201).json(result);
});

// -------------------- MODÉRATION AVANCÉE --------------------

exports.produitsEnAttente = asyncHandler(async (req, res) => {
  const result = await AdminService.produitsEnAttente();
  return res.status(200).json(result);
});

// -------------------- COMMANDES (e-commerce) --------------------

exports.toutesCommandes = asyncHandler(async (req, res) => {
  const { statut, boutiqueId, recherche, page, limit } = req.query;
  const result = await AdminService.toutesLesCommandes({
    statut, boutiqueId, recherche, page, limit,
  });
  return res.status(200).json(result);
});

exports.statsEcommerce = asyncHandler(async (req, res) => {
  const result = await AdminService.statsEcommerce();
  return res.status(200).json(result);
});

// -------------------- DEMANDES DE RETOUR / REMBOURSEMENT --------------------

exports.listerDemandesRetour = asyncHandler(async (req, res) => {
  const { statut, recherche, page, limit } = req.query;
  const result = await DemandeRetourService.listerDemandes({ statut, recherche, page, limit });
  return res.status(200).json({ success: true, ...result });
});

exports.traiterDemandeRetour = asyncHandler(async (req, res) => {
  const { action, reponseAdmin } = req.body;
  const demande = await DemandeRetourService.traiterDemande(req.params.id, { action, reponseAdmin });
  tracer(req, `demande_retour_${action}`, 'demande_retour', req.params.id, { reponseAdmin });
  return res.status(200).json({ success: true, demande });
});

// -------------------- LOGS D'AUDIT --------------------

exports.listerAuditLogs = asyncHandler(async (req, res) => {
  const { page, limit, adminId, action, cible, du, au, recherche } = req.query;
  const result = await AuditService.lister({ page, limit, adminId, action, cible, du, au, recherche });
  return res.status(200).json({ success: true, ...result });
});

exports.resumeActivite = asyncHandler(async (req, res) => {
  const { du, au } = req.query;
  return res.status(200).json({ success: true, ...(await AuditService.resume({ du, au })) });
});


// ── Clients et vendeurs : création, modification, réactivation ──────────────
exports.creerVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.creerUtilisateur('Vendeur', req.body || {});
  tracer(req, 'creer_vendeur', 'vendeur', result.utilisateur.id);
  res.status(201).json(result);
});

exports.modifierVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.modifierUtilisateur('Vendeur', req.params.id, req.body || {});
  tracer(req, 'modifier_vendeur', 'vendeur', req.params.id);
  res.json(result);
});

exports.creerAcheteur = asyncHandler(async (req, res) => {
  const result = await AdminService.creerUtilisateur('Acheteur', req.body || {});
  tracer(req, 'creer_acheteur', 'acheteur', result.utilisateur.id);
  res.status(201).json(result);
});

exports.modifierAcheteur = asyncHandler(async (req, res) => {
  const result = await AdminService.modifierUtilisateur('Acheteur', req.params.id, req.body || {});
  tracer(req, 'modifier_acheteur', 'acheteur', req.params.id);
  res.json(result);
});

exports.activerAcheteur = asyncHandler(async (req, res) => {
  const result = await AdminService.activerAcheteur(req.params.id);
  tracer(req, 'activer_acheteur', 'acheteur', req.params.id);
  res.json(result);
});

exports.supprimerVendeur = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerUtilisateur(req.params.id, 'Vendeur');
  tracer(req, 'supprimer_vendeur', 'vendeur', req.params.id);
  res.json(result);
});

exports.supprimerAcheteur = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerUtilisateur(req.params.id, 'Acheteur');
  tracer(req, 'supprimer_acheteur', 'acheteur', req.params.id);
  res.json(result);
});


// -------------------- CATALOGUE : BOUTIQUES, PRODUITS, COMMANDES --------------------
// Un produit et une commande appartiennent toujours à une boutique.

const CHAMPS_PRODUIT = ['boutiqueId', 'nom', 'description', 'prix', 'prix_promo', 'quantite', 'categorieId', 'marque', 'disponible'];
const champsProduit = (body) => Object.fromEntries(
  CHAMPS_PRODUIT.filter((c) => body[c] !== undefined).map((c) => [c, body[c]]),
);

exports.optionsBoutiques = asyncHandler(async (req, res) => {
  res.status(200).json(await AdminCatalogueService.optionsBoutiques());
});

exports.listerProduits = asyncHandler(async (req, res) => {
  const { boutiqueId, statut, recherche, page, limit } = req.query;
  res.status(200).json(await AdminCatalogueService.listerProduits({
    boutiqueId, statut, recherche, page, limit,
  }));
});

exports.detailProduit = asyncHandler(async (req, res) => {
  res.status(200).json(await AdminCatalogueService.detailProduit(req.params.id));
});

exports.creerProduit = asyncHandler(async (req, res) => {
  const result = await AdminCatalogueService.creerProduit({ ...champsProduit(req.body), image: req.file });
  tracer(req, 'creer_produit', 'produit', result.produit.id, { boutiqueId: req.body.boutiqueId });
  res.status(201).json({ message: 'Produit ajouté', ...result });
});

exports.modifierProduit = asyncHandler(async (req, res) => {
  const donnees = champsProduit(req.body);
  if (req.file) donnees.image = req.file;
  const result = await AdminCatalogueService.modifierProduit(req.params.id, donnees);
  tracer(req, 'modifier_produit', 'produit', req.params.id);
  res.status(200).json({ message: 'Produit mis à jour', ...result });
});

exports.detailCommande = asyncHandler(async (req, res) => {
  res.status(200).json(await AdminCatalogueService.detailCommande(req.params.id));
});

exports.creerCommande = asyncHandler(async (req, res) => {
  const {
    boutiqueId, acheteurId, client, items, modeLivraison, modePaiement,
    adresseLivraison, numeroTelephone, note,
  } = req.body;
  const result = await AdminCatalogueService.creerCommande({
    boutiqueId, acheteurId, client, items, modeLivraison, modePaiement,
    adresseLivraison, numeroTelephone, note,
  });
  tracer(req, 'creer_commande', 'commande', result.commande.id, { boutiqueId });
  res.status(201).json({ message: 'Commande créée', ...result });
});

exports.modifierCommande = asyncHandler(async (req, res) => {
  const result = await AdminCatalogueService.modifierCommande(req.params.id, req.body || {}, req.user.id);
  tracer(req, 'modifier_commande', 'commande', req.params.id, { statut: req.body?.statut });
  res.status(200).json({ message: 'Commande mise à jour', ...result });
});

exports.supprimerCommande = asyncHandler(async (req, res) => {
  const result = await AdminCatalogueService.supprimerCommande(req.params.id);
  tracer(req, 'supprimer_commande', 'commande', req.params.id);
  res.status(200).json(result);
});

// -------------------- SITE WEB D'UNE BOUTIQUE --------------------
exports.basculerSiteBoutique = asyncHandler(async (req, res) => {
  const active = req.body?.active;
  if (typeof active !== 'boolean') throw new BadRequestError('Indiquez active : true ou false');
  const result = await AdminService.basculerSiteBoutique(req.params.id, active);
  tracer(req, active ? 'activer_site' : 'desactiver_site', 'boutique', req.params.id, { nom: result.boutique.nom });
  return res.status(200).json(result);
});

exports.supprimerSiteBoutique = asyncHandler(async (req, res) => {
  const result = await AdminService.supprimerSiteBoutique(req.params.id);
  tracer(req, 'supprimer_site', 'boutique', req.params.id, { nom: result.boutique.nom });
  return res.status(200).json(result);
});

// -------------------- VERSEMENTS AUX VENDEURS --------------------
//
// La plateforme fait le virement à la main (Wave ou Orange Money depuis son
// propre compte), puis vient marquer la ligne. Rien ici n'envoie d'argent :
// voir l'en-tête de `versement.model.js`.

exports.listerVersements = asyncHandler(async (req, res) => {
  const data = await VersementService.listerAdmin({
    statut: req.query.statut,
    page: req.query.page,
    limite: req.query.limite,
  });
  return res.status(200).json({ success: true, message: 'Versements chargés.', data });
});

exports.traiterVersement = asyncHandler(async (req, res) => {
  const versement = await VersementService.traiter(req.params.id, req.user?.id, {
    statut: req.body?.statut,
    reference: req.body?.reference,
    motifRejet: req.body?.motifRejet,
  });
  // Tracé sans condition : un mouvement d'argent doit laisser le nom de qui
  // l'a décidé, le montant et la référence du virement.
  tracer(req, `versement_${versement.statut}`, 'versement', versement.id, {
    montant: versement.montant,
    methode: versement.methode,
    reference: versement.reference,
  });
  return res.status(200).json({ success: true, message: 'Demande traitée.', data: versement });
});
