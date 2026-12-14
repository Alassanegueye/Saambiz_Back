/**
 * D'où vient un appel : l'application mobile SaamBiz, ou autre chose — le
 * portail d'administration, un outil, un script.
 *
 * Sert à la connexion. L'application n'ouvre que deux espaces, celui de
 * l'acheteur et celui du vendeur ; un compte d'administration n'y a aucun
 * écran. Jusqu'ici le serveur lui livrait pourtant des jetons valides, et
 * c'est l'application qui affichait « ce type de compte ne peut pas se
 * connecter » — après coup, une session d'administration déjà ouverte et ses
 * jetons déjà écrits sur le téléphone. Le refus se décide maintenant ici,
 * avant qu'aucun jeton ne soit émis.
 *
 * CE QUE CET EN-TÊTE N'EST PAS : une preuve. Il se falsifie en une ligne de
 * curl. Il dit « voici le client qui appelle », pas « voici qui je suis » —
 * ce que le serveur refuse ici, c'est d'ouvrir une session d'administration
 * à un client qui se présente comme l'application. Les droits, eux, restent
 * contrôlés route par route (voir requirePermission et le code d'accès).
 */
const { ROLES_ADMIN } = require('../config/codeAcces');

/** Les rôles pour lesquels l'application mobile a un écran. */
const ROLES_APPLICATION = Object.freeze(['Acheteur', 'Client', 'Vendeur']);

/**
 * `X-Client: mobile` est posé par l'application sur toutes ses requêtes.
 *
 * `X-App-Version` est accepté en second : les versions déjà installées sur
 * les téléphones ne connaissent pas encore `X-Client`, mais toutes envoient
 * leur version, qu'aucun navigateur n'émet de lui-même. Sans cette
 * tolérance, la protection n'aurait servi qu'aux téléphones mis à jour.
 */
function estAppelApplicationMobile(req) {
  if (!req || typeof req.get !== 'function') return false;
  const client = String(req.get('x-client') || '').trim().toLowerCase();
  if (client === 'mobile') return true;
  return String(req.get('x-app-version') || '').trim().length > 0;
}

/**
 * La raison de refuser ce rôle dans l'application, ou `null` s'il y a sa
 * place. La phrase est écrite ici : c'est le serveur qui refuse, c'est à lui
 * de dire pourquoi et où aller.
 */
function refusDeRoleDansApplication(role) {
  const r = String(role || '').trim();
  if (ROLES_APPLICATION.some((autorise) => autorise.toLowerCase() === r.toLowerCase())) {
    return null;
  }
  if (ROLES_ADMIN.includes(r)) {
    return "Ce compte d'administration ne se connecte pas depuis l'application SaamBiz. Ouvrez le portail d'administration depuis un navigateur.";
  }
  return "Ce type de compte ne peut pas se connecter depuis l'application SaamBiz.";
}

module.exports = {
  estAppelApplicationMobile,
  refusDeRoleDansApplication,
  ROLES_APPLICATION,
};
