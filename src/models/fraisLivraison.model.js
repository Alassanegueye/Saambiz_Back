const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Les frais de livraison d'un vendeur — UNE ligne par vendeur, pas plus.
 *
 * ── CE QUE CETTE TABLE REMPLACE ──
 *
 * Toute commande livrée était facturée 1 000 FCFA, écrits en dur dans
 * `commande.service.js`. Le même montant pour le tailleur qui livre dans sa
 * rue et pour la boutique qui expédie à Ziguinchor : le chiffre ne venait de
 * personne, et le vendeur — qui, lui, paie le livreur — n'avait aucun moyen
 * de le corriger.
 *
 * ── POURQUOI L'UNICITÉ EST ICI, ET PAS SEULEMENT DANS LE SERVICE ──
 *
 * Un contrôle « cette ligne existe-t-elle déjà ? » dans le service ne tient
 * pas : deux appels simultanés — double tape sur « Ajouter », requête
 * rejouée après un réseau qui hésite — passent tous les deux le `findOne`
 * avant que le premier n'ait écrit. Le vendeur se retrouve alors avec deux
 * tarifs et la commande en prend un au hasard. La contrainte UNIQUE sur
 * `vendeurId` fait refuser la seconde écriture par PostgreSQL lui-même ; le
 * service n'a plus qu'à traduire ce refus en phrase lisible.
 */
const FraisLivraison = sequelize.define('FraisLivraison', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },

  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    // Un seul tarif par vendeur — voir l'en-tête. L'index unique que
    // Sequelize pose ici sert aussi à la lecture : chaque commande livrée
    // cherche la ligne de son vendeur.
    unique: true,
    references: {
      model: 'utilisateur',
      key: 'id',
    },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  },

  // En FCFA. Zéro est une valeur légitime : le vendeur qui offre la
  // livraison l'annonce ainsi, et sa commande affiche « Livraison offerte »
  // au lieu de laisser croire qu'il n'a rien réglé.
  montant: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    defaultValue: 0,
  },
}, {
  tableName: 'frais_livraison',
  freezeTableName: true,
  timestamps: true,
});

module.exports = FraisLivraison;
