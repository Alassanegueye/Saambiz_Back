const express = require('express');
const router = express.Router();
const VendeurController = require('../../controllers/vendeurs/vendeur.controller');
const authMiddleware = require('../../middlewares/auth.middleware');
const checkActiveUser = require('../../middlewares/checkActiveUser.middleware');
const isVendeur = require('../../middlewares/isVendeur.middleware');
const finAbonnement = require('../../middlewares/finAbonnement.middleware');
const upload = require('../../middlewares/upload.middleware');

router.use(authMiddleware);
router.use(checkActiveUser);
router.use(isVendeur);

/**
 * @swagger
 * tags:
 *   name: Vendeurs
 *   description: Gestion des produits côté vendeur
 */

/**
 * @swagger
 * /vendeurs/liste-produits:
 *   get:
 *     summary: Lister les produits du vendeur connecté
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Liste des produits
 */
router.get('/liste-produits', VendeurController.listerProduits);

/**
 * @swagger
 * /vendeurs/ajout-produit:
 *   post:
 *     summary: Ajouter un produit
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               nom:
 *                 type: string
 *               description:
 *                 type: string
 *               prix:
 *                 type: number
 *               categorieId:
 *                 type: string
 *               image:
 *                 type: string
 *                 format: binary
 *     responses:
 *       201:
 *         description: Produit ajouté
 */
router.post(
  '/ajout-produit',
  finAbonnement,
  upload.single('image'),
  upload.verifyMagicBytes,
  VendeurController.ajouterProduit
);

/**
 * @swagger
 * /vendeurs/modifier-produit/{id}:
 *   put:
 *     summary: Modifier un produit
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID du produit
 *     requestBody:
 *       required: false
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               nom:
 *                 type: string
 *               description:
 *                 type: string
 *               prix:
 *                 type: number
 *               categorieId:
 *                 type: string
 *               image:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Produit modifié
 */
router.put(
  '/modifier-produit/:id',
  finAbonnement,
  upload.single('image'),
  upload.verifyMagicBytes,
  VendeurController.modifierProduit
);

/**
 * @swagger
 * /vendeurs/supprimer-produit/{id}:
 *   delete:
 *     summary: Supprimer un produit
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Produit supprimé
 */
router.delete(
  '/supprimer-produit/:id',
  finAbonnement,
  VendeurController.supprimerProduit
);

/**
 * @swagger
 * /vendeurs/nombre-produit:
 *   get:
 *     summary: Nombre total de produits du vendeur
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Nombre total
 */
router.get('/nombre-produit', VendeurController.nombreProduits);

/**
 * @swagger
 * /vendeurs/nombre-produit-categorie:
 *   get:
 *     summary: Nombre de produits par catégorie
 *     tags: [Vendeurs]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Statistiques par catégorie
 */
router.get('/nombre-produit-categorie', VendeurController.produitsParCategorie);

// -------------------- BOUTIQUE --------------------
// Personnalisation : logo + bannière uploadables
const boutiqueUpload = upload.fields([
  { name: 'logo', maxCount: 1 },
  { name: 'banniere', maxCount: 1 },
]);
router.get('/ma-boutique', VendeurController.maBoutique);
// -------------------- VÉRIFICATION DU PROFIL --------------------
// Le vendeur transmet une pièce justificative ; un administrateur tranche
// depuis le back-office. Pas de finAbonnement ici : un vendeur dont
// l'abonnement a expiré doit pouvoir régulariser son profil.
router.post(
  '/soumettre-verification',
  // Recto et verso de la pièce d'identité. `piece` reste accepté comme recto
  // pour les anciennes versions de l'application.
  upload.fields([
    { name: 'recto', maxCount: 1 },
    { name: 'verso', maxCount: 1 },
    { name: 'piece', maxCount: 1 },
  ]),
  upload.verifyMagicBytes,
  VendeurController.soumettreVerification
);
router.get('/statut-verification', VendeurController.statutVerification);

router.post('/creer-boutique',
  boutiqueUpload,
  upload.verifyMagicBytes,
  VendeurController.creerBoutique);
router.put('/modifier-boutique',
  boutiqueUpload,
  upload.verifyMagicBytes,
  VendeurController.modifierBoutique);

// -------------------- ASSISTANT DE CRÉATION DU SITE --------------------
// Appelé par l'application mobile : c'est là que le site se crée. Pas de
// finAbonnement — un vendeur dont l'abonnement a expiré doit pouvoir
// composer son site, c'est même ce qui lui donnera envie de le renouveler.
router.get('/vitrine/secteurs', VendeurController.secteursVitrine);

