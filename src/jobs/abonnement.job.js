const { Abonnement, Utilisateur } = require('../models');
const { Op } = require('sequelize');
const { sendAbonnementExpiration } = require('../services/resend.service');
const NotificationService = require('../services/notifications/notification.service');
const logger = require('../utils/logger');
const echecIgnore = require('../utils/echecIgnore');

async function expireAbonnements() {
  const maintenant = new Date();

  // 1. Expirer abonnements
  //
  // Lus AVANT la mise à jour, pour savoir qui prévenir : un `update` en masse
  // ne rend que le nombre de lignes touchées. Le vendeur recevait un rappel à
  // sept jours, un autre à trois, puis plus rien — il découvrait que sa
  // boutique était bloquée en essayant de vendre, sans comprendre pourquoi.
  const expires = await Abonnement.findAll({
    where: { dateFin: { [Op.lt]: maintenant }, statut: 'actif' },
    include: [{ model: Utilisateur, as: 'utilisateur', attributes: ['id', 'role'] }],
  });

  await Abonnement.update(
    { statut: 'expire' },
    {
      where: {
        dateFin: { [Op.lt]: maintenant },
        statut: 'actif'
      }
    }
  );

  for (const abo of expires) {
    const u = abo.utilisateur;
    if (!u || u.role !== 'Vendeur') continue;
    NotificationService.creerNotification({
      utilisateurId: u.id,
      titre: 'Abonnement expiré',
      message: 'Votre abonnement a pris fin. Renouvelez-le pour remettre votre boutique en vente.',
      type: 'abonnement',
      data: { abonnementId: abo.id },
    }).catch(echecIgnore('notification abonnement expiré'));
  }

  // Ce job ne touche pas au statut des comptes. L'abonnement est exigé route
  // par route par finAbonnement.middleware (403 « abonnement expiré ») ;
  // désactiver le compte bloquerait la connexion elle-même, et un vendeur
  // dont l'abonnement vient d'expirer ne pourrait plus se connecter pour le
  // renouveler.
  //
  // Un compte ne passe à 'inactif' que sur geste explicite : admin.service
  // (suspension par un administrateur) ou account.service (désactivation par
  // son propriétaire).

  // 2. Envoyer rappels d'expiration (7j et 3j avant)
  //
  // Coupables depuis le .env du serveur, et eux SEULS : la partie 1 ci-dessus
  // continue de tourner. Pendant la phase de test, les vendeurs sont des
  // testeurs sur un essai gratuit, et leur écrire « Renouvelez votre
  // abonnement pour continuer à vendre » n'a aucun sens.
  if (rappelsActifs()) {
    await envoyerRappelsExpiration(new Date());
  } else {
    logger.info('[abonnement] rappels 7j/3j désactivés (RAPPELS_ABONNEMENT=false)');
  }

  logger.info('Job abonnement exécuté');
}

/**
 * L'interrupteur des rappels, lu dans l'environnement À CHAQUE PASSAGE.
 *
 * Pas une constante de module : figée au chargement, elle obligerait à
 * redémarrer pour un changement que l'on croit pris en compte — et sur le VPS
 * c'est justement le genre de doute qu'on ne peut pas lever à distance.
 *
 * ── POURQUOI « ON » EN CAS DE DOUTE ──
 *
 * Variable absente ou valeur non reconnue : on envoie. Les deux erreurs n'ont
 * pas le même prix. Un rappel de trop pendant la phase de test se corrige en
 * une ligne de .env. Un interrupteur qui coupe les rappels en production
 * parce que quelqu'un a écrit « fasle » fait fermer des boutiques sans que
 * leur propriétaire ait été prévenu, et personne ne s'en aperçoit avant les
 * appels au support. D'où l'avertissement : la faute de frappe doit se VOIR.
 */
function rappelsActifs() {
  const brut = process.env.RAPPELS_ABONNEMENT;
  const reglage = String(brut ?? 'true').trim().toLowerCase();
  if (reglage !== 'true' && reglage !== 'false') {
    logger.warn(
      `[abonnement] RAPPELS_ABONNEMENT="${brut}" non reconnu — rappels envoyés. `
      + 'Valeurs attendues : true ou false.',
    );
    return true;
  }
  return reglage === 'true';
}

/** Les rappels à 7 jours puis à 3 jours de l'échéance. */
async function envoyerRappelsExpiration(now) {
  for (const jours of [7, 3]) {
    const cible = new Date(now);
    cible.setDate(cible.getDate() + jours);
    const debut = new Date(cible.setHours(0, 0, 0, 0));
    const fin   = new Date(cible.setHours(23, 59, 59, 999));

    const abonnementsProches = await Abonnement.findAll({
      where: {
        statut: 'actif',
        dateFin: { [Op.between]: [debut, fin] }
      },
      include: [{ model: Utilisateur, as: 'utilisateur', attributes: ['id', 'nom', 'prenom', 'email', 'role'] }]
    });

    for (const abo of abonnementsProches) {
      const u = abo.utilisateur;
      if (!u || u.role !== 'Vendeur') continue;

      // LES DEUX CANAUX, VOLONTAIREMENT. Un abonnement qui expire coûte sa
      // boutique au vendeur : c'est le seul rappel qu'on ne veut pas voir
      // manqué parce qu'un téléphone était éteint ce jour-là, ou parce que
      // les notifications avaient été refusées à l'installation.
      sendAbonnementExpiration({
        to: u.email,
        nom: `${u.prenom} ${u.nom}`,
        dateFin: abo.dateFin,
        joursRestants: jours
      }).catch(echecIgnore('e-mail abonnement bientôt expiré'));

      // `creerNotification` plutôt qu'un push direct : elle pose aussi la
      // ligne dans le centre de notifications, donc le compteur de non-lus
      // bouge et le vendeur retrouve le rappel en ouvrant l'application. Le
      // push seul afficherait une bannière qui ne laisse aucune trace.
      //
      // `type: 'abonnement'` et `abonnementId` ne sont pas décoratifs : c'est
      // ce que le téléphone lit pour ouvrir « Mon abonnement » quand on touche
      // la notification. Un type inconnu de l'application ferait retomber le
      // toucher sur la messagerie.
      NotificationService.creerNotification({
        utilisateurId: u.id,
        titre: `⏰ Abonnement expire dans ${jours} jour${jours > 1 ? 's' : ''}`,
        message: 'Renouvelez votre abonnement pour continuer à vendre.',
        type: 'abonnement',
        data: { abonnementId: abo.id, joursRestants: String(jours) },
      }).catch(echecIgnore('notification abonnement bientôt expiré'));
    }
  }
}

module.exports = expireAbonnements;
module.exports.rappelsActifs = rappelsActifs;