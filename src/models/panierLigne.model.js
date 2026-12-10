const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Une ligne du panier d'un acheteur, conservée sur le serveur.
 *
 * ── CE QUI N'EST PAS ICI, ET POURQUOI ──
 *
 * Ni le nom du produit, ni son prix, ni sa photo, ni le nom de la boutique.
 * Le téléphone, lui, les garde — c'est ce qui lui permet d'afficher le panier
 * hors ligne. Le serveur ne garde QUE ce qui identifie la ligne.
 *
 * La raison est simple : un panier n'est pas une commande. Si le prix était
 * figé à l'ajout, un client qui laisse un article trois semaines le paierait
 * au prix d'il y a trois semaines — ou croirait le payer à ce prix, et
 * découvrirait l'écart à la caisse. Le prix est donc relu sur le produit à
 * chaque lecture, et c'est la COMMANDE qui le fige (voir `ligneCommande`).
 *
 * Conséquence assumée : un produit retiré de la vente disparaît du panier, et
 * le client en est averti plutôt que de l'apprendre au paiement.
 *
 * ── POURQUOI UNE LIGNE PAR VARIANTE ──
 *
 * `cle` vaut « produitId » ou « produitId|Taille=XL&Parfum=Bissap ». Deux
 * tailles du même habit sont deux lignes, comme sur le téléphone — c'est la
 * même clé que `PanierItem.cle` côté mobile, et c'est ce qui permet de
 * rapprocher les deux paniers sans deviner.
 */
const PanierLigne = sequelize.define('PanierLigne', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  acheteurId: {
    type: DataTypes.UUID,
    allowNull: false,
    field: 'acheteur_id',
  },

  produitId: {
    type: DataTypes.UUID,
    allowNull: false,
    field: 'produit_id',
  },

  // { "Tailles": "XL", "Parfums": "Bissap" } — tel que le client a choisi.
  options: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: {},
  },

  quantite: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
    validate: { min: 1 },
  },

  // Produit + options, normalisé. Unique par acheteur : c'est ce qui fait
  // qu'une synchronisation jouée deux fois ne double pas les quantités.
  cle: {
    type: DataTypes.STRING(300),
    allowNull: false,
  },
}, {
  tableName: 'panier_ligne',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  // Ces index sont posés par `sync({ force: false })`, qui crée la table
  // ENTIÈRE puisqu'elle n'existe nulle part encore. Le piège du 2026-12-04 ne
  // concerne qu'un index déclaré sur une colonne qu'une MIGRATION ajoute à une
  // table déjà existante — voir `tests/unitaires/indexAvantMigration.test.js`.
  indexes: [
    { fields: ['acheteur_id'] },
    { unique: true, fields: ['acheteur_id', 'cle'] },
    // La relance du panier abandonné balaie par date de dernière touche.
    { fields: ['updated_at'] },
  ],
});

module.exports = PanierLigne;
