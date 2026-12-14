const FraisLivraisonService = require('../../services/livraison/fraisLivraison.service');
const asyncHandler = require('../../middlewares/asyncHandler');

// Frais de livraison du vendeur connecté. `req.user.id` et lui seul : aucune
// route ne prend l'identifiant d'un vendeur dans l'URL ou le corps, sans quoi
// un vendeur pourrait lire — ou refaire — le tarif d'un concurrent.

exports.mesFrais = asyncHandler(async (req, res) => {
  const resultat = await FraisLivraisonService.mesFrais(req.user.id);
  return res.status(200).json(resultat);
});

exports.creer = asyncHandler(async (req, res) => {
  const resultat = await FraisLivraisonService.creer(req.user.id, req.body);
  return res.status(201).json(resultat);
});

exports.modifier = asyncHandler(async (req, res) => {
  const resultat = await FraisLivraisonService.modifier(req.user.id, req.body);
  return res.status(200).json(resultat);
});
