/**
 * Le compte est-il encore ouvert ?
 *
 * Posé après `auth.middleware`, qui a déjà chargé l'utilisateur : ce
 * middleware ne fait aucune requête, il lit `req.user`.
 *
 * ── UNE VALEUR ABSENTE N'EST PAS UNE SUSPENSION ──
 *
 * Le modèle déclare `statut: ENUM('actif','inactif')` avec `defaultValue:
 * 'actif'`. La colonne n'acceptait pas `allowNull: false` jusqu'ici, donc des
 * lignes à NULL sont possibles sur une base qui a vécu.
 *
 * Ce middleware testait « tout ce qui n'est pas `'actif'` ». Il aurait donc
 * refusé un compte dont le statut est simplement absent — et depuis qu'il est
 * posé sur le routeur `acheteurs`, « refusé » veut dire le CATALOGUE ENTIER :
 * liste des produits, liste des boutiques, fiche produit, boutiques proches.
 * Une valeur manquante aurait rendu l'application inutilisable pour cette
 * personne, sans que rien n'explique pourquoi.
 *
 * On refuse donc `'inactif'`, explicitement, et on laisse passer l'absence.
 * C'est la convention que `src/utils/formatUser.js` applique déjà, avec le
 * même raisonnement écrit noir sur blanc : « le défaut du modèle est actif,
 * une valeur absente ne doit pas se lire comme une suspension ». Le risque
 * disparaît sans dépendre de l'état réel de la base.
 *
 * ── UN CODE APPLICATIF, PAS UN TEXTE À RECONNAÎTRE ──
 *
 * Le refus porte un `code` stable. Sans lui, un client qui veut distinguer
 * « compte suspendu » de « compte supprimé » doit lire le MESSAGE, et une
 * reformulation côté serveur casse son aiguillage. Un compte supprimé par son
 * titulaire n'a pas à être envoyé « contacter le support » : son compte
 * n'existe plus, il doit en ouvrir un autre.
 */
const checkActiveUser = (req, res, next) => {
  // Vérifier que l'utilisateur a été ajouté par auth middleware
  if (!req.user) {
    return res.status(401).json({
      success: false,
      code: 'NON_AUTHENTIFIE',
      message: 'Utilisateur non authentifié',
    });
  }

  // Compte fermé par son titulaire : `deleteAccount` pose aussi
  // `statut: 'inactif'`, mais on ne fait pas dépendre ce refus d'un second
  // champ resté cohérent.
  if (req.user.compteSupprime === true) {
    return res.status(403).json({
      success: false,
      code: 'COMPTE_SUPPRIME',
      message: 'Ce compte a été supprimé.',
      statut: req.user.statut ?? null,
    });
  }

  // Suspendu par l'administration. Explicitement `'inactif'` : voir plus haut.
  if (req.user.statut === 'inactif') {
    return res.status(403).json({
      success: false,
      code: 'COMPTE_DESACTIVE',
      message: 'Votre compte est désactivé. Veuillez contacter le support ou réactiver votre compte.',
      statut: req.user.statut,
    });
  }

  // Passer au prochain middleware ou route
  next();
};

module.exports = checkActiveUser;
