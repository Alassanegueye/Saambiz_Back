const jwt = require('jsonwebtoken');
const { jwtConfig } = require('../config/security');

/**
 * Le jeton d'accès (JWT court).
 *
 * Deux claims facultatifs, indépendants l'un de l'autre :
 *
 *  - `ca` : le code d'accès de l'administrateur a été vérifié pour cette
 *    session — sans lui, `isAdmin` refuse les routes /admin ;
 *  - `sid` : la ligne de rafraîchissement dont ce jeton d'accès est issu,
 *    c'est-à-dire DE QUELLE SESSION vient une requête. Sans elle, « fermer
 *    toutes les autres sessions » ne sait pas laquelle épargner, et
 *    `changerMotDePasse` ne révoque rien plutôt que de déconnecter le parc
 *    déjà publié (voir `auth.middleware.js` et `revoquerAutres`).
 *
 * `sid` est omis quand il est absent, et non posé à `null` : un jeton sans
 * session identifiée et un jeton qui en déclare une vide se liraient
 * autrement pareil, et les chemins qui s'en servent traitent déjà l'absence
 * comme « session inconnue ».
 */
function jetonAcces(utilisateur, { codeAcces = false, sid = null } = {}) {
  return jwt.sign({
    id: utilisateur.id,
    nom: utilisateur.nom,
    prenom: utilisateur.prenom,
    email: utilisateur.email,
    role: utilisateur.role,
    ...(codeAcces ? { ca: true } : {}),
    ...(sid ? { sid } : {}),
  }, jwtConfig.secret, { expiresIn: jwtConfig.expiresIn });
}

module.exports = { jetonAcces };
