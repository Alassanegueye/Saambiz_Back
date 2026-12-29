const sequelize = require('../config/db');
const Boutique = require('./boutique.model');
const VerificationEmail = require('./verificationEmail.model');
const LienSuivi = require('./lienSuivi.model');
const Utilisateur = require('./utilisateur.model');
const Menu = require('./menu.model');
const Permission = require('./permission.model');
const Produit = require('./produit.model');
const Categorie = require('./categorie.model');
const Abonnement = require('./abonnement.model');
const Paiement = require('./paiement.model');
const Commande = require('./commande.model');
const LigneCommande = require('./ligneCommande.model');
const UserOtp = require('./userOtp.model');
const Favori = require('./favori.model');
const Message = require('./message.model');
const Promotion = require('./promotion.model');
const Notification = require('./notification.model');
const Signalement = require('./signalement.model');
const TokenBlacklist = require('./tokenBlacklist.model');
const RefreshToken   = require('./refreshToken.model');
const ConfigApp = require('./configApp.model');
const QuestionFrequente = require('./questionFrequente.model');
const MessageSite = require('./messageSite.model');
const DeviceToken = require('./deviceToken.model');
const ProduitImage = require('./produitImage.model');
const VarianteProduit = require('./varianteProduit.model');
const DemandeRetour = require('./demandeRetour.model');
const AuditLog = require('./auditLog.model');
const HistoriqueCommande = require('./historiqueCommande.model');
const Facture = require('./facture.model');
const PanierLigne = require('./panierLigne.model');
const PanierRelance = require('./panierRelance.model');
const MouvementPortefeuille = require('./mouvementPortefeuille.model');
const Versement = require('./versement.model');
const Avis = require('./avis.model');
const PreferenceClient = require('./preferenceClient.model');
const BoutiqueCategorie = require('./boutiqueCategorie.model');
const FraisLivraison = require('./fraisLivraison.model');
const Story = require('./story.model');
const StoryVue = require('./storyVue.model');
const ReputationBoutique = require('./reputationBoutique.model');

// ===================== ASSOCIATIONS EXISTANTES =====================

Utilisateur.hasMany(Boutique, { foreignKey: 'vendeurId', as: 'boutiques' });
Boutique.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

Utilisateur.hasMany(Produit, { foreignKey: 'vendeurId', as: 'produits' });
Produit.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

Categorie.hasMany(Produit, { foreignKey: 'categorieId', as: 'produits' });
Produit.belongsTo(Categorie, { foreignKey: 'categorieId', as: 'categorie' });

// Catégories d'une boutique : 1 à 3, dont une principale (boutique_categorie).
// `boutique.categorie` (texte) reste renseigné avec le nom de la principale,
// pour les écrans qui le lisent encore.
Boutique.belongsToMany(Categorie, {
  through: BoutiqueCategorie, foreignKey: 'boutiqueId', otherKey: 'categorieId', as: 'categories',
});
Categorie.belongsToMany(Boutique, {
  through: BoutiqueCategorie, foreignKey: 'categorieId', otherKey: 'boutiqueId', as: 'boutiques',
});
Boutique.hasMany(BoutiqueCategorie, { foreignKey: 'boutiqueId', as: 'liensCategories' });
BoutiqueCategorie.belongsTo(Boutique, { foreignKey: 'boutiqueId', as: 'boutique' });
Categorie.hasMany(BoutiqueCategorie, { foreignKey: 'categorieId', as: 'liensBoutiques' });
BoutiqueCategorie.belongsTo(Categorie, { foreignKey: 'categorieId', as: 'categorie' });

Utilisateur.hasMany(Abonnement, { foreignKey: 'utilisateurId', as: 'abonnements' });
Abonnement.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

Utilisateur.hasMany(Paiement, { foreignKey: 'utilisateurId', as: 'paiements' });
Paiement.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

Abonnement.hasMany(Paiement, { foreignKey: 'abonnementId', as: 'paiements' });
Paiement.belongsTo(Abonnement, { foreignKey: 'abonnementId', as: 'abonnement' });

// ===================== COMMANDES =====================

