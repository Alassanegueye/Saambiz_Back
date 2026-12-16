const AvisService = require('../../services/avis/avis.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { BadRequestError, NotFoundError } = require('../../errors/AppError');

exports.laisserAvis = asyncHandler(async (req, res) => {
  const { boutiqueId, produitId, note, commentaire } = req.body;
  // L'un ou l'autre suffit : un avis produit se passe de `boutiqueId`, le
  // service retrouve la boutique par le vendeur de l'article.
  if (!boutiqueId && !produitId) {
    throw new BadRequestError('boutiqueId ou produitId est requis.');
  }

  const result = await AvisService.laisserAvis(
    req.user.id, boutiqueId, note, commentaire, produitId || null,
  );
  if (!result.success) throw new BadRequestError(result.message);
  return res.status(201).json(result);
});

exports.avisProduit = asyncHandler(async (req, res) => {
  const result = await AvisService.avisProduit(req.params.produitId);
  return res.status(200).json(result);
});

exports.monAvisProduit = asyncHandler(async (req, res) => {
  const avis = await AvisService.monAvisProduit(req.user.id, req.params.produitId);
  return res.status(200).json({ avis });
});

exports.supprimerAvisProduit = asyncHandler(async (req, res) => {
  const result = await AvisService.supprimerAvisProduit(req.user.id, req.params.produitId);
  if (!result.success) throw new NotFoundError(result.message);
  return res.status(200).json(result);
});

exports.avisBoutique = asyncHandler(async (req, res) => {
  const result = await AvisService.avisBoutique(req.params.boutiqueId);
  return res.status(200).json(result);
});

exports.monAvis = asyncHandler(async (req, res) => {
  const avis = await AvisService.monAvis(req.user.id, req.params.boutiqueId);
  return res.status(200).json({ avis });
});

exports.supprimerAvis = asyncHandler(async (req, res) => {
  const result = await AvisService.supprimerAvis(req.user.id, req.params.boutiqueId);
  if (!result.success) throw new NotFoundError(result.message);
  return res.status(200).json(result);
});
