const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression'); // PERF-01 : compression gzip
const rateLimit = require('express-rate-limit');
const { randomUUID } = require('crypto');
const { corsConfig, rateLimitConfig, userRateLimitConfig } = require('./config/security');
const logger = require('./utils/logger');

const app = express();

// Derrière un reverse proxy (Nginx, Render, Fly…), `req.ip` vaut l'adresse du
// proxy — identique pour TOUS les visiteurs — tant qu'Express n'a pas reçu
// l'autorisation de lire `X-Forwarded-For`.
//
// Toute la défense anti-brute-force compte par `req.ip` : sans cette ligne,
// les limiteurs de connexion deviennent un compteur
// unique mondial. Trois personnes qui se trompent de mot de passe bloquaient
// la connexion pour l'ensemble des utilisateurs, et les journaux attribuaient
// chaque requête à la passerelle Docker au lieu du client réel.
//
// Pourquoi une LISTE et non un nombre : deux voies mènent ici, et elles n'ont
// pas la même longueur de chaîne.
//   - en direct (api.saambiz.com, qu'utilisent le tableau de bord, le
//     dashboard vendeur et le site vitrine) : UN proxy, le nginx de cette
//     machine ;
//   - par le back-office (admin.kodafrik.com) : DEUX, celui du dashboard puis
//     celui-ci.
//
// Aucun nombre ne convient aux deux. `1` attribue toutes les requêtes du
// back-office à l'adresse du dashboard : ses utilisateurs partagent alors un
// seul compteur, et l'un d'eux verrouille les autres. `2` corrige cela mais
// rend `X-Forwarded-For` FORGEABLE sur la voie directe — un client qui envoie
// « X-Forwarded-For: 1.2.3.4 » se voit attribuer cette adresse et échappe à
// toutes les limites. Vérifié avec proxy-addr : c'est strictement pire que le
// problème corrigé.
//
// Une liste, elle, remonte la chaîne de droite à gauche et s'arrête au premier
// maillon inconnu — quelle que soit sa longueur.
//   - `loopback` et `uniquelocal` : le port du conteneur n'est publié que sur
//     127.0.0.1 (docker-compose.prod.yml), donc le pair direct est forcément
//     une adresse privée, la passerelle Docker. Rien venant d'Internet ne peut
//     se présenter ainsi.
//   - TRUST_PROXY_SUPPLEMENTAIRE : les proxys PUBLICS placés devant celui-ci,
//     séparés par des virgules. C'est là que se met l'adresse du VPS du
//     back-office. Laissé vide, le comportement est celui d'avant.
const proxiesDeConfiance = ['loopback', 'uniquelocal'];
const proxiesSupplementaires = String(process.env.TRUST_PROXY_SUPPLEMENTAIRE || '')
  .split(',')
  .map((adresse) => adresse.trim())
  .filter(Boolean);
app.set('trust proxy', [...proxiesDeConfiance, ...proxiesSupplementaires]);

/** Origine de l'adresse publique R2 (R2_PUBLIC_URL), pour la CSP. */
function origineMedias() {
  try {
    return process.env.R2_PUBLIC_URL ? [new URL(process.env.R2_PUBLIC_URL).origin] : [];
  } catch {
    return [];
  }
}

// Helmet avec CSP personnalisée + HSTS explicite
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],   // requis pour Swagger UI en dev
      styleSrc:  ["'self'", "'unsafe-inline'"],
      // Les photos sont servies par l'adresse publique du bucket R2 ; celles
      // déposées avant le passage à R2 restent sur Cloudinary.
      imgSrc:    ["'self'", 'data:', 'https://res.cloudinary.com', ...origineMedias()],
      connectSrc:["'self'"],
      fontSrc:   ["'self'"],
      objectSrc: ["'none'"],
      frameSrc:  ["'none'"],
    },
  },
  hsts: {
    maxAge: 31536000,        // 1 an
    includeSubDomains: true,
    preload: true,
  },
}));
app.use(cors(corsConfig));

