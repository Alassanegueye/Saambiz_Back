// controllers/stories/story.controller.js
const StoryService = require('../../services/stories/story.service');
const asyncHandler = require('../../middlewares/asyncHandler');

/**
 * Les stories de boutique.
 *
 * Le service lève des erreurs typées (400, 403, 404) que le gestionnaire
 * global traduit : aucun contrôleur ici ne compare de chaîne pour deviner un
 * code HTTP.
 */

// -------------------- VENDEUR : PUBLIER --------------------
//
// Deux points d'entrée plutôt qu'un seul, et c'est voulu.
//
// Une photo et une vidéo ne passent pas par le même tuyau : la photo est
// plafonnée à 5 Mo et contrôlée contre les signatures JPEG/PNG, la vidéo à
// 25 Mo et contrôlée contre les boîtes ISO-BMFF. Ces deux chaînes existent
// déjà, durcies, dans `upload.middleware`. Les fondre en une seule route
// obligerait à prendre le plafond le plus haut pour les deux — une image de
// 25 Mo en mémoire — ou à écrire un troisième tuyau à maintenir.
//
// Le téléphone sait ce qu'il envoie : il choisit la route.

exports.publierImage = asyncHandler(async (req, res) => {
  const story = await StoryService.creer(req.user.id, {
    type: 'image',
    fichier: req.file,
    texte: req.body.texte,
    textePosition: req.body.textePosition,
    produitId: req.body.produitId,
  });
  return res.status(201).json({ success: true, story });
});

exports.publierVideo = asyncHandler(async (req, res) => {
  const story = await StoryService.creer(req.user.id, {
    type: 'video',
    fichier: req.file,
    texte: req.body.texte,
    textePosition: req.body.textePosition,
    produitId: req.body.produitId,
  });
  return res.status(201).json({ success: true, story });
});

// -------------------- VENDEUR : MODIFIER --------------------

/** Le texte, sa position, le produit lié. Pas le média : voir ci-dessous. */
exports.modifier = asyncHandler(async (req, res) => {
  const story = await StoryService.modifier(req.params.id, req.user.id, req.body);
  return res.status(200).json({ success: true, story });
});

// Remplacer le média est un geste à part, et pas seulement pour la raison
// technique des deux tuyaux : il remet le compteur de vues à zéro et rend la
// story « non vue » pour tout le monde. Ce n'est pas une retouche, c'est une
// republication — l'appeler par son propre chemin le dit au lecteur du code.
exports.remplacerImage = asyncHandler(async (req, res) => {
  const story = await StoryService.remplacerMedia(req.params.id, req.user.id, {
    type: 'image', fichier: req.file,
  });
  return res.status(200).json({ success: true, story });
});

exports.remplacerVideo = asyncHandler(async (req, res) => {
  const story = await StoryService.remplacerMedia(req.params.id, req.user.id, {
    type: 'video', fichier: req.file,
  });
  return res.status(200).json({ success: true, story });
});

exports.supprimer = asyncHandler(async (req, res) => {
  const resultat = await StoryService.supprimer(req.params.id, req.user.id);
  return res.status(200).json(resultat);
});

exports.mesStories = asyncHandler(async (req, res) => {
  const stories = await StoryService.mesStories(req.user.id);
  return res.status(200).json({ success: true, stories });
});

// -------------------- ACHETEUR --------------------

exports.bandeau = asyncHandler(async (req, res) => {
  // `req.user` est facultatif sur cette route : un invité voit le bandeau,
  // simplement toutes les stories lui sont « non vues ».
  const boutiques = await StoryService.bandeau(req.user?.id || null);
  return res.status(200).json({ success: true, boutiques });
});

exports.parBoutique = asyncHandler(async (req, res) => {
  const stories = await StoryService.parBoutique(req.params.boutiqueId, req.user?.id || null);
  return res.status(200).json({ success: true, stories });
});

/**
 * Marque une story comme vue.
 *
 * Toujours 200, même si la story vient d'expirer ou d'être supprimée : le
 * téléphone envoie cet appel au fil du doigt et n'a rien à faire d'une
 * erreur. Le service ne lève jamais.
 */
exports.marquerVue = asyncHandler(async (req, res) => {
  await StoryService.marquerVue(req.params.id, req.user?.id || null);
  return res.status(200).json({ success: true });
});
