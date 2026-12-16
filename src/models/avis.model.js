const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Avis (note + commentaire) laissé par un acheteur sur une BOUTIQUE ou sur un
 * PRODUIT précis de cette boutique.
 *
 * ── POURQUOI UNE SEULE TABLE POUR LES DEUX ──
 *
 * Tout ce qui fait l'avis est commun : la note sur cinq, le commentaire,
 * l'auteur, et surtout le badge « achat vérifié », qui est le plus coûteux à
 * écrire et le plus facile à mal écrire. Deux tables auraient voulu dire deux
 * fois ce badge, deux fois la notification au vendeur, deux fois les
 * moyennes — et un jour, deux comportements différents.
 *
 * `produitId` nul : l'avis porte sur la boutique, comme avant. Renseigné :
 * il porte sur ce produit-là. `boutiqueId` reste obligatoire dans les deux
 * cas, parce qu'un avis produit est aussi un avis sur le commerçant : c'est
 * lui qui permet au vendeur de tout relire au même endroit.
 *
 * ── L'UNICITÉ ──
 *
 * Un acheteur a droit à un avis par boutique ET à un avis par produit ; un
 * nouvel envoi met à jour l'avis existant. Un seul index ne peut pas dire
 * cela : en SQL, deux lignes dont `produitId` est NULL ne sont jamais vues
 * comme un doublon, donc `unique(acheteurId, boutiqueId, produitId)`
 * laisserait un client noter la même boutique autant de fois qu'il veut.
 * D'où deux index partiels, chacun gardant un seul des deux cas.
 */
const Avis = sequelize.define('Avis', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  acheteurId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'utilisateur', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },
  boutiqueId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: { model: 'boutique', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },
  /**
   * Le produit noté, ou nul pour un avis sur la boutique entière.
   *
   * `CASCADE` : un produit retiré du catalogue emporte ses avis. Ils ne
   * parlaient que de lui, et les garder gonflerait la note de la boutique
   * avec des jugements sur un article que plus personne ne peut voir.
   */
  produitId: {
    type: DataTypes.UUID,
    allowNull: true,
    references: { model: 'produit', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },
  note: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 1, max: 5 },
  },
  commentaire: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
}, {
  tableName: 'avis',
  freezeTableName: true,
  timestamps: true,
  indexes: [
    { fields: ['boutiqueId'] },
    // LES INDEX QUI TOUCHENT `produitId` SONT DANS LA MIGRATION, PAS ICI —
    // `avis_unique_boutique`, `avis_unique_produit` et `avis_produit_id`,
    // posés par 20261217_variantes_et_avis_produit.sql.
    //
    // `bootstrap.js` appelle `sync()` AVANT `migrate()`, et `sync` réconcilie
    // les index sans ajouter les colonnes. Sur une base déjà en service,
    // `produitId` n'existe pas encore au moment où `sync` tenterait le
    // CREATE INDEX : PostgreSQL refuse, le serveur ne démarre pas, et toute
    // l'API rend 502. C'est arrivé pour `refresh_token.famille` du 4 au
    // 6 décembre 2026, et trois déploiements de suite en sont morts.
    //
    // L'ancien `unique(acheteurId, boutiqueId)` n'est plus déclaré non plus :
    // il interdirait à un client ayant noté la boutique de noter ensuite un
    // de ses produits. La migration le remplace par sa version partielle.
  ],
});

module.exports = Avis;
