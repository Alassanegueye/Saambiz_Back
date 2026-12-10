// controllers/panier/panier.controller.js
//
// Le panier conservé sur le compte. Le téléphone reste maître de l'affichage
// et du hors-ligne ; le serveur en garde une copie, pour que le client
// retrouve son panier après un changement d'appareil ou une réinstallation.

const PanierService = require('../../services/panier/panier.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { ok } = require('../../utils/response');

/** GET /panier — le panier du compte, prix et disponibilités à jour. */
exports.lire = asyncHandler(async (req, res) => {
  const panier = await PanierService.lire(req.user.id);
  return ok(res, panier, 'Panier chargé.');
});

/**
 * PUT /panier — le téléphone impose son panier.
 *
 * Remplacement, et non fusion : l'écran du panier vit sur le téléphone, le
 * client y supprime des lignes, et une fusion les ferait revenir.
 */
exports.remplacer = asyncHandler(async (req, res) => {
  const panier = await PanierService.remplacer(req.user.id, req.body?.items);
  return ok(res, panier, 'Panier enregistré.');
});

/**
 * POST /panier/fusion — à la connexion seulement.
 *
 * Rapproche le panier posé sur l'appareil de celui qui dormait sur le compte,
 * en gardant la plus grande quantité de chaque ligne (voir le service : la
 * somme grossirait le panier à chaque reconnexion).
 */
exports.fusionner = asyncHandler(async (req, res) => {
  const panier = await PanierService.fusionner(req.user.id, req.body?.items);
  return ok(res, panier, 'Panier rapproché.');
});

/** DELETE /panier — vider. */
exports.vider = asyncHandler(async (req, res) => {
  const panier = await PanierService.vider(req.user.id);
  return ok(res, panier, 'Panier vidé.');
});
