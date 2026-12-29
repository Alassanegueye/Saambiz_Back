const PromotionService = require('../../services/promotions/promotion.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { BadRequestError, NotFoundError } = require('../../errors/AppError');
const { uploadImage } = require('../../services/stockage/upload.service');

exports.creerPromotion = asyncHandler(async (req, res) => {
  const result = await PromotionService.creerPromotion(req.user.id, req.body);
  if (!result.success) throw new BadRequestError(result.message);
  return res.status(201).json(result);
});

exports.modifierPromotion = asyncHandler(async (req, res) => {
  const result = await PromotionService.modifierPromotion(req.params.id, req.user.id, req.body);
  if (!result.success) {
    // Une promotion qui n'existe pas (ou qui appartient à un autre vendeur)
    // n'est pas la même erreur qu'un contenu refusé.
    if (result.message.includes('introuvable')) throw new NotFoundError(result.message);
    throw new BadRequestError(result.message);
  }
  return res.status(200).json(result);
});

exports.creerCampagne = asyncHandler(async (req, res) => {
  const data = { ...req.body };
  // Image jointe au message : elle passe par Cloudinary, comme tous les fichiers.
  if (req.file) data.image = await uploadImage(req.file.buffer, 'promotions');
  else delete data.image;
  const result = await PromotionService.creerCampagne(req.user.id, data);
  return res.status(201).json(result);
});

exports.supprimerPromotion = asyncHandler(async (req, res) => {
  const result = await PromotionService.supprimerPromotion(req.params.id, req.user.id);
  if (!result.success) throw new NotFoundError(result.message);
  return res.status(200).json(result);
});

exports.mesPromotions = asyncHandler(async (req, res) => {
  const resultat = await PromotionService.mesPromotions(req.user.id, {
    page: req.query.page,
    limit: req.query.limit,
    // `?fin=bientot` : la destination du rappel quotidien. Toute autre valeur
    // est ignorée par le service et rend la liste entière — une version plus
    // ancienne de l'application, qui n'envoie rien, voit donc tout, comme
    // avant.
    fin: req.query.fin,
  });
  return res.status(200).json(resultat);
});

exports.getPromotionsActives = asyncHandler(async (req, res) => {
  const promotions = await PromotionService.getPromotionsActives();
  return res.status(200).json({ promotions });
});
