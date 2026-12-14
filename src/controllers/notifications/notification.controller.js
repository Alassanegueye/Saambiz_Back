const NotificationService = require('../../services/notifications/notification.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { NotFoundError } = require('../../errors/AppError');

exports.mesNotifications = asyncHandler(async (req, res) => {
  // `du`, `au`, `type`, `nonLues` et `q` sont facultatifs : une application
  // qui ne les envoie pas recoit la liste entiere, comme avant.
  const resultat = await NotificationService.mesNotifications(req.user.id, {
    page: req.query.page,
    limit: req.query.limit,
    du: req.query.du,
    au: req.query.au,
    type: req.query.type,
    nonLues: req.query.nonLues,
    q: req.query.q,
  });
  return res.status(200).json(resultat);
});

exports.marquerLue = asyncHandler(async (req, res) => {
  // Le service refuse aussi une notification appartenant à quelqu'un d'autre :
  // un 404 plutôt qu'un 403, pour ne pas confirmer qu'elle existe.
  const result = await NotificationService.marquerLue(req.params.id, req.user.id);
  if (!result.success) throw new NotFoundError(result.message);
  return res.status(200).json(result);
});

exports.marquerToutesLues = asyncHandler(async (req, res) => {
  const result = await NotificationService.marquerToutesLues(req.user.id);
  return res.status(200).json(result);
});

exports.getNbNonLues = asyncHandler(async (req, res) => {
  const result = await NotificationService.getNbNonLues(req.user.id);
  return res.status(200).json(result);
});
