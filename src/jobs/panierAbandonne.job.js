const { Op } = require('sequelize');
const { PanierLigne, PanierRelance, Utilisateur } = require('../models');
const PanierService = require('../services/panier/panier.service');
const NotificationService = require('../services/notifications/notification.service');
const logger = require('../utils/logger');

/**
 * Rappelle au client le panier qu'il a laissé.
 *
 * ── LES QUATRE GARDE-FOUS, ET CE QU'ILS ÉVITENT ──
 *
 * Une relance mal réglée ne fait pas « un peu moins bien » : elle fait couper
 * les notifications. Et le client qui coupe celles-ci coupe aussi « votre
 * commande est prête ». D'où quatre limites, chacune contre un échec précis :
 *
 *  1. **Le silence** — on attend que le panier n'ait pas bougé depuis six
 *     heures. Relancer quelqu'un qui est en train de faire ses courses, c'est
 *     l'interrompre pour lui dire ce qu'il voit déjà à l'écran.
 *
 *  2. **La fenêtre** — passé trois jours, on laisse tomber. Un panier d'il y a
 *     deux semaines n'est pas un achat en suspens, c'est un achat abandonné,
 *     et le rappeler ne ramène personne.
 *
 *  3. **La signature** — un panier déjà relancé ne l'est jamais deux fois. Sans
 *     cela, le travail horaire renverrait le même message vingt-quatre fois
 *     par jour, puisque le panier reste « abandonné » tant qu'on n'y touche
 *     pas. C'est le défaut qui tuerait la fonctionnalité en une journée.
 *
 *  4. **L'heure** — rien avant 9 h, rien après 20 h. Le Sénégal est à UTC+0 :
 *     l'heure du serveur est l'heure du client, sans conversion. Une relance
 *     commerciale à trois heures du matin se paie en désinstallations.
 *
 * Et un cinquième, plus silencieux : au-delà de cinq relances tous paniers
 * confondus, on cesse pour ce client. Il a compris, il n'achète pas.
 */

const HEURE = 60 * 60 * 1000;
const SILENCE_MS = Number(process.env.PANIER_RELANCE_SILENCE_H || 6) * HEURE;
const FENETRE_MS = Number(process.env.PANIER_RELANCE_FENETRE_H || 72) * HEURE;
const HEURE_MIN = Number(process.env.PANIER_RELANCE_HEURE_MIN ?? 9);
const HEURE_MAX = Number(process.env.PANIER_RELANCE_HEURE_MAX ?? 20);
const MAX_RELANCES = Number(process.env.PANIER_RELANCE_MAX || 5);
/** Plafond par passage : une panne de notification ne doit pas se propager
 *  à toute la base en une heure. */
const MAX_PAR_PASSAGE = Number(process.env.PANIER_RELANCE_LOT || 200);

/** Vrai si l'heure courante convient pour déranger quelqu'un. */
function heureConvenable(maintenant = new Date()) {
  const h = maintenant.getUTCHours();
  return h >= HEURE_MIN && h < HEURE_MAX;
}

/**
 * « 1 autre article » → « 2 autres articles ».
 *
 * Chaque mot prend la marque du pluriel, et pas seulement le dernier : un
 * `${mot}s` naïf donnait « 2 autre articles », faute qui saute aux yeux dans
 * une notification lue par des milliers de personnes.
 */
const pluriel = (n, phrase) => `${n} ${n > 1
  ? phrase.split(' ').map((mot) => `${mot}s`).join(' ')
  : phrase}`;

/**
 * Le message, écrit à partir de ce qu'il y a vraiment dans le panier.
 *
 * Nommer l'article plutôt que compter : « Vos Sandales en cuir vous
 * attendent » se lit et se reconnaît ; « Vous avez 3 articles en attente »
 * ressemble à tous les messages publicitaires jamais envoyés.
 */
function composer(panier) {
  const premier = panier.items[0];
  const autres = panier.items.length - 1;
  const titre = 'Votre panier vous attend';
  const nom = String(premier.nom || 'Votre article').slice(0, 60);
  const message = autres > 0
    ? `${nom} et ${pluriel(autres, 'autre article')} sont toujours dans votre panier.`
    : `${nom} est toujours dans votre panier.`;
  return { titre, message, image: premier.image || undefined };
}

