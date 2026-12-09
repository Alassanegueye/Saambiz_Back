const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Pièce comptable émise au paiement d'une commande.
 *
 * ── POURQUOI UNE TABLE, ET PAS UN RENDU À LA VOLÉE ──
 *
 * Une facture n'est pas une vue sur la commande : c'est un document figé. Si
 * le PDF était reconstruit depuis les données vivantes à chaque consultation,
 * renommer un produit ou changer un prix réécrirait silencieusement des
 * factures passées — un client et un vendeur regardant « la même » facture à
 * six mois d'écart n'y liraient pas la même chose.
 *
 * D'où `donnees` : l'instantané COMPLET au moment de l'émission (boutique,
 * client, chaque ligne avec son prix, les totaux). Le PDF se régénère à
 * l'identique à partir de lui, et de lui seul. `empreinte` en est la preuve.
 *
 * ── CE QUE `fichier` À NULL VEUT DIRE ──
 *
 * La ligne est créée DANS la transaction du paiement, le PDF est rendu APRÈS
 * le commit. Entre les deux, `fichier` est null : la facture existe, elle a
 * son numéro, son PDF n'est pas encore écrit. L'endpoint le produit alors à
 * la première consultation.
 *
 * C'est délibéré : rendre le PDF dans la transaction ferait annuler un
 * encaissement réel parce qu'une écriture de fichier a échoué.
 */
const Facture = sequelize.define('Facture', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  // FAC-<SLUG BOUTIQUE>-<ANNÉE>-<0001>, alloué par `compteur_facture`.
  //
  // Le slug est FIGÉ ici au moment de l'émission. Une boutique qui change de
  // nom l'an prochain ne renumérote pas ses factures passées — et la suite
  // d'une boutique reste continue, ce qu'un contrôle regarde en premier.
  numero: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
  },

  // Une facture par commande. L'unicité est la garantie qu'un double appel du
  // webhook, ou une confirmation jouée deux fois, n'émet pas deux pièces pour
  // la même vente.
  commandeId: {
    type: DataTypes.UUID,
    allowNull: false,
    unique: true,
    field: 'commande_id',
  },

  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    field: 'vendeur_id',
  },

  // Null pour une commande passée depuis la vitrine, sans compte : le client
  // existe alors seulement par son nom et son téléphone, figés dans `donnees`.
  acheteurId: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'acheteur_id',
  },

  emiseLe: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
    field: 'emise_le',
  },

  montantTotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
  },

  devise: {
    type: DataTypes.STRING(3),
    allowNull: false,
    defaultValue: 'XOF',
  },

  // `annulee` ne supprime rien : une pièce comptable annulée reste, avec sa
  // place dans la suite. C'est un avoir qui porte le contre-mouvement.
  statut: {
    type: DataTypes.ENUM('emise', 'annulee'),
    allowNull: false,
    defaultValue: 'emise',
  },

  // Renseigné sur un AVOIR : la facture qu'il contre-passe.
  avoirDeId: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'avoir_de_id',
  },

  // « prive:factures/<vendeur>/<année>/<numéro>.pdf ». Null tant que le PDF
  // n'a pas été rendu — voir l'explication en tête de fichier.
  fichier: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },

  // SHA-256 du PDF. Deux usages : prouver qu'un fichier téléchargé est bien
  // celui qui a été émis, et vérifier en test qu'un rendu reste identique.
  empreinte: {
    type: DataTypes.STRING(64),
    allowNull: true,
  },

  // L'INSTANTANÉ. Tout ce qu'il faut pour reconstruire le PDF sans relire
  // aucune autre table. Voir `facture.service.js` pour sa forme.
  donnees: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: {},
  },
}, {
  tableName: 'facture',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  // Ces index sont posés par `sync({ force: false })`, qui crée la table
  // ENTIÈRE puisqu'elle n'existe nulle part encore. Le piège du 2026-12-04 ne
  // s'applique pas ici : il ne concerne qu'un index déclaré sur une colonne
  // qu'une MIGRATION ajoute à une table DÉJÀ existante. Voir
  // `tests/unitaires/indexAvantMigration.test.js`, qui vérifie la distinction.
  indexes: [
    { fields: ['vendeur_id'] },   // « mes factures » côté vendeur
    { fields: ['acheteur_id'] },  // « mes factures » côté client
    { fields: ['emise_le'] },     // exports comptables par période
  ],
});

module.exports = Facture;