// Acheteur ↔ Commandes
Utilisateur.hasMany(Commande, { foreignKey: 'acheteurId', as: 'commandesAchetees' });
Commande.belongsTo(Utilisateur, { foreignKey: 'acheteurId', as: 'acheteur' });

// Vendeur ↔ Commandes reçues
Utilisateur.hasMany(Commande, { foreignKey: 'vendeurId', as: 'commandesRecues' });
Commande.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

// Commande ↔ Lignes
Commande.hasMany(LigneCommande, { foreignKey: 'commandeId', as: 'lignes' });
LigneCommande.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });

// Ligne ↔ Produit (snapshot conservé même si le produit est supprimé)
Produit.hasMany(LigneCommande, { foreignKey: 'produitId', as: 'lignesCommande' });
LigneCommande.belongsTo(Produit, { foreignKey: 'produitId', as: 'produit' });

// Commande ↔ Paiement
Commande.hasMany(Paiement, { foreignKey: 'commandeId', as: 'paiements' });
Paiement.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });

// ===================== FAVORIS =====================

Utilisateur.hasMany(Favori, { foreignKey: 'acheteurId', as: 'favoris' });
Boutique.hasMany(Favori, { foreignKey: 'boutiqueId', as: 'favoris' });
Favori.belongsTo(Utilisateur, { foreignKey: 'acheteurId', as: 'acheteur' });
Favori.belongsTo(Boutique, { foreignKey: 'boutiqueId', as: 'boutique' });

// ===================== MESSAGES =====================

Utilisateur.hasMany(Message, { foreignKey: 'expediteurId', as: 'messagesEnvoyes' });
Utilisateur.hasMany(Message, { foreignKey: 'destinataireId', as: 'messagesRecus' });
Message.belongsTo(Utilisateur, { foreignKey: 'expediteurId', as: 'expediteur' });
Message.belongsTo(Utilisateur, { foreignKey: 'destinataireId', as: 'destinataire' });

// Messages laissés par les visiteurs sur la page Contact du site d'une boutique.
Utilisateur.hasMany(MessageSite, { foreignKey: 'vendeurId', as: 'messagesSite' });
MessageSite.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

// ===================== PROMOTIONS =====================

Produit.hasMany(Promotion, { foreignKey: 'produitId', as: 'promotions' });
Utilisateur.hasMany(Promotion, { foreignKey: 'vendeurId', as: 'promotions' });
Promotion.belongsTo(Produit, { foreignKey: 'produitId' });
Promotion.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

// ===================== NOTIFICATIONS =====================

Utilisateur.hasMany(Notification, { foreignKey: 'utilisateurId', as: 'notifications' });
Notification.belongsTo(Utilisateur, { foreignKey: 'utilisateurId' });

// ===================== USER OTP =====================

Utilisateur.hasOne(UserOtp, { foreignKey: 'utilisateurId', as: 'otp' });
UserOtp.belongsTo(Utilisateur, { foreignKey: 'utilisateurId' });

// ===================== SIGNALEMENTS =====================

Utilisateur.hasMany(Signalement, { foreignKey: 'signaleurId', as: 'signalements' });
Signalement.belongsTo(Utilisateur, { foreignKey: 'signaleurId', as: 'signaleur' });

// ===================== DEVICE TOKENS (FCM push) =====================

Utilisateur.hasMany(DeviceToken, { foreignKey: 'utilisateurId', as: 'deviceTokens' });
DeviceToken.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

// ===================== RBAC : MENUS & PERMISSIONS =====================

Utilisateur.hasMany(Permission, { foreignKey: 'userId', as: 'permissions' });
Permission.belongsTo(Utilisateur, { foreignKey: 'userId', as: 'utilisateur' });

Menu.hasMany(Permission, { foreignKey: 'menuId', as: 'permissions' });
Permission.belongsTo(Menu, { foreignKey: 'menuId', as: 'menu' });

// ===================== IMAGES MULTIPLES PRODUIT =====================

Produit.hasMany(ProduitImage, { foreignKey: 'produitId', as: 'images' });
ProduitImage.belongsTo(Produit, { foreignKey: 'produitId' });

