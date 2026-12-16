const express = require('express');
const router = express.Router();
const avisController = require('../../controllers/avis/avis.controller');
const auth = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isAcheteur = require('../../middlewares/isAcheteur.middleware');

// ── Public : consulter les avis et la note d'une boutique ou d'un produit ──
router.get('/boutique/:boutiqueId', avisController.avisBoutique);
router.get('/produit/:produitId', avisController.avisProduit);

// ── Acheteur authentifié ──
// `POST /avis` sert les deux : avec `produitId`, l'avis porte sur l'article ;
// sans lui, sur la boutique.
router.post('/', auth, checkActiveUser, isAcheteur, avisController.laisserAvis);
router.get('/boutique/:boutiqueId/mon-avis', auth, checkActiveUser, isAcheteur, avisController.monAvis);
router.delete('/boutique/:boutiqueId', auth, checkActiveUser, isAcheteur, avisController.supprimerAvis);
router.get('/produit/:produitId/mon-avis', auth, checkActiveUser, isAcheteur, avisController.monAvisProduit);
router.delete('/produit/:produitId', auth, checkActiveUser, isAcheteur, avisController.supprimerAvisProduit);

module.exports = router;