// Pictogramme des emails (en-tête des templates/mail) : servi publiquement,
// avant le limiteur de requêtes. Helmet pose « Cross-Origin-Resource-Policy:
// same-origin », qui empêcherait les webmails de l'afficher : on l'ouvre ici.
app.use(
  '/email',
  express.static(require('path').join(__dirname, '..', 'public', 'email'), {
    maxAge: '7d',
    setHeaders: (res) => res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'),
  })
);

// X-Request-ID pour le tracing distribué
app.use((req, res, next) => {
  req.requestId = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-ID', req.requestId);
  next();
});

// Compatibilité : les applications déjà déployées (mobile, dashboard) appellent
// encore /jendal. On réécrit l'URL vers le nouveau préfixe /saambiz avant tout
// routage, le temps que leurs API_BASE_URL soient mises à jour.
// À retirer une fois les clients migrés.
app.use((req, _res, next) => {
  if (req.url === '/jendal' || req.url.startsWith('/jendal/')) {
    req.url = '/saambiz' + req.url.slice('/jendal'.length);
  }
  next();
});

// Les deux notifications de paiement signent LE CORPS BRUT, à l'octet près.
// Il est donc conservé avant que le parseur ne le remplace par un objet.
//
// POURQUOI UN SEUL ENDROIT POUR LES DEUX. Orange avait son propre middleware,
// monté sur `/saambiz/paiement/webhook/orange`. Or le routeur d'API est exposé
// à DEUX adresses (`/saambiz/v1/…`, la référence, et `/saambiz/…`, l'alias
// historique) : le corps brut n'était donc collecté que sur la seconde. Sur
// l'adresse de référence, `req.rawBody` était absent et la vérification de
// signature retombait sur `JSON.stringify(req.body)` — une RÉ-SÉRIALISATION,
// qui ne rend les octets d'origine que si l'émetteur a envoyé du JSON compact.
// Aucun risque de contournement (le HMAC reste infalsifiable), mais une
// notification légitime pouvait être rejetée : paiement encaissé côté
// opérateur, jamais confirmé côté SaamBiz.
//
// Ce middleware-là avait un second défaut : il appelait `next()` sans attendre
// la fin du flux, donc il courait contre le parseur qui lit le même flux.
// Le `verify` d'`express.json` reçoit le tampon déjà complet — il n'y a plus
// de course, plus de double bufferisation, et la règle vaut pour les deux
// adresses d'un coup.
//
// 512 ko : les fichiers passent par Multer, pas par ce parseur. Une limite
// haute ici n'apporte rien et offre une surface d'épuisement mémoire.
const CORPS_BRUT_REQUIS = /\/paiement\/webhook\/(orange|wave)\b/;
app.use(express.json({
  limit: '512kb',
  verify: (req, _res, tampon) => {
    if (CORPS_BRUT_REQUIS.test(req.originalUrl)) req.rawBody = tampon.toString('utf8');
  },
}));
app.use(express.urlencoded({ extended: true, limit: '512kb' }));

// PERF-01 : compression gzip/brotli
app.use(compression());

app.use(rateLimit(rateLimitConfig));

// Logger HTTP structuré avec Request ID
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('http', {
      requestId: req.requestId,
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      ms: Date.now() - start,
      ip: req.ip,
    });
  });
  next();
});

