const StoryService = require('../services/stories/story.service');
const logger = require('../utils/logger');

/**
 * Ramasse les stories expirées : les lignes, puis les fichiers.
 *
 * ── CE TRAVAIL NE FAIT PAS DISPARAÎTRE LES STORIES ──
 *
 * C'est le point à ne pas confondre. Une story disparaît parce que sa date
 * `expireLe` est passée et que toutes les lectures filtrent dessus — à la
 * seconde près, sans que rien ne tourne. Ce travail n'est qu'un balai : il
 * libère des lignes et des octets.
 *
 * La conséquence pratique : s'il ne tourne pas pendant une semaine, aucun
 * acheteur ne voit la moindre story fantôme. Il reste seulement du ménage en
 * retard. C'est l'inverse d'un cron sur le chemin de lecture, où une panne du
 * cron laisserait des stories mortes à l'écran.
 *
 * Le lot de 500 est volontaire : après une longue panne, il vaut mieux
 * plusieurs passages d'un quart d'heure qu'une requête qui supprime des
 * dizaines de milliers de lignes d'un coup pendant les heures de vente.
 */
async function nettoyerStoriesExpirees() {
  const { supprimees } = await StoryService.nettoyerExpirees();
  if (supprimees > 0) {
    logger.info('job.stories', { supprimees });
  }
  return supprimees;
}

module.exports = nettoyerStoriesExpirees;
