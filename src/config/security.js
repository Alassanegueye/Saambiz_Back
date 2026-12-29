require('dotenv').config();
const { ipKeyGenerator } = require('express-rate-limit');

// ═══════════════════════════════════════════════════════════════════════════
//  Source unique de la configuration de sécurité.
//
//  Tout ce qui suit est validé au chargement du module, donc avant qu'Express
//  n'écoute. Le principe : échouer au démarrage vaut mieux qu'une faille
//  silencieuse. Une API qui refuse de partir se voit tout de suite ; une API
//  qui accepte n'importe quelle origine se voit six mois plus tard.
// ═══════════════════════════════════════════════════════════════════════════

const EN_PRODUCTION = process.env.NODE_ENV === 'production';

/** Interrompt le démarrage avec un message qui dit quoi corriger. */
function refuserDemarrage(raison) {
  throw new Error(`[SECURITY] ${raison} — démarrage bloqué.`);
}

// ─── Secrets JWT ───────────────────────────────────────────────────────────
// Trois usages, trois secrets. Un secret partagé entre l'accès et le
// rafraîchissement annule la séparation : un jeton d'accès volé deviendrait
// utilisable pour se prolonger indéfiniment.
const _accessSecret  = process.env.JWT_SECRET;
const _refreshSecret = process.env.JWT_REFRESH_SECRET;
// Le secret de réinitialisation est facultatif en développement pour ne pas
// casser les environnements existants ; il est exigé en production.
const _resetSecret   = process.env.JWT_RESET_SECRET;

const _secrets = {
  JWT_SECRET: _accessSecret,
  JWT_REFRESH_SECRET: _refreshSecret,
  ...(EN_PRODUCTION || _resetSecret ? { JWT_RESET_SECRET: _resetSecret } : {}),
};

for (const [nom, valeur] of Object.entries(_secrets)) {
  if (!valeur || valeur.length < 32) {
    refuserDemarrage(`${nom} manquant ou inférieur à 32 caractères`);
  }
}

// Deux secrets identiques ne protègent pas plus qu'un seul.
const _valeurs = Object.values(_secrets);
if (new Set(_valeurs).size !== _valeurs.length) {
  refuserDemarrage('Deux secrets JWT portent la même valeur');
}

// Valeurs d'exemple : elles traînent dans les .env copiés depuis .env.example
// et sont publiques par construction.
const _MOTIFS_EXEMPLE = ['change_me', 'changeme', 'dev_jwt', 'exemple', 'example', 'secret_a_changer'];
if (EN_PRODUCTION) {
  for (const [nom, valeur] of Object.entries(_secrets)) {
    if (_MOTIFS_EXEMPLE.some((m) => valeur.toLowerCase().includes(m))) {
      refuserDemarrage(`${nom} contient une valeur d'exemple`);
    }
  }
}

const jwtConfig = {
  secret: _accessSecret,
  expiresIn: process.env.JWT_EXPIRES_IN || '1h',
  refreshSecret: _refreshSecret,
  // 10 ans : pas de deconnexion automatique. La session se termine sur un
  // geste — deconnexion, coupure d'un appareil, depassement du plafond de
  // sessions — jamais sur l'ecoulement du temps.
  refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '3650d',
  // Repli sur le secret d'accès en développement uniquement : en production
  // la boucle ci-dessus a déjà exigé une valeur distincte.
  resetSecret: _resetSecret || _accessSecret,
  resetExpiresIn: process.env.JWT_RESET_EXPIRES_IN || '1h',

  // ─── Options de VÉRIFICATION, en un seul endroit ───────────────────────
  //
  // Tous les jetons du projet sont émis par `jwt.sign` sans option
  // `algorithm`, donc en HS256. Mais `jwt.verify(token, secret)` sans options
  // accepte toute la famille HMAC — HS256, HS384 et HS512 — puisque le même
  // secret les signe toutes. Aucun jeton légitime n'arrive en HS384 ni en
  // HS512 : les accepter élargit la surface sans aucun bénéfice.
  //
  // `jsonwebtoken` 9 refuse déjà « alg: none », et les trois secrets
  // distincts ferment la confusion entre jeton d'accès, de rafraîchissement
  // et de réinitialisation. L'épinglage est donc de la défense en
  // profondeur, pas la fermeture d'une porte ouverte.
  //
  // UN SEUL ENDROIT À CHANGER, parce que cinq appels s'en servent : les deux
  // middlewares d'authentification, la poignée de main des sockets, et les
  // deux vérifications de jeton de rafraîchissement. Cinq copies de la même
  // option auraient fini par diverger — et une option de sécurité qui
  // diverge, c'est une faille à l'endroit qu'on a oublié.
  //
  // À comparer avec `connexionSociale.service.js`, qui épingle de son côté
  // `algorithms`, `issuer` ET `audience` pour les jetons Google et Apple :
  // le projet savait faire, cela n'avait simplement jamais été appliqué à ses
  // propres jetons.
  optionsVerification: { algorithms: ['HS256'] },
};

