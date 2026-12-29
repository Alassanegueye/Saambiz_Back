const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

const Promotion = sequelize.define('Promotion', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  titre: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  prixPromo: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  dateDebut: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  dateFin: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  active: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
  },
  /**
   * Quand le vendeur a été prévenu que cette promotion allait se terminer.
   *
   * `null` = jamais signalée. Le travail quotidien
   * (`jobs/finPromotion.job.js`) ne retient que les promotions à `null` :
   * sans cette trace, il renverrait le même message chaque matin, puisqu'une
   * promotion qui expire demain expire toujours demain au passage suivant.
   *
   * Remise à `null` dès que `dateFin` bouge, dans `modifierPromotion` : la
   * promotion redevient signalable pour sa nouvelle échéance.
   *
   * La colonne s'appelle bien `"rappelFinLe"` en base : cette table n'est pas
   * `underscored`, contrairement au reste du projet.
   */
  rappelFinLe: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  produitId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'produit',
      key: 'id'
    },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE'
  },
  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'utilisateur',
      key: 'id'
    },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE'
  }
}, {
  tableName: 'promotion',
  freezeTableName: true,
  indexes: [
    // Jointure fréquente : sans index, PostgreSQL parcourt la table entière.
    { fields: ['produitId'] },
    // Jointure fréquente : sans index, PostgreSQL parcourt la table entière.
    { fields: ['vendeurId'] },
  ],
  timestamps: true
});

module.exports = Promotion;
