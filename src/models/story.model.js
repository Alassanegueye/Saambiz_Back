const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Une story de boutique : une image ou une vidéo, visible 24 heures.
 *
 * ── L'EXPIRATION EST UNE PROPRIÉTÉ DE LA DONNÉE, PAS UN TRAVAIL PLANIFIÉ ──
 *
 * `expireLe` est écrite à la création, et TOUTES les lectures filtrent
 * dessus. C'est le point le plus important de ce modèle, et il va contre
 * l'intuition : on serait tenté de laisser un cron supprimer les stories
 * périmées et de faire confiance au cron dans les lectures.
 *
 * Ce serait mettre la promesse faite à l'utilisateur — « ça disparaît au bout
 * de 24 heures » — à la merci d'un travail planifié. Un cron en panne un
 * week-end, et des stories périmées resteraient affichées : exactement ce que
 * la fonctionnalité promet de ne jamais faire.
 *
 * Avec le filtre à la lecture, une story disparaît À LA SECONDE près, même si
 * plus aucun travail ne tourne. Le job de ménage (`stories.job.js`) ne fait
 * alors que ramasser les octets : s'il tombe, personne ne le voit côté
 * acheteur, on accumule seulement des lignes et des fichiers à nettoyer.
 *
 * ── POURQUOI PAS DE `underscored` ──
 *
 * Ce projet est mixte : `boutique`, `commande`, `abonnement` sont
 * `underscored: true` (colonnes en snake_case), tandis que `favori`, `avis`
 * et `promotion` ne le sont pas (colonnes en camelCase, entre guillemets en
 * SQL). On suit ici `favori`, le modèle le plus proche — et la migration
 * écrit donc "boutiqueId", "expireLe", "mediaUrl" entre guillemets.
 *
 * Se tromper de convention ne lève AUCUNE erreur au démarrage : Sequelize
 * chercherait une colonne qui n'existe pas et les lectures rendraient
 * `undefined` sans un mot. C'est le piège qui a coûté la vidéo des produits.
 */
const Story = sequelize.define('Story', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  // La boutique est ce que voit l'acheteur dans le bandeau (logo + nom).
  boutiqueId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'boutique', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  // Le vendeur est ce qui autorise la modification et la suppression. Il est
  // stocké en plus de la boutique : retrouver le propriétaire par une
  // jointure à chaque contrôle de droits coûterait une requête par geste.
  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'utilisateur', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  type: {
    type: DataTypes.ENUM('image', 'video'),
    allowNull: false,
  },

  mediaUrl: {
    type: DataTypes.STRING(500),
    allowNull: false,
  },

  // Le texte posé sur le média, comme sur WhatsApp. Court par construction :
  // une story se lit en cinq secondes.
  texte: {
    type: DataTypes.STRING(120),
    allowNull: true,
  },

  // Où le texte est posé, en pourcentage de la hauteur (0 = en haut,
  // 100 = en bas). Un pourcentage et non des pixels : l'écran qui compose
  // n'a pas la taille de celui qui lit.
  textePosition: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 80,
    validate: { min: 0, max: 100 },
  },

  // Le produit mis en avant. C'est ce qui transforme une story en vente :
  // sans lui, elle ne mène nulle part. Facultatif — une story peut aussi
  // annoncer un arrivage ou une fermeture exceptionnelle.
  //
  // `SET NULL` et non `CASCADE` : un produit supprimé ne doit pas emporter
  // la story, qui garde son image et son texte.
  produitId: {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'produit', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
  },

  expireLe: {
    type: DataTypes.DATE,
    allowNull: false,
  },

  // Copie de lecture du nombre de vues : le bandeau et l'écran du vendeur
  // l'affichent à chaque ouverture, compter les lignes de `story_vue` à
  // chaque fois coûterait un COUNT par story.
  //
  // La vérité reste `story_vue`, dont l'index unique empêche de compter deux
  // fois la même personne.
  vues: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
}, {
  tableName: 'story',
  freezeTableName: true,
  timestamps: true,
  indexes: [
    // Les index SIMPLES seulement. L'index partiel « stories encore vivantes »
    // (`WHERE "expireLe" > now()`) ne s'exprime pas en Sequelize et vit dans
    // la migration.
    { fields: ['boutiqueId'] },
    { fields: ['vendeurId'] },
    { fields: ['expireLe'] },
  ],
});

module.exports = Story;