// Nombre maximal de sessions simultanées par compte. Au-delà, la plus
// ancienne est révoquée — un jeton volé ne survit donc pas indéfiniment à
// côté des sessions légitimes.
const refreshTokenConfig = {
  // Plafond de sessions ouvertes par compte (téléphones, comptes mémorisés,
  // navigateurs). Trop bas, il déconnecterait des appareils toujours utilisés.
  maxParUtilisateur: Math.max(Number(process.env.REFRESH_MAX_PAR_UTILISATEUR) || 20, 20),
  // 10 ans, a garder aligne sur JWT_REFRESH_EXPIRES_IN : la ligne en base ne
  // doit pas expirer avant le jeton qu'elle valide, sinon la session tombe
  // malgre un jeton encore signe.
  //
  // La revocation ne depend pas de cette duree : la double verification
  // (signature + presence en base) rend la deconnexion et la coupure d'un
  // appareil immediates, et le plafond de sessions revoque toujours la plus
  // ancienne.
  dureeJours: Number(process.env.REFRESH_DUREE_JOURS) || 3650,

  // INACTIVITÉ. La durée ci-dessus borne la vie d'un jeton ; celle-ci borne
  // le SILENCE entre deux usages. Une session ouverte il y a dix mois reste
  // valable tant qu'on s'en sert ; une semaine sans rien demander, et elle
  // se ferme.
  //
  // C'est une fenêtre GLISSANTE, pas un plafond : chaque renouvellement la
  // repousse. Quelqu'un qui ouvre l'application au moins une fois par
  // semaine n'est jamais coupé, puisqu'il renouvelle en chemin.
  //
  // Mise en œuvre : chaque rotation écrit une ligne neuve, donc l'âge de la
  // ligne courante EST le temps écoulé depuis le dernier usage. Rien à
  // ajouter en base, rien à écrire à chaque requête.
  inactiviteMaxMs: Math.max(
    Number(process.env.SESSION_INACTIVITE_MAX_MS) || 7 * 24 * 60 * 60 * 1000,
    60 * 1000,
  ),
};

// ─── Mots de passe ─────────────────────────────────────────────────────────
const bcryptConfig = { saltRounds: 12 };

const passwordPolicy = {
  minLength: 8,
  requireUppercase: true,
  requireNumber: true,
  requireSpecialChar: true,
};

// ─── Limitation de débit ───────────────────────────────────────────────────
// Désactivée hors production : un dashboard en développement fait beaucoup de
// requêtes, doublées par React StrictMode.
//
// Le garde-fou qui suit existe parce que toute la défense anti-brute-force
// tient à cette seule variable : sur un environnement de recette exposé où
// NODE_ENV n'est pas positionné, l'API tournerait sans aucune limite. On
// exige alors un aveu explicite.
const _limitesDesactivees = !EN_PRODUCTION;
if (_limitesDesactivees && process.env.EXPOSE_PUBLIQUEMENT === 'true') {
  refuserDemarrage(
    'Limitation de débit désactivée (NODE_ENV ≠ production) sur une instance '
    + 'déclarée publique. Positionnez NODE_ENV=production'
  );
}