// ===================== STOCK PAR VARIANTE =====================
// Le stock d'un produit décliné vit dans ses variantes ; `produit.quantite`
// en est la somme, recalculée à chaque mouvement.

Produit.hasMany(VarianteProduit, { foreignKey: 'produitId', as: 'variantes', onDelete: 'CASCADE' });
VarianteProduit.belongsTo(Produit, { foreignKey: 'produitId', as: 'produit' });

// Une ligne de commande garde la variante dont elle a sorti le stock, pour
// savoir à qui le rendre en cas d'annulation.
VarianteProduit.hasMany(LigneCommande, { foreignKey: 'varianteId', as: 'lignesCommande' });
LigneCommande.belongsTo(VarianteProduit, { foreignKey: 'varianteId', as: 'variante' });

// ===================== DEMANDES DE RETOUR / REMBOURSEMENT =====================

Commande.hasMany(DemandeRetour, { foreignKey: 'commandeId', as: 'demandesRetour' });
DemandeRetour.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });

Utilisateur.hasMany(DemandeRetour, { foreignKey: 'acheteurId', as: 'demandesRetour' });
DemandeRetour.belongsTo(Utilisateur, { foreignKey: 'acheteurId', as: 'acheteur' });

// ===================== AUDIT LOG (ADMIN) =====================

// Historique d'une commande : lecture seule, jamais supprimé avec elle.
Commande.hasMany(HistoriqueCommande, { foreignKey: 'commandeId', as: 'historique' });
HistoriqueCommande.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });

// Une commande, au plus une facture. `hasOne` et non `hasMany` : l'unicité
// est portée par la colonne, cette association ne fait que la refléter.
Commande.hasOne(Facture, { foreignKey: 'commandeId', as: 'facture' });
Facture.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });
// Un avoir pointe la facture qu'il contre-passe. Même table, lien sur elle-même.
Facture.belongsTo(Facture, { foreignKey: 'avoirDeId', as: 'factureAnnulee' });

// ── Panier conservé sur le compte ───────────────────────────────────
// `onDelete: CASCADE` des deux côtés : un compte supprimé n'a pas de panier,
// et un produit retiré du catalogue ne doit pas laisser une ligne orpheline
// que la lecture devrait filtrer à chaque fois.
Utilisateur.hasMany(PanierLigne, { foreignKey: 'acheteurId', as: 'panier', onDelete: 'CASCADE' });
PanierLigne.belongsTo(Utilisateur, { foreignKey: 'acheteurId', as: 'acheteur' });
PanierLigne.belongsTo(Produit, { foreignKey: 'produitId', as: 'produit', onDelete: 'CASCADE' });
Produit.hasMany(PanierLigne, { foreignKey: 'produitId', as: 'lignesPanier', onDelete: 'CASCADE' });

// ── Portefeuille vendeur ────────────────────────────────────────────
// Le grand livre suit le compte : un vendeur supprimé n'a plus de solde à
// afficher. La commande, elle, se détache sans emporter la ligne (SET NULL
// dans le modèle) — l'argent gagné reste, seule son origine se perd.
Utilisateur.hasMany(MouvementPortefeuille, { foreignKey: 'vendeurId', as: 'mouvements', onDelete: 'CASCADE' });
MouvementPortefeuille.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });
MouvementPortefeuille.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });
MouvementPortefeuille.belongsTo(Versement, { foreignKey: 'versementId', as: 'versement' });

Utilisateur.hasMany(Versement, { foreignKey: 'vendeurId', as: 'versements', onDelete: 'CASCADE' });
Versement.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });
Versement.belongsTo(Utilisateur, { foreignKey: 'traiteeParId', as: 'traitePar' });
Versement.hasMany(MouvementPortefeuille, { foreignKey: 'versementId', as: 'mouvements' });

Utilisateur.hasMany(AuditLog, { foreignKey: 'adminId', as: 'auditLogs' });
AuditLog.belongsTo(Utilisateur, { foreignKey: 'adminId', as: 'admin' });

// ===================== AVIS (NOTATION BOUTIQUE ET PRODUIT) =====================

