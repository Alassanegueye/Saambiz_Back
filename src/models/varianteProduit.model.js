const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Le stock d'UNE déclinaison d'un produit : « Boubou wax, M, Écru : 4 ».
 *
 * `produit.quantite` reste en place et garde son rôle — c'est lui que lisent
 * le catalogue, les filtres « en stock », la vitrine et les tableaux de bord,
 * une quarantaine d'endroits. Quand un produit a des variantes, il n'est plus
 * saisi par le vendeur mais RECALCULÉ comme la somme des variantes (voir
 * `stockTotal`). Tout le code existant continue donc de dire vrai sans avoir
 * été touché, et un produit sans variante se comporte exactement comme avant.
 *
 * `signature` est la même que celle de `utils/variantes.js` : les valeurs de
 * la combinaison, normalisées et triées (`ecru|m`). Elle est stockée, et pas
 * seulement calculée, pour deux raisons : l'unicité en base l'exige, et c'est
 * elle qui permet de retrouver la variante d'une ligne de commande sans
 * traîner les libellés de la catégorie jusque dans la transaction.
 */
const VarianteProduit = sequelize.define('VarianteProduit', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  produitId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'produit', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  // { "tailles": "M", "couleurs": "Écru" } — la clé de la spécification et la
  // valeur, telle que le client la lira.
  combinaison: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: {},
  },

  signature: {
    type: DataTypes.STRING,
    allowNull: false,
  },

  quantite: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
    validate: { min: 0 },
  },
}, {
  tableName: 'variante_produit',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    { unique: true, fields: ['produit_id', 'signature'] },
    { fields: ['produit_id'] },
  ],
});

module.exports = VarianteProduit;
