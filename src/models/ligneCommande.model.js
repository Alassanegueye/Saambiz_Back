// models/ligneCommande.model.js
const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

const LigneCommande = sequelize.define('LigneCommande', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  commandeId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'commande', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  produitId: {
    type: DataTypes.UUID,
    allowNull: true, // produit peut être supprimé plus tard → on garde le snapshot
    references: { model: 'produit', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
  },

  // Snapshots figés au moment de la commande (le produit peut changer/disparaître)
  nomProduit: {
    type: DataTypes.STRING,
    allowNull: false,
  },

  imageProduit: {
    type: DataTypes.TEXT,
    allowNull: true,
  },

  prixUnitaire: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },

  quantite: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 1 },
  },

  // Options choisies par le client : { Taille: 'XL', Parfum: 'Bissap' }.
  options: {
    type: DataTypes.JSONB,
    allowNull: true,
  },

  /**
   * La déclinaison dont cette ligne a sorti le stock, quand le produit en a.
   *
   * `options` dit ce que le client a choisi ; `varianteId` dit à quel compteur
   * la vente a été imputée. Les deux sont nécessaires : sans l'identifiant,
   * annuler une commande rendrait le stock à une variante devinée à nouveau
   * depuis les options — et une variante renommée entre-temps le ferait
   * atterrir ailleurs, ou nulle part.
   *
   * Nul pour un produit sans variante, et pour les commandes d'avant.
   * `SET NULL` plutôt que `CASCADE` : une ligne de commande est une archive
   * comptable, elle ne disparaît pas parce que le vendeur a retiré une taille.
   */
  varianteId: {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'variante_produit', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
  },
  sousTotal: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },

}, {
  tableName: 'ligne_commande',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    { fields: ['commande_id'] },
    { fields: ['produit_id'] },
    // PAS d'index sur `variante_id` ici, et ce n'est pas un oubli :
    // `bootstrap.js` appelle `sync()` AVANT `migrate()`, et `sync` réconcilie
    // les index sans ajouter les colonnes. Sur une base déjà en service, la
    // colonne n'existe pas encore quand `sync` tenterait le CREATE INDEX :
    // PostgreSQL refuse, le serveur ne démarre pas, et toute l'API rend 502.
    // C'est arrivé pour `refresh_token.famille` du 4 au 6 décembre 2026.
    // L'index est donc créé par 20261217_variantes_et_avis_produit.sql.
  ],
});

module.exports = LigneCommande;
