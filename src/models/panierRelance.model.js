const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Trace d'une relance de panier abandonné, une ligne par acheteur.
 *
 * ── CE QUE CETTE TABLE EMPÊCHE ──
 *
 * Sans elle, le travail horaire renverrait la même relance à chaque passage :
 * le panier reste « abandonné » tant que le client n'y touche pas, donc il
 * reste éligible, donc il repart — vingt-quatre fois par jour. C'est le plus
 * sûr moyen de faire désactiver les notifications, et avec elles celles qui
 * comptent vraiment : « votre commande est prête ».
 *
 * `signature` est l'empreinte du panier au moment de l'envoi. Un client qui
 * ajoute un article forme un nouveau panier, donc une nouvelle signature,
 * donc une relance à nouveau possible — mais une seule, et seulement après le
 * délai de silence. Le même panier, lui, ne se rappelle jamais deux fois.
 */
const PanierRelance = sequelize.define('PanierRelance', {
  acheteurId: {
    type: DataTypes.UUID,
    primaryKey: true,
    field: 'acheteur_id',
  },

  // SHA-256 des lignes (clé + quantité), triées. Voir `PanierService.signature`.
  signature: {
    type: DataTypes.STRING(64),
    allowNull: false,
  },

  envoyeeLe: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
    field: 'envoyee_le',
  },

  // Combien de fois ce client a été relancé, tous paniers confondus. Sert de
  // garde-fou : au-delà d'un seuil, on cesse — il n'est pas intéressé.
  nombre: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
  },
}, {
  tableName: 'panier_relance',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
});

module.exports = PanierRelance;
