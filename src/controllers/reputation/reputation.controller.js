// controllers/reputation/reputation.controller.js
const ReputationService = require('../../services/reputation/reputation.service');
const asyncHandler = require('../../middlewares/asyncHandler');

/**
 * La réputation d'une boutique : score de fiabilité et badge « Top Vendeur ».
 *
 * Tout est en lecture seule. Rien ici ne permet d'accorder un badge : il se
 * mérite par les chiffres, et seule la passe nocturne les écrit.
 */

/**
 * Ce qu'un acheteur voit d'une boutique.
 *
 * `reputation: null` est une réponse normale, pas une erreur : la boutique
 * n'a pas encore assez d'historique. L'application n'affiche alors aucune
 * section, plutôt que des zéros qui se liraient « mauvais vendeur ».
 */
exports.boutique = asyncHandler(async (req, res) => {
  const reputation = await ReputationService.pourBoutique(req.params.boutiqueId);
  return res.json({ success: true, reputation });
});

/** La section « Top Vendeurs » de l'accueil. */
exports.top = asyncHandler(async (req, res) => {
  const vendeurs = await ReputationService.topVendeurs({ limit: req.query.limit });
  return res.json({ success: true, vendeurs });
});

/**
 * Ce que le vendeur voit de sa propre réputation.
 *
 * Avec ce qui lui manque pour le badge, et non seulement le verdict : un
 * refus sans explication se vit comme une sanction arbitraire.
 */
exports.maReputation = asyncHandler(async (req, res) => {
  const reputation = await ReputationService.pourVendeur(req.user.id);
  return res.json({ success: true, reputation });
});
