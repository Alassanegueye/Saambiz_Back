const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Une demande de versement : le vendeur réclame l'argent que la plateforme
 * lui doit.
 *
 * ── LE VIREMENT LUI-MÊME N'EST PAS AUTOMATIQUE, ET C'EST VOULU ──
 *
 * Rien ici n'envoie d'argent. La demande arrive dans le back-office, un
 * administrateur fait le virement Wave ou Orange Money depuis le compte de la
 * plateforme, puis vient marquer la ligne « payée » avec la référence de
 * l'opération.
 *
 * Automatiser l'envoi demanderait l'API de décaissement de l'opérateur — un
 * contrat, un compte marchand approvisionné, et un code qui envoie de l'argent
 * sans qu'un humain le relise. Tant que le volume tient dans quelques
 * virements par semaine, la relecture humaine vaut mieux que la rapidité : une
 * erreur de montant se rattrape avant le virement, pas après.
 *
 * ── L'ARGENT EST RÉSERVÉ DÈS LA DEMANDE ──
 *
 * Créer la demande écrit immédiatement le débit dans le grand livre. Sans
 * cela, un vendeur avec 50 000 FCFA pourrait demander trois fois 50 000 avant
 * que le premier virement ne parte. Un refus réécrit un crédit : l'argent
 * revient, et les deux lignes racontent ce qui s'est passé.
 */
const Versement = sequelize.define('Versement', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    field: 'vendeur_id',
    references: { model: 'utilisateur', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  montant: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
  },

  methode: {
    type: DataTypes.ENUM('wave', 'orange_money'),
    allowNull: false,
  },

  /**
   * Le numéro qui recevra l'argent.
   *
   * Saisi à chaque demande plutôt que rangé une fois sur le compte : c'est
   * l'occasion de le relire. Un numéro mémorisé puis changé par quelqu'un
   * d'autre enverrait l'argent ailleurs sans que le vendeur ait rien vu.
   */
  numero: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },

  statut: {
    type: DataTypes.ENUM('demande', 'payee', 'rejetee'),
    allowNull: false,
    defaultValue: 'demande',
  },

  /** La référence du virement, saisie par l'administrateur qui l'a fait. */
  reference: {
    type: DataTypes.STRING(120),
    allowNull: true,
  },

  /** Dit au vendeur POURQUOI c'est refusé. Obligatoire sur un refus. */
  motifRejet: {
    type: DataTypes.TEXT,
    allowNull: true,
    field: 'motif_rejet',
  },

  traiteeLe: {
    type: DataTypes.DATE,
    allowNull: true,
    field: 'traitee_le',
  },

  traiteeParId: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'traitee_par_id',
    references: { model: 'utilisateur', key: 'id' },
    onUpdate: 'CASCADE',
    // L'administrateur peut partir ; la trace de ce qui a été payé, non.
    onDelete: 'SET NULL',
  },
}, {
  tableName: 'versement',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    { fields: ['vendeur_id', 'created_at'] },
    // La file du back-office : les demandes en attente, d'abord.
    { fields: ['statut', 'created_at'] },
  ],
});

module.exports = Versement;
