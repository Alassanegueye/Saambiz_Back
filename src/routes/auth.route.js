const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { changerMotDePasse } = require('../controllers/authPassword.controller');
const upload = require('../middlewares/upload.middleware');
const authMiddleware = require('../middlewares/auth.middleware');
const checkActiveUser = require('../middlewares/checkActiveUser.middleware');
const validate = require('../middlewares/validate.middleware');
const portailSeul = require('../middlewares/portailSeul.middleware');
const {
  registerSchema,
  loginSchema,
  connexionSocialeSchema,
  envoyerCodeInscriptionSchema,
  verifierCodeInscriptionSchema,
} = require('../validators/auth.validator');
const rateLimit = require('express-rate-limit');
const {
  authRateLimitConfig, loginIpRateLimitConfig, otpRateLimitConfig, otpVerificationRateLimitConfig,
} = require('../config/security');

// Envoi de code : compté sur l'adresse VISÉE, pas sur l'IP de l'appelant.
// Sinon un attaquant qui fait tourner ses IP pilonne la boîte mail d'une
// victime sans jamais déclencher la limite globale.
const limiteEnvoiCode = rateLimit(otpRateLimitConfig);
const limiteSaisieCode = rateLimit(otpVerificationRateLimitConfig);
const limiteConnexion = [rateLimit(loginIpRateLimitConfig), rateLimit(authRateLimitConfig)];

/**
 * @swagger
 * tags:
 *   name: Auth
 *   description: Gestion authentification
 */

/**
 * @swagger
 * /auth/register:
 *   post:
 *     summary: Inscription utilisateur (Acheteur ou Vendeur)
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               nom:
 *                 type: string
 *               prenom:
 *                 type: string
 *               email:
 *                 type: string
 *               mot_de_passe:
 *                 type: string
 *               adresse:
 *                 type: string
 *               telephone:
 *                 type: string
 *               role:
 *                 type: string
 *                 example: Vendeur
 *               nomBoutique:
 *                 type: string
 *               description:
 *                 type: string
 *               localisation:
 *                 type: string
 *               categorie:
 *                 type: string
 *               slogan:
 *                 type: string
 *               telephoneBoutique:
 *                 type: string
 *               photoProfil:
 *                 type: string
 *                 format: binary
 *               logo:
 *                 type: string
 *                 format: binary
 *     responses:
 *       201:
 *         description: Inscription réussie
 *       400:
 *         description: Erreur validation
 */
