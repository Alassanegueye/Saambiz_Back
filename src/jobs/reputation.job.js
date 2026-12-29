// jobs/reputation.job.js
//
// Recalcule la réputation de toutes les boutiques : score de fiabilité et
// badge « Top Vendeur ».
//
// ── CE TRAVAIL NE DÉCIDE RIEN QU'IL N'AIT MESURÉ ──
//
// Il ne distribue pas de badges : il applique des seuils publics à des
// chiffres que la base porte déjà (commandes, historique, messages, avis).
// Un vendeur qui conteste son score peut être confronté aux mêmes lignes —
// `historique_commande` est immuable, c'est ce qui rend la mesure
// opposable.
//
// ── POURQUOI UNE FOIS PAR NUIT SUFFIT ──
//
// Les mesures portent sur 90 jours glissants : elles ne bougent pas d'une
// heure à l'autre. Passer plus souvent coûterait quatre agrégations sur
// toute la base pour changer un score d'un dixième de point.
//
// À l'inverse, un badge perdu ou gagné met donc jusqu'à une nuit à
// apparaître. C'est assumé : un badge qui clignote au rythme des commandes
// ne serait plus un repère pour l'acheteur.
const ReputationService = require('../services/reputation/reputation.service');
const logger = require('../utils/logger');

module.exports = async function recalculerReputations() {
  const debut = Date.now();
  const { boutiques, badges } = await ReputationService.recalculerTout();

  // Toujours journalisé, même à zéro badge : c'est la trace qui permet de
  // répondre à « depuis quand mon badge a-t-il disparu ? ». Une passe muette
  // laisserait croire que le travail ne tourne plus.
  logger.info('job.reputation', {
    boutiques,
    badges,
    dureeMs: Date.now() - debut,
  });

  return { boutiques, badges };
};
