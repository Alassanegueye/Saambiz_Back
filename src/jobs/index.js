const cron = require('node-cron');
const expireAbonnements = require('./abonnement.job');
const cleanExpiredTokens = require('./cleanBlacklist.job');
const expirerPromotions = require('./promotion.job');
const purgerRefreshTokens = require('./purgeRefreshTokens.job');
const relancerPaniersAbandonnes = require('./panierAbandonne.job');
const rappelerProduitsHorsLigne = require('./produitsHorsLigne.job');
const rappelerFinPromotions = require('./finPromotion.job');
const nettoyerStoriesExpirees = require('./stories.job');
const recalculerReputations = require('./reputation.job');
const logger = require('../utils/logger');

function startJobs() {
  // Vérification abonnements — tous les jours à 00:00
  cron.schedule('0 0 * * *', async () => {
    try {
      logger.info('job.abonnement démarré');
      await expireAbonnements();
    } catch (err) {
      logger.error('job.abonnement erreur', { message: err.message });
    }
  });

  // Expiration des promotions — tous les jours à 00:05
  cron.schedule('5 0 * * *', async () => {
    try {
      await expirerPromotions();
    } catch (err) {
      logger.error('job.promotion erreur', { message: err.message });
    }
  });

  // Nettoyage de la blacklist toutes les 15 minutes
  // Réduit la taille de la table entre deux passes et améliore les perfs du check auth
  cron.schedule('*/15 * * * *', async () => {
    try {
      await cleanExpiredTokens();
    } catch (err) {
      logger.error('job.cleanBlacklist erreur', { message: err.message });
    }
  });

  // Purge des sessions expirées — toutes les heures. Moins urgent que la
  // liste noire : ces lignes ne sont lues qu'au rafraîchissement.
  cron.schedule('20 * * * *', async () => {
    try {
      await purgerRefreshTokens();
    } catch (err) {
      logger.error('job.purgeRefreshTokens erreur', { message: err.message });
    }
  });

  // Relance des paniers abandonnés — toutes les heures, à la demie.
  //
  // Horaire et non quotidien : un panier laissé le matin mérite un rappel le
  // jour même, pas le lendemain. Le travail décide lui-même s'il est une
  // heure convenable pour déranger quelqu'un (voir panierAbandonne.job).
  cron.schedule('30 * * * *', async () => {
    try {
      await relancerPaniersAbandonnes();
    } catch (err) {
      logger.error('job.panierAbandonne erreur', { message: err.message });
    }
  });

  // Rappel des produits laissés hors ligne — tous les jours à 08h00.
  //
  // Le Sénégal est à UTC+0 : l'heure du serveur est l'heure du vendeur, sans
  // conversion (même remarque que pour les paniers). Huit heures, c'est le
  // début de la journée de vente — le moment où remettre un produit en ligne
  // sert encore à quelque chose, et pas le soir où on referme la boutique.
  cron.schedule('0 8 * * *', async () => {
    try {
      await rappelerProduitsHorsLigne();
    } catch (err) {
      logger.error('job.produitsHorsLigne erreur', { message: err.message });
    }
  });

  // Rappel des promotions qui se terminent — tous les jours à 09h00.
  //
  // NEUF HEURES, PAS HUIT. Le créneau de 8h appartient déjà aux produits hors
  // ligne : deux notifications dans la même minute, et le vendeur coupe les
  // notifications de l'application — celles des nouvelles commandes avec.
  //
  // Après minuit cinq, donc après `expirerPromotions` : une promotion qui
  // vient d'expirer cette nuit est déjà désactivée quand ce travail passe, et
  // ne sera donc pas annoncée comme « se termine bientôt ».
  cron.schedule('0 9 * * *', async () => {
    try {
      await rappelerFinPromotions();
    } catch (err) {
      logger.error('job.finPromotion erreur', { message: err.message });
    }
  });

  // Ménage des stories expirées — toutes les 30 minutes.
  //
  // Fréquent et sans danger : ce travail ne décide rien, il ramasse. Les
  // lectures écartent déjà une story expirée à la seconde près (voir
  // stories.job) — passer souvent évite seulement que les fichiers
  // s'accumulent sur le stockage entre deux passages.
  //
  // MINUTES 10 ET 40, ET PAS 0 ET 30. Tous les créneaux ronds sont déjà
  // occupés : 0/15/30/45 par la liste noire, 20 par les sessions, 30 par les
  // paniers abandonnés. Deux requêtes lourdes dans la même minute ne servent
  // personne — surtout celle-ci, qui supprime jusqu'à 500 lignes et autant de
  // fichiers.
  cron.schedule('10,40 * * * *', async () => {
    try {
      await nettoyerStoriesExpirees();
    } catch (err) {
      logger.error('job.stories erreur', { message: err.message });
    }
  });

  // Réputation des boutiques — toutes les nuits à 03h50.
  //
  // TROIS HEURES CINQUANTE, choisi pour ne rien croiser : c'est la passe la
  // plus lourde de toutes (quatre agrégations sur commande, historique,
  // message et avis), et les minutes rondes sont prises — 45 par la liste
  // noire, 40 par les stories, 30 par les paniers, 20 par les sessions.
  //
  // En pleine nuit parce que personne n'attend ce calcul : un score de
  // fiabilité sur 90 jours ne change pas entre 3 h et 8 h du matin.
  cron.schedule('50 3 * * *', async () => {
    try {
      await recalculerReputations();
    } catch (err) {
      logger.error('job.reputation erreur', { message: err.message });
    }
  });

  logger.info('Cron jobs démarrés (abonnements: 00h00 | promotions: 00h05 | blacklist: 15 min | sessions: horaire | paniers: horaire | réputation: 03h50 | produits hors ligne: 08h00 | fin de promos: 09h00 | stories: 30 min)');
}

module.exports = startJobs;