Utilisateur.hasMany(Avis, { foreignKey: 'acheteurId', as: 'avis' });
Avis.belongsTo(Utilisateur, { foreignKey: 'acheteurId', as: 'acheteur' });

Boutique.hasMany(Avis, { foreignKey: 'boutiqueId', as: 'avis' });
Avis.belongsTo(Boutique, { foreignKey: 'boutiqueId', as: 'boutique' });

// Avis portant sur un produit précis (`produitId` renseigné).
Produit.hasMany(Avis, { foreignKey: 'produitId', as: 'avis', onDelete: 'CASCADE' });
Avis.belongsTo(Produit, { foreignKey: 'produitId', as: 'produit' });

// Sessions : un utilisateur peut être connecté sur plusieurs appareils,
// dans la limite du plafond fixé par refreshTokenConfig.
Utilisateur.hasMany(RefreshToken, { foreignKey: 'utilisateurId', as: 'sessions', onDelete: 'CASCADE' });
RefreshToken.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

// Préférences d'accueil : une ligne par acheteur connecté.
Utilisateur.hasOne(PreferenceClient, { foreignKey: 'utilisateurId', as: 'preferences' });
PreferenceClient.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

// Frais de livraison du vendeur : une ligne au plus, d'où `hasOne`. Son
// absence n'est pas une erreur — elle veut dire « livraison à convenir ».
Utilisateur.hasOne(FraisLivraison, { foreignKey: 'vendeurId', as: 'fraisLivraison', onDelete: 'CASCADE' });
FraisLivraison.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });

// Lien de suivi d'une commande sans compte : rattaché à la commande qui l'a
// fait naître, détaché si elle disparaît — le lien reste alors valable pour
// les autres commandes de la même adresse.
Commande.hasMany(LienSuivi, { foreignKey: 'commandeId', as: 'liensSuivi' });
LienSuivi.belongsTo(Commande, { foreignKey: 'commandeId', as: 'commande' });

// Les stories d'une boutique. Le produit est en `SET NULL` côté base : une
// story survit à la suppression du produit qu'elle mettait en avant, elle
// cesse simplement de mener quelque part.
Boutique.hasMany(Story, { foreignKey: 'boutiqueId', as: 'stories' });
Story.belongsTo(Boutique, { foreignKey: 'boutiqueId', as: 'boutique' });
Story.belongsTo(Utilisateur, { foreignKey: 'vendeurId', as: 'vendeur' });
Story.belongsTo(Produit, { foreignKey: 'produitId', as: 'produit' });

Story.hasMany(StoryVue, { foreignKey: 'storyId', as: 'vuesDetail' });
StoryVue.belongsTo(Story, { foreignKey: 'storyId', as: 'story' });
StoryVue.belongsTo(Utilisateur, { foreignKey: 'utilisateurId', as: 'utilisateur' });

// La réputation : une ligne par boutique, recalculée chaque nuit.
//
// hasOne et non hasMany : une boutique n'a qu'une réputation. Et elle peut
// n'en avoir aucune — une boutique ouverte ce matin n'a encore rien prouvé.
// C'est un état normal, pas un trou à combler par une ligne à zéro, qui se
// lirait « ce vendeur est mauvais » au lieu de « on ne sait pas encore ».
Boutique.hasOne(ReputationBoutique, { foreignKey: 'boutiqueId', as: 'reputation' });
ReputationBoutique.belongsTo(Boutique, { foreignKey: 'boutiqueId', as: 'boutique' });

module.exports = {
  sequelize,
  Utilisateur, Produit, Categorie, Boutique, Abonnement, Paiement,
  Commande, LigneCommande,
  UserOtp, Favori, Message, Promotion, Notification,
  Signalement, TokenBlacklist, RefreshToken, ConfigApp, QuestionFrequente, DeviceToken, MessageSite,
  Menu, Permission,
  ProduitImage, VarianteProduit, DemandeRetour, AuditLog, HistoriqueCommande, Avis, PreferenceClient,
  VerificationEmail, BoutiqueCategorie, LienSuivi,
  Facture,
  PanierLigne, PanierRelance,
  MouvementPortefeuille, Versement,
  FraisLivraison,
  Story, StoryVue,
  ReputationBoutique,
};
