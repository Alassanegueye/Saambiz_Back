const express = require('express');

const router = express.Router();
const FraisLivraisonController = require('../../controllers/livraison/fraisLivraison.controller');
const auth = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');
const validate = require('../../middlewares/validate.middleware');
const {
  creerFraisLivraisonSchema,
  modifierFraisLivraisonSchema,
} = require('../../validations/fraisLivraison.validation');

// Le tarif appartient au vendeur connecté, et à lui seul : les trois routes
// portent la même garde que les autres routes vendeur.
router.use(auth);
router.use(checkActiveUser);
router.use(isVendeur);

/**
 * @swagger
 * tags:
 *   name: Frais de livraison
 *   description: Le montant que chaque vendeur facture pour livrer ses commandes
 */

/**
 * @swagger
 * /frais-livraison:
 *   get:
 *     summary: Lire les frais de livraison du vendeur connecté
 *     tags: [Frais de livraison]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: >
 *           Le tarif du vendeur, ou `fraisLivraison: null` s'il n'en a pas
 *           encore fixé — la livraison est alors à convenir avec le client,
 *           et les commandes ne portent aucun frais.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message:
 *                   type: string
 *                   description: Présent seulement quand aucun tarif n'est enregistré
 *                 fraisLivraison:
 *                   nullable: true
 *                   type: object
 *                   properties:
 *                     id: { type: string, format: uuid }
 *                     vendeurId: { type: string, format: uuid }
 *                     montant: { type: integer, example: 1500 }
 */
router.get('/', FraisLivraisonController.mesFrais);

/**
 * @swagger
 * /frais-livraison:
 *   post:
 *     summary: Fixer ses frais de livraison (une seule fois)
 *     description: >
 *       Un vendeur n'a qu'un tarif. Une seconde création est refusée (409) :
 *       le tarif existant se modifie avec `PUT /frais-livraison`.
 *     tags: [Frais de livraison]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [montant]
 *             properties:
 *               montant:
 *                 type: integer
 *                 minimum: 0
 *                 maximum: 100000
 *                 example: 1500
 *                 description: En FCFA. `0` annonce une livraison offerte.
 *     responses:
 *       201: { description: Tarif enregistré }
 *       400: { description: Montant absent, négatif ou hors plafond }
 *       409: { description: Le vendeur a déjà un tarif }
 */
router.post('/', validate(creerFraisLivraisonSchema), FraisLivraisonController.creer);

/**
 * @swagger
 * /frais-livraison:
 *   put:
 *     summary: Modifier ses frais de livraison
 *     tags: [Frais de livraison]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [montant]
 *             properties:
 *               montant:
 *                 type: integer
 *                 minimum: 0
 *                 maximum: 100000
 *                 example: 2000
 *     responses:
 *       200: { description: Tarif modifié }
 *       400: { description: Montant absent, négatif ou hors plafond }
 *       404: { description: Le vendeur n'a pas encore de tarif }
 */
router.put('/', validate(modifierFraisLivraisonSchema), FraisLivraisonController.modifier);

module.exports = router;