router.post(
  '/vitrine/analyser-logo',
  upload.fields([{ name: 'logo', maxCount: 1 }]),
  upload.verifyMagicBytes,
  VendeurController.analyserLogoVitrine
);

router.post(
  '/vitrine/generer',
  upload.fields([{ name: 'logo', maxCount: 1 }]),
  upload.verifyMagicBytes,
  VendeurController.genererVitrine
);

// -------------------- VITRINE : LE SITE WEB DE LA BOUTIQUE --------------------
// Pas de finAbonnement sur la lecture : un vendeur dont l'abonnement a expiré
// doit pouvoir consulter l'adresse de son site et la reprendre. L'écriture,
// elle, est un acte de gestion comme un autre.
// Clients abonnés à la boutique (avec l'état de leur cloche).
router.get('/abonnes', VendeurController.abonnes);
router.get('/abonnes/:id', VendeurController.abonneDetail);
router.get('/ma-vitrine', VendeurController.maVitrine);
// Aperçu du site, publié ou non, pour l'écran de personnalisation.
router.get('/ma-vitrine/apercu', VendeurController.apercuVitrine);
router.put('/ma-vitrine', finAbonnement, VendeurController.majVitrine);
// Photos du haut du site (au plus 10), qui défilent dans le bandeau de
// l'accueil. Retirer une photo reste possible sans abonnement : on enlève,
// on n'ajoute rien.
router.post(
  '/ma-vitrine/photos',
  finAbonnement,
  upload.array('photos', 10),
  upload.verifyMagicBytes,
  VendeurController.ajouterPhotosVitrine
);
router.put('/ma-vitrine/photos/ordre', finAbonnement, VendeurController.ordonnerPhotosVitrine);
router.delete('/ma-vitrine/photos/:photoId', VendeurController.supprimerPhotoVitrine);
// Supprimer le site : possible même sans abonnement (on retire, on n'ajoute rien).
router.delete('/ma-vitrine', VendeurController.supprimerVitrine);

// -------------------- ABONNEMENT --------------------
router.get('/mon-abonnement', VendeurController.monAbonnement);
router.post('/initier-renouvellement', VendeurController.initierRenouvellement);

// -------------------- STATISTIQUES VUES --------------------
router.get('/statistiques-vues', VendeurController.statistiquesVues);

// -------------------- DASHBOARD --------------------
router.get('/dashboard', VendeurController.dashboard);

// -------------------- STATISTIQUES AVANCÉES --------------------
router.get('/statistiques', VendeurController.statistiquesAvancees);

// -------------------- DISPONIBILITÉ RAPIDE --------------------
router.patch('/produit/:id/disponibilite', finAbonnement, VendeurController.toggleDisponibilite);

// -------------------- DUPLIQUER PRODUIT --------------------
router.post('/produit/:id/dupliquer', finAbonnement, VendeurController.dupliquerProduit);

// -------------------- RECHERCHE PRODUITS --------------------
router.get('/recherche-produits', VendeurController.rechercherMesProduits);

// -------------------- MODE PAUSE BOUTIQUE --------------------
router.patch('/boutique/pause', VendeurController.pauseBoutique);
router.patch('/boutique/reactiver', VendeurController.reactiverBoutique);

// -------------------- HISTORIQUE PAIEMENTS --------------------
router.get('/historique-paiements', VendeurController.historiquePaiements);

// -------------------- MES CONVERSATIONS --------------------
router.get('/mes-conversations', VendeurController.mesConversations);

// -------------------- IMAGES MULTIPLES PRODUIT --------------------
router.post(
  '/produit/:id/images',
  finAbonnement,
  upload.array('images', 8),
  upload.verifyMagicBytes,
  VendeurController.ajouterImagesProduit
);
router.delete(
  '/produit/:id/images/:imageId',
  finAbonnement,
  VendeurController.supprimerImageProduit
);

// -------------------- VIDÉO DU PRODUIT --------------------
//
// Une vidéo choisie dans la galerie du vendeur. Son propre transport
// (`upload.video`), avec son plafond de taille et ses signatures de fichier :
// les routes photo gardent leurs 5 Mo et leurs trois formats.
//
// Un lien YouTube/TikTok/Instagram/Facebook, lui, ne passe pas par ici — il
// voyage dans le champ `videoUrl` de la création et de la modification du
// produit, sans fichier à transporter.
router.post(
  '/produit/:id/video',
  finAbonnement,
  upload.video.single('video'),
  upload.verifierOctetsVideo,
  VendeurController.definirVideoProduit
);
router.delete(
  '/produit/:id/video',
  finAbonnement,
  VendeurController.supprimerVideoProduit
);

module.exports = router;