router.post(
  '/register',
  upload.fields([
    { name: 'photoProfil', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
  ]),
  upload.verifyMagicBytes,
  validate(registerSchema),
  authController.inscriptionUser
);

/**
 * @swagger
 * /auth/login:
 *   post:
 *     summary: Connexion utilisateur faut choisir entre email ou telephone
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *                 example: test@gmail.com
 *               telephone:
 *                 type: string
 *                 example: "+221770000000"
 *               mot_de_passe:
 *                 type: string
 *                 example: 123456
 *     responses:
 *       200:
 *         description: >
 *           Connexion réussie. `accueil` porte le bandeau à afficher
 *           (`titre` + `message`) : le texte est composé par le serveur,
 *           le client l'affiche tel quel.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string }
 *                 refreshToken: { type: string }
 *                 accueil:
 *                   type: object
 *                   properties:
 *                     titre:
 *                       type: string
 *                       example: Connexion réussie
 *                     message:
 *                       type: string
 *                       example: Bonjour Balla, vos favoris, votre panier et vos commandes vous suivent ici.
 *                 utilisateur: { type: object }
 *       400:
 *         description: Identifiant incorrect
 *       403:
 *         description: >
 *           Mot de passe correct, mais ce compte n'a pas sa place dans ce
 *           client : un compte d'administration ne se connecte pas depuis
 *           l'application mobile (en-tête `X-Client: mobile`, ou
 *           `X-App-Version` pour les versions déjà installées). Aucun jeton
 *           n'est émis. Le `message` explique où se connecter.
 */
/**
 * @swagger
 * /auth/inscription/envoyer-code:
 *   post:
 *     summary: Envoyer un code de vérification à une adresse email
 *     description: >
 *       Première étape de l'inscription. Aucun compte n'est créé : seule une
 *       vérification éphémère est enregistrée. Le compte ne naîtra qu'une fois
 *       le code validé.
 *     tags: [Auth]
 *     responses:
 *       200: { description: Code envoyé }
 *       409: { description: Adresse déjà associée à un compte }
 *       429: { description: Code déjà envoyé il y a moins de 30 secondes }
 */
router.post(
  '/inscription/envoyer-code',
  limiteEnvoiCode,
  validate(envoyerCodeInscriptionSchema),
  authController.envoyerCodeInscription
);

/**
 * @swagger
 * /auth/inscription/verifier-code:
 *   post:
 *     summary: Valider le code et obtenir le jeton d'inscription
 *     tags: [Auth]
 *     responses:
 *       200: { description: Jeton à présenter à /auth/register }
 *       400: { description: Code incorrect ou expiré }
 *       429: { description: Trop d'essais infructueux }
 */
router.post(
  '/inscription/verifier-code',
  limiteSaisieCode,
  validate(verifierCodeInscriptionSchema),
  authController.verifierCodeInscription
);

router.post('/login', limiteConnexion, validate(loginSchema), authController.login);

// `/localiser` dit si une adresse correspond à un compte Admin, sans
// authentification : réservé au proxy du portail KODAFRIK, qui en a besoin pour
// ne pas verrouiller des comptes en présentant les identifiants aux trois API.
// `portailSeul` explique en détail pourquoi, et pourquoi il refuse en 404.
// La limite de débit reste AVANT la garde : un inconnu qui pilonne la route
// doit être freiné, même si la réponse qu'il reçoit est un 404.
router.post('/localiser', limiteConnexion, portailSeul, authController.localiser);

/**
 * @swagger
 * /auth/social:
 *   post:
 *     summary: Connexion avec un compte Google ou Apple
 *     description: >
 *       L'application transmet le jeton d'identité reçu du fournisseur. Le
 *       serveur en vérifie la signature, l'émetteur et le destinataire, puis
 *       ouvre la session du compte portant cette adresse e-mail — ou crée un
 *       compte client s'il n'en existe aucun. Réponse identique à /auth/login,
 *       plus `nouveauCompte`.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [fournisseur, idToken]
 *             properties:
 *               fournisseur: { type: string, enum: [google, apple] }
 *               idToken: { type: string }
 *               nonce: { type: string, description: 'Nonce brut (Apple)' }
 *               prenom: { type: string }
 *               nom: { type: string }
 *     responses:
 *       200: { description: Connexion réussie }
 *       400: { description: Fournisseur non activé ou compte non autorisé }
 *       401: { description: Jeton invalide ou adresse non vérifiée }
 */
router.post('/social', limiteConnexion, validate(connexionSocialeSchema), authController.connexionSociale);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Déconnexion
 *     description: >
 *       Met le jeton d'accès en liste noire jusqu'à son expiration naturelle
 *       et révoque le jeton de rafraîchissement transmis. Sans ce dernier, la
 *       session pourrait se reconstituer aussitôt.
 *     tags: [Authentification]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken:
 *                 type: string
 *                 description: Jeton de rafraîchissement à révoquer
 *     responses:
 *       200: { description: Déconnexion effectuée }
 *       401: { $ref: '#/components/responses/NonAuthentifie' }
 */
router.post('/logout', authMiddleware, authController.logout);

/**
 * @swagger
 * /auth/refresh:
 *   post:
 *     summary: Prolonger la session
 *     description: >
 *       Émet un nouveau jeton d'accès **et** un nouveau jeton de
 *       rafraîchissement. L'ancien refresh est révoqué : il ne sert qu'une
 *       fois. Présenté deux fois, la seconde tentative échoue — ce qui rend un
 *       vol visible au lieu de le laisser passer inaperçu. Le client doit donc
 *       remplacer les deux jetons qu'il conserve.
 *     tags: [Authentification]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken: { type: string }
 *     responses:
 *       200:
 *         description: Session prolongée
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string, description: "Nouveau jeton d'accès (1 h)" }
 *                 refreshToken: { type: string, description: 'Nouveau jeton de rafraîchissement (24 h)' }
 *       401:
 *         description: Jeton absent de la base, révoqué ou expiré
 */
router.post('/refresh', authController.refresh);

// Vérification email — GET depuis le lien reçu par email,
// POST { email, code } depuis l'application mobile.
//
// Le GET porte le MÊME limiteur que le POST. Il n'en avait aucun : on
// pouvait y essayer des codes à six chiffres sans autre borne que la limite
// globale par IP, alors que son jumeau POST s'arrête à dix codes faux par
// quart d'heure et par adresse visée. La clé de comptage lit désormais aussi
// les paramètres d'URL (voir `_identifiantVise`), sans quoi le limiteur
// aurait été posé mais aveugle.
router.get('/verify-email', limiteSaisieCode, authController.verifierEmail);

/**
 * @swagger
 * /auth/verify-email:
 *   post:
 *     summary: Vérifier une adresse email avec le code reçu
 *     tags: [Authentification]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, code]
 *             properties:
 *               email: { type: string, format: email }
 *               code:  { type: string, example: '482913', description: 'Code à 6 chiffres reçu par email' }
 *     responses:
 *       200: { description: Adresse vérifiée }
 *       400: { description: Code expiré ou invalide }
 *       429: { $ref: '#/components/responses/TropDeRequetes' }
 */
router.post('/verify-email', limiteSaisieCode, authController.verifierEmail);

// Renvoi d'un nouveau code de vérification — POST { email }
/**
 * @swagger
 * /auth/resend-verification:
 *   post:
 *     summary: Renvoyer un code de vérification
 *     description: >
 *       Limité à 5 envois par quart d'heure **et par adresse visée**, non par
 *       IP : sinon un attaquant qui fait tourner ses adresses pilonne la boîte
 *       mail d'une victime sans jamais déclencher la limite.
 *     tags: [Authentification]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: Code envoyé }
 *       429: { $ref: '#/components/responses/TropDeRequetes' }
 */
router.post('/resend-verification', limiteEnvoiCode, authController.renvoyerCodeVerification);

// RBAC : changement de mot de passe (première connexion ou volontaire)
router.post('/changer-mot-de-passe', authMiddleware, changerMotDePasse);

/**
 * @swagger
 * /auth/code-acces/verifier:
 *   post:
 *     summary: Vérifier le code d'accès à quatre chiffres d'un administrateur
 *     description: Exigé par toutes les routes /admin. Le jeton renvoyé ouvre l'administration ; la session (refreshToken) garde le code vérifié.
 *     tags: [Authentification]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, example: '0427' }
 *               refreshToken: { type: string }
 *     responses:
 *       200: { description: Code correct, nouveau jeton d'accès }
 *       401: { description: Code incorrect }
 *       403: { description: Aucun code défini pour ce compte, ou compte non administrateur }
 *       423: { description: Trop d'essais, compte bloqué 15 min }
 */
router.post('/code-acces/verifier', limiteSaisieCode, authMiddleware, checkActiveUser, authController.verifierCodeAcces);

module.exports = router;
