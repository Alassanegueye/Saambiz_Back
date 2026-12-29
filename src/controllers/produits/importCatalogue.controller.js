// controllers/produits/importCatalogue.controller.js
const ImportCatalogueService = require('../../services/produits/importCatalogue.service');
const CatalogueService = require('../../services/catalogue/catalogue.service');
const asyncHandler = require('../../middlewares/asyncHandler');
const { BadRequestError } = require('../../errors/AppError');

/**
 * L'import du catalogue par fichier CSV, et le scan de code-barres.
 *
 * Trois points d'entrée, dans l'ordre où le vendeur les rencontre : il
 * télécharge le modèle, il envoie son fichier pour voir ce qu'il contient,
 * puis il confirme.
 */

/** Le fichier modèle, avec ses colonnes et deux lignes d'exemple. */
exports.modele = asyncHandler(async (req, res) => {
  const csv = ImportCatalogueService.modeleCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  // `attachment` : sans cet en-tête, le navigateur affiche le CSV comme du
  // texte dans l'onglet au lieu de l'enregistrer, et le vendeur n'a pas de
  // fichier à ouvrir dans Excel.
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="modele-catalogue-saambiz.csv"',
  );
  return res.send(csv);
});

/** Lit le texte du fichier reçu, ou refuse clairement. */
function texteDuFichier(req) {
  if (!req.file?.buffer) {
    throw new BadRequestError('Aucun fichier reçu. Choisissez un fichier CSV.');
  }
  // `utf8` : les exports d'Excel en français sont en UTF-8 depuis des années,
  // et l'analyseur retire le BOM. Un vieux fichier en Windows-1252 ressort
  // avec des accents abîmés dans les NOMS, ce que le vendeur voit tout de
  // suite dans l'aperçu — d'où l'intérêt de l'aperçu avant l'import.
  return req.file.buffer.toString('utf8');
}

/**
 * L'aperçu : ce qui sera créé, ce qui est déjà là, ce qui est refusé.
 * N'écrit rien.
 */
exports.apercu = asyncHandler(async (req, res) => {
  const rapport = await ImportCatalogueService.analyserFichier(
    req.user.id,
    texteDuFichier(req),
  );
  return res.json({ success: true, apercu: rapport });
});

/** L'import proprement dit. */
exports.importer = asyncHandler(async (req, res) => {
  const rapport = await ImportCatalogueService.importer(
    req.user.id,
    texteDuFichier(req),
  );
  return res.status(201).json({ success: true, rapport });
});

/**
 * Les articles portant un code-barres, dans toute la place.
 *
 * Sert les deux scans, celui du vendeur et celui de l'acheteur, avec la même
 * réponse : le vendeur y reconnaît son propre article (et évite de le créer en
 * double), l'acheteur y voit qui d'autre vend le sien et à quel prix. Deux
 * routes auraient donné deux comportements à tenir d'accord pour rien.
 */
exports.parCodeBarres = asyncHandler(async (req, res) => {
  const resultat = await CatalogueService.lister({
    codeBarres: req.params.code,
    limit: 20,
    // Le moins cher d'abord : c'est la question que se pose celui qui scanne.
    tri: 'prix_asc',
  });
  return res.json({ success: true, ...resultat });
});
