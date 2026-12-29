const express = require('express');
const router = express.Router();
const controller = require('../../controllers/produits/importCatalogue.controller');
const auth = require('../../middlewares/auth.middleware');
const authOptionnel = require('../../middlewares/authOptionnel.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');
const upload = require('../../middlewares/upload.middleware');

/**
 * L'import du catalogue, et la recherche par code-barres.
 *
 * ── POURQUOI LE SCAN EST PUBLIC ET L'IMPORT NE L'EST PAS ──
 *
 * Scanner un code-barres, c'est chercher dans le catalogue : la même chose
 * que taper un nom, et les deux sont ouverts aux visiteurs sans compte.
 * Importer, c'est écrire dans la boutique de quelqu'un.
 *
 * ── PAS DE `finAbonnement` SUR L'IMPORT ──
 *
 * `ajout-produit` l'exige, et pourtant pas ici. Ce n'est pas un oubli :
 * l'import est ce qui permet à un vendeur de REMPLIR sa boutique, donc ce
 * qu'il fait avant d'avoir une raison de payer. Lui fermer la porte tant que
 * son abonnement n'est pas pris, c'est lui demander de saisir deux cents
 * articles à la main pour voir si ça vaut le coup.
 *
 * Le garde-fou qui compte est ailleurs : les articles importés n'apparaissent
 * en boutique que si la boutique, elle, est visible.
 */

// ── Vendeur ──
router.get(
  '/modele',
  auth, checkActiveUser, isVendeur,
  controller.modele,
);
router.post(
  '/apercu',
  auth, checkActiveUser, isVendeur,
  upload.tableur.single('fichier'),
  controller.apercu,
);
router.post(
  '/',
  auth, checkActiveUser, isVendeur,
  upload.tableur.single('fichier'),
  controller.importer,
);

// ── Public : le scan ──
router.get('/code-barres/:code', authOptionnel, controller.parCodeBarres);

module.exports = router;