// R-02 : Swagger UI désactivé en production
if (process.env.NODE_ENV !== 'production') {
  const swaggerUi = require('swagger-ui-express');
  const swaggerSpec = require('./config/swagger');
  app.use('/saambiz-api', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}


// Routes
const authRoutes = require('./routes/auth.route');
const vendeurRoutes = require('./routes/vendeurs/vendeur.route');
const acheteursRoutes = require('./routes/acheteurs/acheteurs.route');
const adminRoutes = require('./routes/admin/admin.route');
const paiementRoutes = require('./routes/paiement/paiement.route');
const accountRoutes = require('./routes/account.route');
const favoriRoutes = require('./routes/favoris/favori.route');
const messageRoutes = require('./routes/messagerie/message.route');
const promotionRoutes = require('./routes/promotions/promotion.route');
const storyRoutes = require('./routes/stories/story.route');
const reputationRoutes = require('./routes/reputation/reputation.route');
const importCatalogueRoutes = require('./routes/produits/importCatalogue.route');
const notificationRoutes = require('./routes/notifications/notification.route');
const categorieRoutes = require('./routes/categories/categorie.route');
const catalogueRoutes = require('./routes/catalogue/catalogue.route');
const signalementRoutes = require('./routes/signalements/signalement.route');
const deviceTokenRoutes = require('./routes/deviceToken.route');
const adminManagementRoutes = require('./routes/adminManagement.route');
const commandeRoutes = require('./routes/commandes/commande.route');
const panierRoutes = require('./routes/panier/panier.route');
const portefeuilleRoutes = require('./routes/portefeuille/portefeuille.route');
const fraisLivraisonRoutes = require('./routes/livraison/fraisLivraison.route');
const avisRoutes = require('./routes/avis/avis.route');
const vitrineRoutes = require('./routes/vitrine/vitrine.route');
const configPubliqueRoutes = require('./routes/config/configPublique.route');
const sitesPublicRoutes = require('./routes/sites/sitesPublic.route');
const sitesAdminRoutes = require('./routes/sites/sitesAdmin.route');


// ═══════════════════════════════════════════════════════════════════════════
//  Routes de l'API — montées sur un routeur unique, exposé à deux adresses.
//
//  `/saambiz/v1/…` est l'adresse de référence. `/saambiz/…` reste servie en
//  alias parce que l'application mobile déjà installée sur les téléphones
//  l'appelle : couper cette adresse déconnecterait tous les utilisateurs qui
//  n'ont pas mis à jour. L'alias ajoute un en-tête `Deprecation`, ce qui
//  permet de mesurer le trafic résiduel avant de le retirer.
// ═══════════════════════════════════════════════════════════════════════════
const apiRouter = express.Router();

// Les limites anti-brute-force sont posées route par route dans `auth.route`
// (connexion, codes) : un refresh ou une déconnexion n'a pas à les consommer.
apiRouter.use('/auth', authRoutes);

// Le site public d'une boutique — saambiz.com/b/<slug>.
// Monté avant le limiteur par compte : ses visiteurs n'ont pas de compte,
// `cleParUtilisateur` retomberait sur l'IP et une boutique un peu visitée
// depuis une connexion partagée bloquerait ses propres clients. Chaque route
// de la vitrine porte le plafond qui lui convient (voir vitrine.route.js).
apiRouter.use('/vitrine', vitrineRoutes);

// Les sites vitrines suivis par cette API — kodafrik.com et saambiz.com :
// pages vues et formulaire de contact. Même raison que la vitrine : leurs
// visiteurs n'ont pas de compte, chaque route porte son propre plafond
// (voir sites/sitesPublic.route.js).
apiRouter.use('/sites', sitesPublicRoutes);

// Réglages publics (`/prix-abonnement`, `/app/config`). Montés sur le routeur
// d'API : ils répondent sous `/saambiz/v1/…`, et sans version par l'alias
// `/saambiz` plus bas.
apiRouter.use('/', configPubliqueRoutes);

// Limiteur par compte pour tout ce qui suit. Le limiteur global compte par IP :
// derrière une sortie internet partagée — un cybercafé, une boutique — les
// comptes se bloquaient mutuellement. Celui-ci compte par utilisateur
// authentifié, et retombe sur l'IP pour les routes ouvertes aux invités.
const limiteParCompte = rateLimit(userRateLimitConfig);

// La gestion RBAC est montée avant `/admin` : sinon `/admin` capterait
// `/admin/rbac/*` avant qu'il n'y arrive.
apiRouter.use('/admin/rbac', limiteParCompte, adminManagementRoutes);
// Fréquentation et messages des sites vitrines, e-mails du back-office
// Kodafrik, activité des vendeurs : avant `/admin`, pour la même raison.
apiRouter.use('/admin/sites', limiteParCompte, sitesAdminRoutes);
apiRouter.use('/vendeur', limiteParCompte, vendeurRoutes);
apiRouter.use('/acheteurs', limiteParCompte, acheteursRoutes);
apiRouter.use('/admin', limiteParCompte, adminRoutes);
apiRouter.use('/paiement', limiteParCompte, paiementRoutes);
apiRouter.use('/commandes', limiteParCompte, commandeRoutes);
// Le panier conservé sur le compte : retrouvé d'un appareil à l'autre.
apiRouter.use('/panier', limiteParCompte, panierRoutes);
apiRouter.use('/portefeuille', limiteParCompte, portefeuilleRoutes);
apiRouter.use('/avis', limiteParCompte, avisRoutes);
// Ce que chaque vendeur facture pour livrer : son tarif, qu'il fixe lui-même.
apiRouter.use('/frais-livraison', limiteParCompte, fraisLivraisonRoutes);
apiRouter.use('/account', limiteParCompte, accountRoutes);
apiRouter.use('/favoris', limiteParCompte, favoriRoutes);
apiRouter.use('/messages', limiteParCompte, messageRoutes);
apiRouter.use('/promotions', limiteParCompte, promotionRoutes);
apiRouter.use('/stories', limiteParCompte, storyRoutes);
apiRouter.use('/reputation', limiteParCompte, reputationRoutes);
apiRouter.use('/catalogue-import', limiteParCompte, importCatalogueRoutes);
apiRouter.use('/notifications', limiteParCompte, notificationRoutes);
apiRouter.use('/categories', limiteParCompte, categorieRoutes);
// Catalogue public (invités compris) : produits, fiche, promotions, boutique.
apiRouter.use('/catalogue', limiteParCompte, catalogueRoutes);
apiRouter.use('/signalements', limiteParCompte, signalementRoutes);
apiRouter.use('/device-token', limiteParCompte, deviceTokenRoutes);

// Adresse de référence
app.use('/saambiz/v1', apiRouter);

// Alias historique, sans version. Le marquage permet de savoir quand plus
// personne ne l'utilise.
app.use('/saambiz', (req, res, next) => {
  res.set('Deprecation', 'true');
  res.set('Link', '</saambiz/v1>; rel="successor-version"');
  next();
}, apiRouter);

// Health check
//
// `commit` porte la révision réellement en cours d'exécution. Render pose
// RENDER_GIT_COMMIT sur chaque service ; ailleurs, GIT_COMMIT fait l'affaire.
//
// Sans ce champ, un déploiement n'est pas vérifiable : sonder /health juste
// après l'avoir déclenché renvoie 200 — mais c'est l'ANCIENNE instance qui
// répond, celle qui tourne encore pendant que la nouvelle se construit. La CI
// passerait donc au vert sans avoir rien prouvé, et un build cassé
// ressemblerait trait pour trait à un déploiement réussi. Comparer ce champ
// au SHA poussé lève l'ambiguïté.
app.get('/health', async (req, res) => {
  const commit = process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null;
  try {
    const sequelize = require('./config/db');
    await sequelize.authenticate();
    return res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      env: process.env.NODE_ENV,
      commit,
      // Envoi des e-mails : clé Resend présente ? domaine expéditeur ?
      // Diagnostic immédiat quand un utilisateur ne reçoit pas son code.
      email: require('./services/resend.service').etatEmail(),
      // Stockage des fichiers : Cloudflare R2, ou encore Cloudinary tant que
      // les variables R2_* manquent ; et le bucket privé des pièces
      // d'identité. Configuration seulement : aucun appel réseau ici.
      stockage: require('./services/stockage/upload.service').etatStockage(),
    });
  } catch {
    // Le commit est renvoyé même en panne de base : c'est précisément quand le
    // service est dégradé qu'on veut savoir quelle version est en ligne.
    return res.status(503).json({ status: 'error', message: 'DB inaccessible', commit });
  }
});

// Gestionnaire d'erreurs global — DERNIER middleware.
// Il traduit AppError, JWT, Multer, JSON malformé, 413 et toutes les erreurs
// Sequelize : un doublon ou un jeton expiré reçoit son propre statut, pas un
// 500 opaque.
const errorHandler = require('./middlewares/errorHandler.middleware');
app.use(errorHandler);

module.exports = app;
