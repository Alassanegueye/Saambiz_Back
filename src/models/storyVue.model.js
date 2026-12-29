const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Qui a vu quelle story.
 *
 * Sert à deux choses, et c'est la même ligne qui rend les deux services :
 *
 *  1. L'ANNEAU du bandeau. Vert tant qu'il reste une story non vue de cette
 *     boutique, gris ensuite — c'est tout ce qui fait qu'un acheteur ouvre
 *     une story plutôt que de passer devant.
 *  2. LE COMPTEUR que lit le vendeur. L'index unique est ce qui empêche la
 *     même personne de compter dix fois parce qu'elle a rouvert la story.
 *
 * ── CE QUI N'EST PAS ÉCRIT ICI ──
 *
 * Aucune date de lecture, aucun appareil. Un vendeur n'a pas à savoir à
 * quelle heure un client a regardé sa story, et une colonne qu'on n'affiche
 * pas est une donnée personnelle gardée pour rien.
 *
 * Les lignes partent avec la story (`ON DELETE CASCADE`) : le ménage de
 * `stories.job.js` n'a donc rien de particulier à faire ici.
 */
const StoryVue = sequelize.define('StoryVue', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  storyId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'story', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  utilisateurId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'utilisateur', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },
}, {
  tableName: 'story_vue',
  freezeTableName: true,
  // `createdAt` sert au diagnostic ; `updatedAt` n'aurait aucun sens, une vue
  // ne se modifie pas.
  timestamps: true,
  updatedAt: false,
  indexes: [
    { unique: true, fields: ['storyId', 'utilisateurId'] },
    // Le bandeau demande « quelles stories cette personne a-t-elle déjà
    // vues ? » : la lecture part de l'utilisateur, pas de la story.
    { fields: ['utilisateurId'] },
  ],
});

module.exports = StoryVue;
