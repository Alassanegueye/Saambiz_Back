const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

const Notification = sequelize.define('Notification', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  titre: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  message: {
    type: DataTypes.TEXT,
    allowNull: false,
  },
  lue: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
  },
  type: {
    // 'panier' arrive par migration (20261210_panier_relance.sql) : `sync` ne
    // sait pas étendre un ENUM déjà créé. Le déclarer ici ET là est la seule
    // duplication voulue du projet — sans la ligne du modèle, Sequelize
    // refuserait la valeur avant même d'interroger PostgreSQL.
    // 'produit' arrive de la même façon (20261228_produits_hors_ligne.sql) et
    // manquait ici : la duplication annoncée au-dessus n'avait pas été faite.
    // Rien n'était cassé — Sequelize ne refuse pas cette valeur et
    // `sync({ force: false })` ne réécrit pas un type existant — mais la
    // liste doit rester le reflet exact de l'ENUM PostgreSQL.
    type: DataTypes.ENUM('nouveau_produit', 'promotion', 'abonnement', 'systeme', 'commande', 'panier', 'produit'),
    allowNull: false,
  },
  // Ce que la notification concerne, pour l'ouvrir d'un geste dans
  // l'application : interlocuteurId / interlocuteurNom (la conversation à
  // ouvrir), commandeId, boutiqueId…
  donnees: {
    type: DataTypes.JSONB,
    allowNull: false,
    defaultValue: {},
  },
  utilisateurId: {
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
  tableName: 'notification',
  freezeTableName: true,
  indexes: [
    // Jointure fréquente : sans index, PostgreSQL parcourt la table entière.
    { fields: ['utilisateurId'] },
  ],
  timestamps: true
});

module.exports = Notification;
