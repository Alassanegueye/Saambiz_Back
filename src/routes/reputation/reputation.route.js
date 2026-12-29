const express = require('express');
const router = express.Router();
const reputationController = require('../../controllers/reputation/reputation.controller');
const auth = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');

/**
 * La réputation des boutiques.
 *
 * ── POURQUOI LA LECTURE EST PUBLIQUE ──
 *
 * Un score de fiabilité et un badge n'ont de sens que s'ils sont visibles
 * AVANT l'achat, donc avant l'inscription. Les cacher derrière un compte
 * reviendrait à les réserver à ceux qui ont déjà fait confiance à la place —
 * c'est-à-dire exactement ceux qui n'en ont plus besoin.
 *
 * Et il n'y a rien de personnel à protéger : ces chiffres parlent d'un
 * commerce, pas d'une personne. Aucune donnée d'acheteur n'y figure.
 *
 * ── CE QU'AUCUNE ROUTE NE FAIT ──
 *
 * Écrire. Il n'existe pas de route pour accorder, retirer ou corriger un
 * badge, pas même pour un administrateur. Un badge qu'un administrateur
 * pourrait poser à la main cesserait d'être une mesure pour devenir une
 * faveur, et plus personne ne pourrait dire ce qu'il signifie. Seule la
 * passe nocturne écrit, à partir de seuils publics.
 */

// ── Public ──
router.get('/top', reputationController.top);
router.get('/boutique/:boutiqueId', reputationController.boutique);

// ── Vendeur : sa propre réputation, et ce qui lui manque ──
router.get('/ma-reputation', auth, checkActiveUser, isVendeur, reputationController.maReputation);

module.exports = router;