const _sauterEnDev = () => _limitesDesactivees;

/**
 * Clé de comptage : l'utilisateur authentifié, sinon l'IP.
 *
 * Sans cette clé, plusieurs comptes derrière une même sortie internet — un
 * cybercafé, une boutique — se bloquent mutuellement.
 *
 * `ipKeyGenerator` normalise les adresses IPv6 sur leur préfixe /64 : sans
 * lui, un même abonné dispose de milliards d'adresses et contourne la limite
 * en changeant d'adresse à chaque requête.
 */
function cleParUtilisateur(req) {
  return req.user?.id ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`;
}

// ─── Politique « trop de tentatives » ─────────────────────────────────────
// Le serveur est la SEULE source de vérité. Les écrans (admin, vendeur,
// mobile) affichent son message ; ils ne tiennent pas de compteur à eux, sauf
// le gel court de l'écran administrateur, volontairement plus strict.
//
//   Limiteur               Clé                      Plafond     Compte
//   ─────────────────────  ───────────────────────  ──────────  ─────────────
//   global                 IP                       1000/15 min tout
//   connexion (compte)     IP + email/téléphone     10/15 min   échecs seuls
//   connexion (IP)         IP                       50/15 min   échecs seuls
//   envoi de code          adresse visée            5/15 min    tout
//   saisie de code         adresse visée            10/15 min   échecs seuls
//   par compte             utilisateur, sinon IP    120/min     tout
//   mutations sensibles    utilisateur, sinon IP    20/min      tout
//
// Ne compter que les échecs est la clé : un utilisateur qui se connecte, se
// déconnecte ou rafraîchit sa session ne consomme jamais son budget.

/** « Réessayez dans 4 minutes » d'après la fin réelle de la fenêtre. */
function messageAttente(prefixe) {
  return (req) => {
    const fin = req.rateLimit?.resetTime;
    const minutes = fin ? Math.max(1, Math.ceil((fin.getTime() - Date.now()) / 60000)) : 15;
    return {
      success: false,
      message: `${prefixe} Réessayez dans ${minutes} minute${minutes > 1 ? 's' : ''}.`,
    };
  };
}

/** Options communes à tous les limiteurs. */
const _base = {
  standardHeaders: true,
  legacyHeaders: false,
  skip: _sauterEnDev,
};

/**
 * Adresse email ou téléphone visé par la requête, normalisé.
 *
 * Le CORPS d'abord, puis l'URL. Cette fonction ne lisait que `req.body`,
 * alors que `GET /auth/verify-email` — le lien cliqué depuis l'e-mail —
 * porte son adresse et son code en paramètres. Toutes les tentatives faites
 * par cette route tombaient donc dans le seau « pas d'adresse », celui de
 * l'IP : exactement ce que la clé par adresse visée existe pour éviter,
 * puisqu'un attaquant fait tourner ses adresses IP.
 */
function _identifiantVise(req) {
  const b = req.body || {};
  const q = req.query || {};
  return String(
    b.email || b.identifiant || b.telephone
    || q.email || q.identifiant || q.telephone
    || ''
  ).toLowerCase().trim();
}

const rateLimitConfig = {
  ..._base,
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 1000,
  message: messageAttente('Trop de requêtes depuis cette connexion.'),
};

// Connexion, compte par compte. Compté par IP *et* identifiant : les erreurs
// faites sur un compte ne bloquent pas les autres comptes de la même box.
const authRateLimitConfig = {
  ..._base,
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX) || 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `login:${ipKeyGenerator(req.ip)}:${_identifiantVise(req)}`,
  message: messageAttente('Trop de mots de passe incorrects pour ce compte.'),
};

// Connexion, toutes adresses confondues : arrête un script qui essaie un mot
// de passe courant sur des milliers de comptes depuis la même IP. Assez haut
// pour qu'un cybercafé entier ne le touche jamais.
const loginIpRateLimitConfig = {
  ..._base,
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.LOGIN_IP_RATE_LIMIT_MAX) || 50,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `login-ip:${ipKeyGenerator(req.ip)}`,
  message: messageAttente('Trop de connexions échouées depuis cette connexion internet.'),
};

// Requêtes authentifiées : comptées par compte, pas par IP.
const userRateLimitConfig = {
  ..._base,
  windowMs: 60 * 1000,
  max: Number(process.env.USER_RATE_LIMIT_MAX) || 120,
  keyGenerator: cleParUtilisateur,
  message: { success: false, message: 'Trop de requêtes sur ce compte, patientez une minute.' },
};

// Mutations sensibles (création de commande, paiement, envoi en masse).
const mutationRateLimitConfig = {
  ..._base,
  windowMs: 60 * 1000,
  max: Number(process.env.MUTATION_RATE_LIMIT_MAX) || 20,
  keyGenerator: cleParUtilisateur,
  message: { success: false, message: 'Trop d\'opérations, patientez une minute.' },
};

// Envoi de code à usage unique : compté sur l'adresse VISÉE, pas sur l'IP de
// l'appelant. Sinon un attaquant qui fait tourner ses adresses IP pilonne la
// boîte mail d'une victime sans jamais déclencher la limite.
const otpRateLimitConfig = {
  ..._base,
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.OTP_RATE_LIMIT_MAX) || 5,
  keyGenerator: (req) => {
    const email = _identifiantVise(req);
    return email ? `otp:${email}` : `otp-ip:${ipKeyGenerator(req.ip)}`;
  },
  message: messageAttente('Trop de codes demandés pour cette adresse.'),
};

// Saisie d'un code reçu : budget séparé de l'envoi (avant, envoyer, se
// tromper une fois et renvoyer consommaient le même compteur de 5). Seuls
// les codes faux comptent ; chaque code a en plus sa propre limite d'essais
// côté service.
const otpVerificationRateLimitConfig = {
  ..._base,
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.OTP_VERIFICATION_RATE_LIMIT_MAX) || 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const email = _identifiantVise(req);
    return email ? `otp-verif:${email}` : `otp-verif-ip:${ipKeyGenerator(req.ip)}`;
  },
  message: messageAttente('Trop de codes incorrects pour cette adresse.'),
};

// ─── CORS ──────────────────────────────────────────────────────────────────
const _originesBrutes = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

if (EN_PRODUCTION) {
  if (_originesBrutes.length === 0) {
    refuserDemarrage('CORS_ORIGIN doit lister explicitement les origines autorisées en production');
  }
  if (_originesBrutes.includes('*')) {
    refuserDemarrage('CORS_ORIGIN ne peut pas valoir "*" en production');
  }
  const _local = _originesBrutes.find((o) => /localhost|127\.0\.0\.1/.test(o));
  if (_local) {
    refuserDemarrage(`CORS_ORIGIN contient une origine de développement (${_local}) en production`);
  }
}

const _originesAutorisees = _originesBrutes.length ? _originesBrutes : ['http://localhost:3000'];

/**
 * Les sites officiels SaamBiz (saambiz.com et ses sous-domaines en HTTPS :
 * www, app — espace vendeur —, admin…) sont toujours acceptés, même si
 * CORS_ORIGIN est absente ou incomplète sur l'hébergeur. Sans cela, une
 * variable oubliée sur Render bloquait toute l'inscription vendeur : la
 * liste des catégories ne se chargeait jamais sur app.saambiz.com.
 * Une adresse de domaine n'est pas un secret : elle peut vivre dans le code.
 */
const _estOrigineSaamBiz = (origine) =>
  /^https:\/\/([a-z0-9-]+\.)*saambiz\.com$/i.test(origine);

/**
 * Le back-office KODAFRIK (admin.kodafrik.com), pour la même raison et après
 * la même panne : il sert les administrations des trois SaaS et proxifie
 * cette API sous /api/saambiz/. La connexion unique vient donc de cette
 * origine-là, et un CORS_ORIGIN incomplet sur l'hébergeur y faisait échouer
 * toute connexion SaamBiz.
 *
 * Le symptôme ne désignait pas la cause : `origin()` rend une Error pour une
 * origine refusée, le middleware cors la transmet au gestionnaire d'erreurs,
 * et l'API répondait 500. Le portail, qui lit un 5xx comme « API injoignable »,
 * affichait l'espace « Indisponible pour le moment » — alors que la même
 * requête en curl, sans en-tête Origin, réussissait.
 */
const _estOrigineKodafrik = (origine) =>
  /^https:\/\/([a-z0-9-]+\.)*kodafrik\.com$/i.test(origine);

/** Une origine de la machine de développement, quel que soit son port. */
const _estOrigineLocale = (origine) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origine);

const corsConfig = {
  /**
   * En production, la liste `CORS_ORIGIN` fait loi — les gardes ci-dessus
   * refusent d'ailleurs le démarrage si elle est vide, jokerisée, ou remplie
   * d'adresses locales.
   *
   * En développement, toute origine locale est acceptée quel que soit son
   * port. Sans cela, Flutter Web est inutilisable : son serveur de débogage
   * tire un port au hasard à chaque lancement, et l'application échoue sur un
   * « XMLHttpRequest error » que rien n'explique — le navigateur masque le
   * refus CORS derrière une erreur réseau générique. Ajouter le port à la
   * main dans `.env` après chaque redémarrage ne tient pas.
   */
  origin(origine, retour) {
    // Pas d'origine : appel serveur à serveur, curl, ou application mobile
    // native. Un navigateur en envoie toujours une.
    if (!origine) return retour(null, true);
    if (_originesAutorisees.includes(origine)) return retour(null, true);
    if (_estOrigineSaamBiz(origine)) return retour(null, true);
    if (_estOrigineKodafrik(origine)) return retour(null, true);
    if (!EN_PRODUCTION && _estOrigineLocale(origine)) return retour(null, true);
    return retour(new Error(`Origine non autorisée : ${origine}`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
  credentials: true,
};

const cookieConfig = {
  httpOnly: true,
  secure: EN_PRODUCTION,
  sameSite: 'strict',
};

// Les plafonds d'envoi vivent dans leur propre module, sans effet de bord :
// le gestionnaire d'erreurs en a besoin pour annoncer le bon chiffre, et il
// doit pouvoir se charger sans qu'un serveur entier soit configuré.
const { uploadConfig } = require('./upload');

const cryptoConfig = {
  hashAlgorithm: 'sha256',
  encoding: 'hex',
};

/**
 * LE PAIEMENT EN LIGNE EST-IL OUVERT ?
 *
 * Wave et Orange Money ne sont pas encore intégrés. Tant que ce drapeau est
 * à `false`, toute commande se règle hors de l'application — en espèces à la
 * réception, ou par transfert direct à la boutique.
 *
 * UN SEUL ENDROIT À CHANGER le jour où l'intégration aboutit. Trois
 * comportements en dépendent :
 *   1. l'écran de commande grise « Wave ou Orange Money » et coche
 *      « À la réception » (l'application lit ce drapeau via /app/config) ;
 *   2. « Payer maintenant » ouvre une explication au lieu du choix de
 *      l'opérateur, sur les commandes déjà créées en « en ligne » ;
 *   3. le vendeur peut confirmer avoir été payé SUR TOUTE COMMANDE. Sans
 *      cela, une commande marquée « en ligne » et réglée de la main à la
 *      main restait « non payée » pour toujours : le serveur refusait la
 *      confirmation en expliquant que le paiement se ferait « tout seul ».
 */
const paiementEnLigneActif = String(process.env.PAIEMENT_EN_LIGNE_ACTIF || '')
  .trim()
  .toLowerCase() === 'true';

module.exports = {
  paiementEnLigneActif,
  jwtConfig,
  refreshTokenConfig,
  bcryptConfig,
  passwordPolicy,
  rateLimitConfig,
  authRateLimitConfig,
  loginIpRateLimitConfig,
  userRateLimitConfig,
  mutationRateLimitConfig,
  otpRateLimitConfig,
  otpVerificationRateLimitConfig,
  messageAttente,
  corsConfig,
  cookieConfig,
  uploadConfig,
  cryptoConfig,
};
