const crypto = require('crypto');

/**
 * Réserve une route au proxy du portail KODAFRIK.
 *
 * ── CE QUE ÇA FERME ──
 *
 * `POST /auth/localiser` répond « ce compte Admin existe / n'existe pas » SANS
 * authentification. En essayant des adresses une par une, n'importe qui peut
 * donc dresser la liste des administrateurs — c'est-à-dire la liste des
 * comptes qui valent la peine d'être attaqués. C'est exactement l'énumération
 * que le correctif M-01 ferme partout ailleurs (connexion et mot de passe
 * oublié répondent la même chose qu'un compte existe ou non) ; cette route-là
 * était restée ouverte, et sur les comptes les plus privilégiés.
 *
 * ── POURQUOI ON NE PEUT PAS SIMPLEMENT SUPPRIMER LA ROUTE ──
 *
 * Le portail KODAFRIK est une connexion unique sur trois SaaS. Il interroge
 * les trois pour ne présenter l'identifiant et le mot de passe QU'À ceux qui
 * connaissent le compte. Sans cela, chaque refus compterait un essai, et le
 * compte se verrouillerait au cinquième (LOGIN_MAX_TENTATIVES) — une connexion
 * parfaitement légitime finirait par bloquer la personne. La route est donc
 * utile ; ce qui ne va pas, c'est qu'elle réponde à tout le monde.
 *
 * ── POURQUOI LE SECRET VIT DANS NGINX, ET NON DANS LE PORTAIL ──
 *
 * Le portail est une application de navigateur (Vite/React) : tout ce qu'elle
 * embarque part chez le visiteur, un secret compris. En production
 * `VITE_API_SAAMBIZ` vaut `/api/saambiz/v1`, un chemin RELATIF : le navigateur
 * appelle le portail, et Nginx relaie vers cette API en ajoutant l'en-tête.
 * Nginx est un serveur — le navigateur ne voit jamais cette valeur. C'est la
 * seule place du système où ce secret en est un.
 *
 * ── SANS `PORTAIL_CLE`, AUCUNE EXIGENCE. CE N'EST PAS UN OUBLI. ──
 *
 * Tant que la variable n'est pas posée, cette garde laisse passer, exactement
 * comme avant. C'est ce qui permet de déployer les deux côtés DANS N'IMPORTE
 * QUEL ORDRE sans fenêtre de casse : Nginx peut envoyer l'en-tête avant que
 * l'API ne l'exige (elle l'ignore), et l'API peut être déployée avant que le
 * secret n'existe (elle n'exige rien). Le jour où la variable est posée des
 * deux côtés, la fermeture prend effet, sans redéploiement de code.
 *
 * Ne « durcissez » pas ceci en refus par défaut : l'API serait fermée au
 * portail avant que son secret ne soit en place, le portail retomberait sur
 * ses trois tentatives, et des comptes se verrouilleraient.
 *
 * ── POURQUOI 404 ET NON 403 ──
 *
 * Deux raisons, et la seconde est la plus importante.
 *
 * 1. Un inconnu n'apprend même pas que cette route existe.
 * 2. Le portail traite déjà `404` comme « cette API n'a pas l'endpoint » et
 *    retombe proprement sur le choix manuel de l'espace (son `api.js`, états
 *    `connu` / `inconnu` / `sans_endpoint` / `injoignable`). Un `403` tomberait
 *    dans `injoignable`, donc dans `indetermines` — et là le portail présente
 *    les identifiants à TOUTES les API, ce qui ramène précisément les
 *    verrouillages que cette route existe pour éviter. Un secret mal configuré
 *    doit dégrader vers le choix manuel, jamais vers le verrouillage.
 */

const NOM_ENTETE = 'x-portail-cle';

/** Empreinte, pour comparer deux valeurs de longueurs différentes sans fuite. */
function empreinte(valeur) {
  return crypto.createHash('sha256').update(String(valeur), 'utf8').digest();
}

/**
 * Comparaison à temps constant.
 *
 * On compare les EMPREINTES et non les valeurs : `timingSafeEqual` exige deux
 * tampons de même longueur et lève sinon, ce qui transformerait la longueur du
 * secret en oracle. Deux SHA-256 font toujours 32 octets.
 */
function memeValeur(fournie, attendue) {
  return crypto.timingSafeEqual(empreinte(fournie), empreinte(attendue));
}

function portailSeul(req, res, next) {
  const attendue = String(process.env.PORTAIL_CLE || '').trim();

  // Pas de secret configuré : rien n'est exigé. Voir l'explication ci-dessus.
  if (!attendue) return next();

  const brut = req.get(NOM_ENTETE);
  const fournie = typeof brut === 'string' ? brut.trim() : '';

  // L'en-tête absent et l'en-tête faux reçoivent la MÊME réponse : distinguer
  // les deux apprendrait à un inconnu qu'il existe un en-tête à deviner.
  // Le `try` couvre un cas que `timingSafeEqual` pourrait lever malgré les
  // empreintes de longueur fixe ; un refus est alors la bonne issue.
  let autorise = false;
  if (fournie) {
    try {
      autorise = memeValeur(fournie, attendue);
    } catch {
      autorise = false;
    }
  }

  if (autorise) return next();

  // Aucune trace de la valeur fournie, ni entière ni tronquée : un journal
  // d'erreurs finit par être lu, copié, et transmis.
  return res.status(404).json({
    success: false,
    message: 'Ressource introuvable.',
  });
}

module.exports = portailSeul;
