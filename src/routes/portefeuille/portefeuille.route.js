const express = require('express');

const router = express.Router();
const PortefeuilleController = require('../../controllers/portefeuille/portefeuille.controller');
const auth = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');

// Le portefeuille appartient au vendeur connecté, et à lui seul. Aucune route
// ne prend d'identifiant de vendeur : il vient du jeton, jamais de l'URL.
//
// Pas de `finAbonnement` ici, volontairement : un vendeur dont l'abonnement a
// expiré ne peut plus vendre, mais l'argent de ses ventes passées reste le
// sien. Le lui cacher derrière le renouvellement serait une retenue déguisée.
router.use(auth);
router.use(checkActiveUser);
router.use(isVendeur);

/**
 * @swagger
 * tags:
 *   name: Portefeuille
 *   description: Le solde du vendeur et ses demandes de versement
 */

/**
 * @swagger
 * /portefeuille:
 *   get:
 *     summary: Résumé du portefeuille du vendeur connecté
 *     tags: [Portefeuille]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: >
 *           `disponible` (versable maintenant), `enAttente` (encaissé mais pas
 *           encore livré), `totalVerse`, `montantMinimum`, `versementPossible`
 *           et `versementEnCours`.
 */
router.get('/', PortefeuilleController.resume);

/**
 * @swagger
 * /portefeuille/mouvements:
 *   get:
 *     summary: Historique des mouvements (ventes, virements, ajustements)
 *     tags: [Portefeuille]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limite
 *         schema: { type: integer, default: 20, maximum: 50 }
 *     responses:
 *       200:
 *         description: Les mouvements, du plus récent au plus ancien.
 */
router.get('/mouvements', PortefeuilleController.mouvements);

/**
 * @swagger
 * /portefeuille/versements:
 *   get:
 *     summary: Les demandes de versement du vendeur
 *     tags: [Portefeuille]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Les demandes, la plus récente d'abord.
 *   post:
 *     summary: Demander un versement
 *     tags: [Portefeuille]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [montant, methode, numero]
 *             properties:
 *               montant: { type: number, example: 25000 }
 *               methode: { type: string, enum: [wave, orange_money] }
 *               numero:  { type: string, example: "771234567" }
 *     responses:
 *       201:
 *         description: Demande enregistrée ; le montant est réservé aussitôt.
 *       400:
 *         description: Montant sous le minimum, solde insuffisant ou numéro invalide.
 *       409:
 *         description: Une demande est déjà en cours.
 */
router.get('/versements', PortefeuilleController.versements);
router.post('/versements', PortefeuilleController.demanderVersement);

module.exports = router;
