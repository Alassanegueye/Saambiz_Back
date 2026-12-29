const { Op } = require('sequelize');
const { Promotion, Produit, Boutique, Utilisateur } = require('../models');
const NotificationService = require('../services/notifications/notification.service');
const logger = require('../utils/logger');

/**
 * Prévient le vendeur qu'une promotion se termine bientôt.
 *
 * ── CE QUE CE TRAVAIL RÉPARE ──
 *
 * Une promotion s'arrête toute seule. À minuit cinq, `promotion.job.js` la
 * désactive et retire le prix barré du produit. Personne n'en informe le
 * vendeur : il découvre au mieux que sa campagne est finie en rouvrant son
 * écran, au pire jamais. Une offre qui marchait s'éteint donc sans que celui
 * qui l'a montée ait eu l'occasion de la prolonger.
 *
 * Le rappel part un jour avant, quand prolonger coûte un geste et que la
 * promotion est encore visible des clients.
 *
 * ── LES GARDE-FOUS ──
 *
 *  1. **Une seule fois par promotion** — `rappelFinLe`. Sans cette trace, le
 *     passage quotidien renverrait le même message chaque matin : une
 *     promotion qui expire demain expire encore demain au passage suivant.
 *     C'est le défaut qui ferait couper les notifications, et le vendeur qui
 *     coupe celles-ci coupe aussi « nouvelle commande ».
 *
 *     La trace est remise à `null` dès que `dateFin` bouge
 *     (`promotion.service.js`) : repoussée d'une semaine, la promotion sera
 *     de nouveau signalée la veille de sa nouvelle échéance.
 *
 *  2. **Un message par vendeur, pas par promotion** — une campagne lancée sur
 *     douze produits finit douze fois le même jour. Douze notifications
 *     d'affilée, c'est une application qu'on désinstalle.
 *
 *  3. **Boutique en pause ou compte suspendu** — rien à prolonger, personne à
 *     déranger.
 *
 *  4. **Déjà expirée, on se tait** — `dateFin` doit être dans le FUTUR. Une
 *     promotion finie hier n'est plus une alerte, c'est un constat ; et le
 *     vendeur la retrouve de toute façon dans sa liste.
 *
 * Le rappel ouvre « Mes promotions » sur le filtre « bientôt finies ».
 *
 * ── UN PIÈGE À NE PAS REFAIRE ──
 *
 * Les données jointes ne portent **aucun `boutiqueId`**, alors que les autres
 * notifications de type `promotion` en portent un. Côté application,
 * `destination_notification.dart` lit `boutiqueId` AVANT `ecran` : un
 * identifiant de boutique ici enverrait le vendeur sur sa vitrine publique au
 * lieu de ses promotions, et le bouton « changer la date » resterait
 * introuvable.
 */

const HEURE = 60 * 60 * 1000;

/** On prévient quand il reste moins que ça. Un jour, par défaut. */
const PREAVIS_HEURES = Number(process.env.PROMO_FIN_PREAVIS_HEURES || 24);

/**
 * Plafond par passage : une panne d'envoi ne doit pas se propager à toute la
 * base en une nuit. Compté en PROMOTIONS, c'est la requête qu'il borne.
 */
const MAX_PROMOTIONS = Number(process.env.PROMO_FIN_LOT || 500);

/**
 * L'interrupteur, lu dans l'environnement À CHAQUE PASSAGE (même raison que
 * `RAPPELS_ABONNEMENT` : figé au chargement, il obligerait à redémarrer pour
 * un changement qu'on croit pris en compte). Absent ou illisible : on envoie,
 * et la faute de frappe se voit dans le journal.
 */
function rappelsActifs() {
  const brut = process.env.RAPPELS_FIN_PROMOTION;
  const reglage = String(brut ?? 'true').trim().toLowerCase();
  if (reglage !== 'true' && reglage !== 'false') {
    logger.warn(
      `[promos] RAPPELS_FIN_PROMOTION="${brut}" non reconnu — rappels envoyés. `
      + 'Valeurs attendues : true ou false.',
    );
    return true;
  }
  return reglage === 'true';
}

/** « 1 autre promotion » → « 2 autres promotions », chaque mot accordé. */
const pluriel = (n, phrase) => `${n} ${n > 1
  ? phrase.split(' ').map((mot) => `${mot}s`).join(' ')
  : phrase}`;

/**
 * « se termine dans 5 heures », « se termine demain ».
 *
 * Les heures tant qu'il en reste assez pour agir dans la journée, « demain »
 * au-delà : « se termine dans 23 heures » oblige le vendeur à compter, alors
 * que ce qu'il veut savoir c'est s'il a le temps.
 */
function echeance(dateFin, maintenant) {
  const heures = Math.round((new Date(dateFin) - maintenant) / HEURE);
  if (heures <= 1) return 'se termine dans moins d’une heure';
  if (heures < 20) return `se termine dans ${pluriel(heures, 'heure')}`;
  return 'se termine demain';
}

/**
 * Le message, écrit à partir de ce qui se termine vraiment.
 *
 * @param {Array} promos les promotions de CE vendeur, la plus pressée en tête
 * @param {Date} maintenant
 */
