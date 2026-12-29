// models/reputationBoutique.model.js
//
// La réputation d'une boutique : ce que ses 90 derniers jours disent d'elle.
//
// ── POURQUOI UNE TABLE, ET PAS DES COLONNES SUR `boutique` ──
//
// Tout ce qui est ici est DÉRIVÉ : rien n'est saisi par le vendeur, rien
// n'est modifié par une route. Un travail nocturne recalcule chaque ligne à
// partir des commandes, de l'historique, des messages et des avis. Mettre ces
// chiffres sur `boutique` mélangerait des données que le vendeur possède avec
// des données que la plateforme calcule : un bug du calcul pourrait alors
// abîmer le nom ou le téléphone de la boutique. Ici, le pire qu'il puisse
// faire est d'écrire un mauvais score — que la passe suivante corrige.
//
// Et `boutique` compte déjà une quarantaine de colonnes.
//
// ── POURQUOI 90 JOURS, ET NON TOUT L'HISTORIQUE ──
//
// Un commerçant qui livrait mal il y a un an et qui s'est repris ne doit pas
// porter sa faute éternellement ; un commerçant qui livrait bien et qui s'est
// relâché ne doit pas vivre sur sa réputation passée. La fenêtre glissante
// dit où en est la boutique MAINTENANT, ce qui est la seule chose utile à un
// acheteur. Elle borne aussi les requêtes d'agrégation.
//
// ── POURQUOI LES SCORES SONT NULLABLES ──
//
// `null` ne veut pas dire zéro, il veut dire « on ne sait pas encore ». Une
// boutique de trois commandes dont une annulée afficherait 33 % d'annulation :
// le chiffre serait exact et le jugement faux. En dessous du seuil, on
// n'affiche rien plutôt qu'un chiffre qui trompe. Un zéro aurait été lu comme
// « ce vendeur est mauvais » par chaque acheteur de la place.
const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

const ReputationBoutique = sequelize.define('ReputationBoutique', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  boutiqueId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'boutique', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  /// Dupliqué depuis `boutique` pour que le calcul n'ait pas à joindre :
  /// toutes les mesures partent des commandes, qui portent `vendeur_id`.
  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
  },

  // ── CE QUI A ÉTÉ COMPTÉ ─────────────────────────────────────────────

  /// Commandes arrivées à un état définitif dans la fenêtre : livrées,
  /// annulées ou rejetées. Les commandes en cours ne comptent pas — elles
  /// n'ont encore rien prouvé, ni en bien ni en mal.
  commandesTotal: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },

  commandesLivrees: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },

  /// Annulations et rejets DONT LE VENDEUR EST L'AUTEUR, lus dans
  /// `historique_commande.auteur_role`. Une annulation demandée par
  /// l'acheteur ne dit rien du commerçant : la compter reviendrait à punir
  /// un vendeur pour les hésitations de ses clients.
  annulationsVendeur: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },

  // ── CE QUI EN EST TIRÉ ───────────────────────────────────────────────

  /// En pourcentage, borné à deux décimales. `null` sous le seuil de volume.
  tauxAnnulation: { type: DataTypes.DECIMAL(5, 2), allowNull: true },

  /// Heures entre « commande confirmée » et « prête / en livraison », en
  /// moyenne. `null` si aucune commande de la fenêtre n'a franchi cette
  /// étape — ce qui arrive aux boutiques toutes neuves.
  delaiPreparationHeures: { type: DataTypes.DECIMAL(8, 2), allowNull: true },

  /// Heures entre le message d'un acheteur et la première réponse du
  /// vendeur. `null` si personne ne lui a écrit.
  ///
  /// C'est bien le délai de RÉPONSE, pas de lecture : `message.lu` est un
  /// booléen, pas une date, donc l'heure de lecture n'existe nulle part.
  delaiReponseHeures: { type: DataTypes.DECIMAL(8, 2), allowNull: true },

  noteMoyenne: { type: DataTypes.DECIMAL(2, 1), allowNull: true },
  nombreAvis: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },

  /// 0 à 100, ou `null` tant qu'il n'y a pas de quoi le calculer.
  scoreFiabilite: { type: DataTypes.INTEGER, allowNull: true },

  /// Le badge. Un booléen et non un classement : voir
  /// `reputation.service.js`, qui explique pourquoi un palmarès des plus
  /// gros vendeurs aurait fermé la place aux nouveaux.
  topVendeur: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },

  /// Quand la ligne a été recalculée. Affiché nulle part, mais c'est ce
  /// qu'on regarde en premier quand un vendeur conteste son score.
  calculeLe: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  tableName: 'reputation_boutique',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    // Une seule ligne par boutique : la passe nocturne met à jour, elle
    // n'empile pas. Sans cette unicité, deux exécutions concurrentes
    // laisseraient deux réputations contradictoires pour la même boutique.
    { unique: true, fields: ['boutique_id'] },
    // Les listes « meilleurs vendeurs » filtrent là-dessus.
    { fields: ['top_vendeur'] },
  ],
});

module.exports = ReputationBoutique;
