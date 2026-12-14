/**
 * Le bandeau affiché par l'application juste après une connexion réussie :
 * son titre ET sa phrase sont composés ici, puis voyagent dans la réponse de
 * `/auth/login` et `/auth/social`.
 *
 * L'application écrivait cette phrase elle-même (« Bienvenue Balla ! »), en
 * dur dans l'écran de connexion. Deux choses clochaient. L'écran ne sait pas
 * tout ce qu'il faudrait dire : le rôle, le nom de la boutique et le fait que
 * ce soit la toute première connexion sont des données du compte, pas de
 * l'écran. Et retoucher une formulation imposait de publier une nouvelle
 * version de l'application, puis d'attendre que chaque téléphone la prenne —
 * alors que le serveur, lui, se déploie une fois pour tout le monde.
 *
 * La phrase annonce ce qui attend la personne de l'autre côté — son panier,
 * ses commandes, sa boutique — plutôt que de constater que la connexion a
 * marché : le titre le dit déjà.
 */

const TITRE_ACCUEIL = 'Connexion réussie';

/**
 * @param {object} donnees
 * @param {string} [donnees.prenom]            prénom du compte, s'il est connu
 * @param {string} [donnees.role]              'Acheteur', 'Vendeur', 'Admin'…
 * @param {string} [donnees.boutique]          nom de la boutique d'un vendeur
 * @param {boolean} [donnees.premiereConnexion] aucune connexion avant celle-ci
 * @returns {{ titre: string, message: string }}
 */
function messageAccueil({ prenom, role, boutique, premiereConnexion = false } = {}) {
  const prenomNet = String(prenom || '').trim();
  const nomBoutique = String(boutique || '').trim();
  const roleNet = String(role || '').trim().toLowerCase();

  // Une toute première connexion ne peut rien promettre : ni panier, ni
  // commandes, ni produits. Lui servir « vos commandes vous suivent ici »
  // sonnerait faux le seul jour où la phrase est lue attentivement.
  let salutation = premiereConnexion ? 'Bienvenue' : 'Bonjour';
  let corps;

  if (premiereConnexion) {
    corps = 'votre compte est prêt.';
  } else if (roleNet === 'vendeur') {
    // Le nom de la boutique est ce qu'un vendeur reconnaît en premier — il
    // en tient parfois plusieurs, et c'est la sienne qu'il veut voir nommée.
    corps = nomBoutique
      ? `vos produits et vos commandes vous attendent dans « ${nomBoutique} ».`
      : 'vos produits et vos commandes vous attendent dans votre boutique.';
  } else if (roleNet === 'admin' || roleNet === 'superadmin') {
    // Ni panier ni favoris de ce côté : ces comptes entrent par le portail.
    corps = "votre espace d'administration est ouvert.";
  } else {
    corps = 'vos favoris, votre panier et vos commandes vous suivent ici.';
  }

  // Sans prénom (compte créé sans, identité sociale incomplète), la phrase
  // reste droite : « Bonjour, vos favoris… ».
  const message = prenomNet
    ? `${salutation} ${prenomNet}, ${corps}`
    : `${salutation}, ${corps}`;

  return { titre: TITRE_ACCUEIL, message };
}

module.exports = { messageAccueil, TITRE_ACCUEIL };