function composer(promos, maintenant = new Date()) {
  const premiere = promos[0];
  const autres = promos.length - 1;
  const nom = String(premiere.produitNom || premiere.titre || 'Votre promotion').slice(0, 60);
  const image = premiere.produitImage || undefined;

  if (autres === 0) {
    return {
      titre: `« ${nom} » : la promo ${echeance(premiere.dateFin, maintenant)}`,
      message: 'Prolongez-la en changeant sa date de fin, ou laissez-la se terminer.',
      image,
    };
  }

  return {
    titre: `${promos.length} promotions se terminent bientôt`,
    message: `« ${nom} » et ${pluriel(autres, 'autre promotion')} arrivent à `
      + 'échéance. Prolongez celles que vous voulez garder.',
    image,
  };
}

/**
 * Un passage. Rendu testable comme `produitsHorsLigne` : il ne lit l'heure que
 * par son argument, et rend un compte-rendu plutôt que d'écrire seulement
 * dans le journal.
 */
async function rappelerFinPromotions(maintenant = new Date()) {
  if (!rappelsActifs()) {
    logger.info('[promos] rappels de fin désactivés (RAPPELS_FIN_PROMOTION=false)');
    return { examinees: 0, rappels: 0, promotions: 0, raison: 'desactive' };
  }

  const limite = new Date(maintenant.getTime() + PREAVIS_HEURES * HEURE);

  const promotions = await Promotion.findAll({
    where: {
      active: true,
      rappelFinLe: null,
      // Strictement après maintenant : une promotion déjà expirée n'est plus
      // une alerte. Et au plus tard dans le préavis.
      dateFin: { [Op.gt]: maintenant, [Op.lte]: limite },
    },
    attributes: ['id', 'titre', 'dateFin', 'vendeurId', 'produitId'],
    include: [{
      model: Produit,
      attributes: ['id', 'nom', 'image'],
      // `required: false` : une promotion dont le produit a été supprimé ne
      // doit pas disparaître silencieusement du lot — elle sera marquée comme
      // signalée, sinon elle resterait éligible pour toujours.
      required: false,
    }],
    // La plus pressée d'abord : c'est elle que la notification nommera.
    order: [['dateFin', 'ASC']],
    limit: MAX_PROMOTIONS,
  });

  if (!promotions.length) return { examinees: 0, rappels: 0, promotions: 0 };

  const parVendeur = new Map();
  for (const promo of promotions) {
    const produit = promo.Produit || promo.produit || null;
    const plat = {
      id: promo.id,
      titre: promo.titre,
      dateFin: promo.dateFin,
      vendeurId: promo.vendeurId,
      produitNom: produit?.nom || null,
      produitImage: produit?.image || null,
    };
    if (!parVendeur.has(promo.vendeurId)) parVendeur.set(promo.vendeurId, []);
    parVendeur.get(promo.vendeurId).push(plat);
  }

  const vendeurIds = [...parVendeur.keys()];
  const [comptes, boutiques] = await Promise.all([
    Utilisateur.findAll({
      where: { id: { [Op.in]: vendeurIds }, statut: 'actif', compteSupprime: false },
      attributes: ['id'],
    }),
    Boutique.findAll({
      where: { vendeurId: { [Op.in]: vendeurIds } },
      attributes: ['vendeurId', 'statut', 'enPause', 'logo'],
    }),
  ]);
  const actifs = new Set(comptes.map((u) => u.id));
  const boutiqueDe = new Map(boutiques.map((b) => [b.vendeurId, b]));

  let rappels = 0;
  let signalees = 0;
  for (const [vendeurId, lot] of parVendeur) {
    if (!actifs.has(vendeurId)) continue;

    const boutique = boutiqueDe.get(vendeurId);
    if (!boutique || boutique.statut !== 'actif' || boutique.enPause) continue;

    const { titre, message, image } = composer(lot, maintenant);
    try {
      await NotificationService.notifierUtilisateurs(
        [vendeurId], titre, message, 'promotion',
        {
          // PAS de `boutiqueId` ici : voir l'en-tête du fichier.
          ecran: 'mes_promotions',
          filtre: 'bientot_finies',
          pourVendeur: true,
          nombre: lot.length,
        },
        { image: image || boutique.logo || undefined },
      );

      // La trace est écrite APRÈS l'envoi : si la notification échoue, les
      // promotions restent éligibles au prochain passage. L'inverse perdrait
      // le rappel en silence.
      await Promotion.update(
        { rappelFinLe: maintenant },
        { where: { id: { [Op.in]: lot.map((p) => p.id) } } },
      );
      rappels += 1;
      signalees += lot.length;
    } catch (err) {
      logger.warn('[promos] rappel de fin impossible', {
        vendeurId, message: err.message,
      });
    }
  }

  if (rappels) {
    logger.info(`[promos] ${rappels} vendeur(s) prévenu(s) pour ${signalees} promotion(s) qui se terminent`);
  }
  return { examinees: promotions.length, rappels, promotions: signalees };
}

module.exports = rappelerFinPromotions;
module.exports.composer = composer;
module.exports.echeance = echeance;
module.exports.rappelsActifs = rappelsActifs;
module.exports.reglages = { PREAVIS_HEURES, MAX_PROMOTIONS };
