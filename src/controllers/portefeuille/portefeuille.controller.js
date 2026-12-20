// controllers/portefeuille/portefeuille.controller.js
//
// Le portefeuille du vendeur : ce que la plateforme lui doit, l'historique de
// ses encaissements, et ses demandes de virement.

const PortefeuilleService = require('../../services/portefeuille/portefeuille.service');
const VersementService = require('../../services/portefeuille/versement.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { ok, created } = require('../../utils/response');

/** GET /portefeuille — le résumé affiché en tête de l'écran. */
exports.resume = asyncHandler(async (req, res) => {
  const resume = await PortefeuilleService.resume(req.user.id);
  return ok(res, resume, 'Portefeuille chargé.');
});

/** GET /portefeuille/mouvements — l'historique, page par page. */
exports.mouvements = asyncHandler(async (req, res) => {
  const data = await PortefeuilleService.mouvements(req.user.id, {
    page: req.query.page,
    limite: req.query.limite,
  });
  return ok(res, data, 'Mouvements chargés.');
});

/** GET /portefeuille/versements — les demandes du vendeur. */
exports.versements = asyncHandler(async (req, res) => {
  const data = await VersementService.lister(req.user.id, {
    page: req.query.page,
    limite: req.query.limite,
  });
  return ok(res, data, 'Demandes de versement chargées.');
});

/** POST /portefeuille/versements — demander un virement. */
exports.demanderVersement = asyncHandler(async (req, res) => {
  const versement = await VersementService.demander(req.user.id, {
    montant: req.body?.montant,
    methode: req.body?.methode,
    numero: req.body?.numero,
  });
  return created(res, versement, 'Demande enregistrée. Vous serez prévenu dès le virement effectué.');
});
