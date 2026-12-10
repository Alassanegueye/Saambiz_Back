// routes/panier/panier.route.js
const express = require('express');

const router = express.Router();
const PanierController = require('../../controllers/panier/panier.controller');
const auth = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isAcheteur = require('../../middlewares/isAcheteur.middleware');

// Le panier appartient à un acheteur connecté. Un visiteur sans compte garde
// le sien sur son téléphone, et le rapproche à l'inscription (POST /fusion).
router.use(auth);
router.use(checkActiveUser);
router.use(isAcheteur);

/**
 * @swagger
 * tags:
 *   name: Panier
 *   description: Panier conservé sur le compte, retrouvé d'un appareil à l'autre
 */

// Le panier du compte, prix et disponibilités relus à chaque lecture.
router.get('/', PanierController.lire);

// Le téléphone impose son panier (remplacement, pas fusion : voir le service).
router.put('/', PanierController.remplacer);

// À la connexion uniquement : rapproche le panier de l'appareil et celui du
// compte, en gardant la plus grande quantité de chaque ligne.
router.post('/fusion', PanierController.fusionner);

router.delete('/', PanierController.vider);

module.exports = router;