/**
 * Un passage. Rendu testable : il ne lit l'heure que par son argument, et
 * rend un compte-rendu plutôt que d'écrire seulement dans le journal.
 */
async function relancerPaniersAbandonnes(maintenant = new Date()) {
  if (!heureConvenable(maintenant)) {
    return { examines: 0, relances: 0, raison: 'hors_plage_horaire' };
  }

  const finSilence = new Date(maintenant.getTime() - SILENCE_MS);
  const debutFenetre = new Date(maintenant.getTime() - FENETRE_MS);

  // Les acheteurs dont le panier n'a pas bougé depuis assez longtemps, mais
  // pas depuis trop longtemps. `updated_at` du MAXIMUM : toucher une seule
  // ligne remet le panier entier en activité, et c'est bien ce qu'on veut.
  const candidats = await PanierLigne.findAll({
    attributes: [
      'acheteurId',
      [PanierLigne.sequelize.fn('MAX', PanierLigne.sequelize.col('updated_at')), 'derniere'],
    ],
    group: ['acheteur_id'],
    having: PanierLigne.sequelize.where(
      PanierLigne.sequelize.fn('MAX', PanierLigne.sequelize.col('updated_at')),
      { [Op.between]: [debutFenetre, finSilence] },
    ),
    limit: MAX_PAR_PASSAGE,
    raw: true,
  });

  if (!candidats.length) return { examines: 0, relances: 0 };

  const ids = candidats.map((c) => c.acheteurId);
  const [traces, comptes] = await Promise.all([
    PanierRelance.findAll({ where: { acheteurId: { [Op.in]: ids } } }),
    Utilisateur.findAll({
      where: { id: { [Op.in]: ids }, statut: 'actif', compteSupprime: false },
      attributes: ['id'],
    }),
  ]);
  const traceDe = new Map(traces.map((t) => [t.acheteurId, t]));
  const actifs = new Set(comptes.map((u) => u.id));

  let relances = 0;
  for (const candidat of candidats) {
    const acheteurId = candidat.acheteurId;
    // Compte fermé ou suspendu : rien à lui vendre.
    if (!actifs.has(acheteurId)) continue;

    const trace = traceDe.get(acheteurId);
    if (trace && trace.nombre >= MAX_RELANCES) continue;

    const lignes = await PanierLigne.findAll({ where: { acheteurId } });
    if (!lignes.length) continue;

    const signature = PanierService.signature(lignes);
    // Ce panier-là a déjà été rappelé. Il faut qu'il CHANGE pour mériter un
    // nouveau message.
    if (trace && trace.signature === signature) continue;

    // Les prix et les disponibilités sont relus ici : inutile de rappeler un
    // panier dont il ne reste rien d'achetable.
    const panier = await PanierService.lire(acheteurId);
    if (!panier.items.length) continue;

    const { titre, message, image } = composer(panier);
    try {
      await NotificationService.notifierUtilisateurs(
        [acheteurId], titre, message, 'panier',
        { nombreArticles: panier.nombreArticles, total: panier.total, ecran: 'panier' },
        { image },
      );
      // La trace est écrite APRÈS l'envoi : si la notification échoue, le
      // panier reste éligible au prochain passage. L'inverse perdrait la
      // relance en silence.
      await PanierRelance.upsert({
        acheteurId,
        signature,
        envoyeeLe: maintenant,
        nombre: trace ? trace.nombre + 1 : 1,
      });
      relances += 1;
    } catch (err) {
      logger.warn('[panier] relance impossible', { acheteurId, message: err.message });
    }
  }

  if (relances) logger.info(`[panier] ${relances} relance(s) envoyée(s)`);
  return { examines: candidats.length, relances };
}

module.exports = relancerPaniersAbandonnes;
module.exports.heureConvenable = heureConvenable;
module.exports.composer = composer;
module.exports.reglages = {
  SILENCE_MS, FENETRE_MS, HEURE_MIN, HEURE_MAX, MAX_RELANCES, MAX_PAR_PASSAGE,
};
