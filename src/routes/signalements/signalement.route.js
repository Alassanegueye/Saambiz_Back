const express = require('express');
const router = express.Router();
const SignalementController = require('../../controllers/signalements/signalement.controller');
const authMiddleware = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isAcheteur = require('../../middlewares/isAcheteur.middleware');
const signalementValidation = require('../../validations/signalement.validation');

router.post(
  '/',
  authMiddleware,
  // Un compte fermé ne dépose plus de signalement.
  checkActiveUser,
  isAcheteur,
  signalementValidation,
  SignalementController.signalerContenu
);

router.get(
  '/mes-signalements',
  authMiddleware,
  checkActiveUser,
  SignalementController.mesSignalements
);

module.exports = router;
