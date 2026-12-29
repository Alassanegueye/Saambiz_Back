const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Le grand livre du portefeuille vendeur : une ligne par mouvement d'argent.
 *
 * ── POURQUOI UN GRAND LIVRE, ET PAS SEULEMENT UN SOLDE ──
 *
 * `utilisateur.soldeDisponible` existait déjà, et rien ne l'alimentait. La
 * tentation est d'y ajouter un `increment()` à chaque vente. C'est le piège.
 *
 * Un solde qu'on incrémente ne sait pas d'où il vient. Le jour où il affiche
 * 47 500 FCFA et que le vendeur en compte 52 000, PERSONNE ne peut trancher :
 * ni lui, ni le support, ni le code. Un double crédit sur une requête rejouée,
 * un décrément perdu dans une transaction interrompue, un virement saisi deux
 * fois — et le chiffre est faux pour toujours, sans trace de l'écart.
 *
 * Ici le solde est une CONSÉQUENCE. Chaque ligne dit ce qui s'est passé, pour
 * quelle commande ou quel versement, et le solde n'est que leur somme —
 * recalculable à tout moment par `PortefeuilleService.recalculer()`.
 * `soldeDisponible` reste, mais comme une copie de lecture rapide, tenue à
 * jour dans la même transaction que l'écriture du mouvement. Un test vérifie
 * que la copie et la somme ne divergent jamais.
 *
 * ── CE QUE LES INDEX UNIQUES EMPÊCHENT ──
 *
 * Une commande ne peut être créditée qu'UNE fois, un versement débité qu'une
 * fois. Le contrôle n'est pas dans le service — deux appels simultanés le
 * passeraient tous les deux avant que le premier n'ait écrit — mais dans
 * PostgreSQL, qui refuse la seconde ligne. Le service n'a plus qu'à traduire
 * ce refus en « déjà crédité », et l'opération devient rejouable sans danger.
 *
 * L'index porte sur `(commande_id, type)`, et c'est ce qui rend le
 * remboursement sûr : la même commande peut porter UNE ligne `vente` et UNE
 * ligne `remboursement`, jamais deux de la même sorte. Un administrateur qui
 * accepte deux fois le même retour ne reprend donc pas l'argent deux fois.
 *
 * Les lignes de versement portent `commandeId` à NULL et inversement :
 * PostgreSQL considère deux NULL comme distincts, donc le même index unique
 * sert les deux cas sans se gêner.
 */
const MouvementPortefeuille = sequelize.define('MouvementPortefeuille', {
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

  type: {
    type: DataTypes.ENUM(
      'vente',                // une commande livrée et encaissée : crédit
      'versement',            // un virement demandé : débit, réservé aussitôt
      'annulation_versement', // un virement refusé : l'argent revient
      'remboursement',        // un retour accepté : la vente est reprise, débit
      'ajustement',           // correction d'un administrateur, dans les deux sens
    ),
    allowNull: false,
  },

  /**
   * Signé : positif pour un crédit, négatif pour un débit.
   *
   * Un montant toujours positif avec un `sens` à côté obligerait chaque
   * lecture à refaire le calcul, et chaque oubli donnerait un solde faux dans
   * le bon sens — le genre d'erreur qui ne se voit pas.
   */
  montant: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
  },

  /** Le solde après ce mouvement, tel qu'il était au moment de l'écrire. */
  soldeApres: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    field: 'solde_apres',
  },

  commandeId: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'commande_id',
    references: { model: 'commande', key: 'id' },
    onUpdate: 'CASCADE',
    // SET NULL et non CASCADE : une commande effacée ne doit pas faire
    // disparaître l'argent qu'elle a rapporté. La ligne reste, son origine
    // seule se perd.
    onDelete: 'SET NULL',
  },

  versementId: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'versement_id',
  },

  /** « Commande SB-2026-0142 livrée », « Virement Wave 77 123 45 67 ». */
  libelle: {
    type: DataTypes.STRING(160),
    allowNull: false,
  },
}, {
  tableName: 'mouvement_portefeuille',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    // L'historique du vendeur, du plus récent au plus ancien.
    { fields: ['vendeur_id', 'created_at'] },
    // Une commande créditée une seule fois (voir l'en-tête).
    { unique: true, fields: ['commande_id', 'type'] },
    // Un versement débité une seule fois, et remboursé une seule fois.
    { unique: true, fields: ['versement_id', 'type'] },
  ],
});

module.exports = MouvementPortefeuille;
