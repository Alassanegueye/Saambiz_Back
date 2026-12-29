const express = require('express');
const router = express.Router();
const storyController = require('../../controllers/stories/story.controller');
const auth = require('../../middlewares/auth.middleware');
const authOptionnel = require('../../middlewares/authOptionnel.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');
const upload = require('../../middlewares/upload.middleware');

/**
 * Les stories de boutique.
 *
 * ── CE QUI EST OUVERT AUX INVITÉS ──
 *
 * Le bandeau et la lecture, par `authOptionnel`. Un visiteur sans compte voit
 * l'accueil des boutiques : lui cacher les stories le priverait de ce qui
 * donne envie de s'inscrire. Sans compte, aucune story n'est marquée vue —
 * il n'y a personne à qui l'attribuer — donc tous les anneaux restent verts,
 * ce qui est exact : il n'a rien vu.
 *
 * ── PAS DE `finAbonnement` SUR LA PUBLICATION ──
 *
 * Contrairement aux promotions, publier une story n'est pas réservé aux
 * vendeurs à jour d'abonnement. Une story est ce qui ramène un vendeur dans
 * l'application : la lui fermer quand son abonnement expire le fait partir au
 * lieu de le faire revenir. Les garde-fous qui comptent — boutique active,
 * pas en pause — sont dans le service.
 */

// ── Acheteur (et invité) ──
router.get('/bandeau', authOptionnel, storyController.bandeau);
router.get('/boutique/:boutiqueId', authOptionnel, storyController.parBoutique);
router.post('/:id/vue', authOptionnel, storyController.marquerVue);

// ── Vendeur ──
router.get('/mes-stories', auth, checkActiveUser, isVendeur, storyController.mesStories);

router.post(
  '/image',
  auth, checkActiveUser, isVendeur,
  upload.single('image'), upload.verifyMagicBytes,
  storyController.publierImage,
);

router.post(
  '/video',
  auth, checkActiveUser, isVendeur,
  upload.video.single('video'), upload.verifierOctetsVideo,
  storyController.publierVideo,
);

router.patch('/:id', auth, checkActiveUser, isVendeur, storyController.modifier);

router.put(
  '/:id/image',
  auth, checkActiveUser, isVendeur,
  upload.single('image'), upload.verifyMagicBytes,
  storyController.remplacerImage,
);

router.put(
  '/:id/video',
  auth, checkActiveUser, isVendeur,
  upload.video.single('video'), upload.verifierOctetsVideo,
  storyController.remplacerVideo,
);

router.delete('/:id', auth, checkActiveUser, isVendeur, storyController.supprimer);

module.exports = router;
