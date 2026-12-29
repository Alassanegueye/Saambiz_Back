const { Op } = require('sequelize');
const { Produit, Boutique, Utilisateur } = require('../models');
const NotificationService = require('../services/notifications/notification.service');
const logger = require('../utils/logger');

/**
 * Rappelle au vendeur les produits qu'il a laissés hors ligne.
 *
 * ── CE QUE CE TRAVAIL RÉPARE ──
 *
 * Un produit hors ligne (`disponible = false`) n'existe pas pour les clients :
 * il ne sort dans aucune liste, aucune recherche, aucune vitrine. Le vendeur
 * le sait le jour où il coupe l'interrupteur, et l'oublie la semaine suivante.
 * Pire : il arrive que ce ne soit PAS lui qui ait coupé — quand une commande
 * vide le stock, le serveur met le produit hors ligne lui-même
 * (`services/commandes/commande.service.js`). Le vendeur n'a alors jamais su
 * que son meilleur article avait quitté sa boutique.
 *
 * ── LES GARDE-FOUS, ET CE QU'ILS ÉVITENT ──
 *
 * Un rappel mal réglé ne fait pas « un peu moins bien » : il fait couper les
 * notifications, et le vendeur qui coupe celles-ci coupe aussi « nouvelle
 * commande ». D'où cinq limites, chacune contre un échec précis :
 *
 *  1. **Le délai** — deux jours au moins. Un produit coupé ce matin l'est
 *     peut-être pour l'après-midi ; écrire tout de suite, c'est annoncer au
 *     vendeur ce qu'il vient de faire.
 *
 *  2. **La répétition** — un produit déjà signalé ne l'est pas avant sept
 *     jours. Sans cela, le travail quotidien renverrait le même message tous
 *     les matins, puisqu'un produit hors ligne le reste tant que personne n'y
 *     touche — c'est-à-dire précisément tant que le rappel n'a pas marché.
 *     C'est le défaut qui tuerait la fonctionnalité en une semaine.
 *
 *  3. **Un message par vendeur, pas par produit** — dix produits coupés font
 *     une notification qui en nomme un et compte les autres. Dix
 *     notifications d'affilée, c'est une application qu'on désinstalle.
 *
 *  4. **La boutique en pause** — un vendeur qui a fermé exprès
 *     (`pauseBoutique`) n'est pas un vendeur distrait. On le laisse
 *     tranquille, et c'est à cela que sert `boutique.en_pause`.
 *
 *  5. **La modération** — un produit refusé ou en attente n'est pas hors
 *     ligne par oubli, et le vendeur ne peut rien y faire. Seuls les
 *     `approuve` comptent.
 *
 * Le rappel ouvre `Mes produits` sur l'onglet « Hors ligne », où
 * l'interrupteur est à portée de pouce : voir `ecran` et `onglet` dans les
 * données jointes, lus par `destination_notification.dart`.
 */

const JOUR = 24 * 60 * 60 * 1000;

/** Hors ligne depuis au moins ça pour mériter un premier rappel. */
const DELAI_JOURS = Number(process.env.PRODUIT_HORS_LIGNE_JOURS || 2);
/** Et jamais deux rappels sur le même produit à moins de ça d'intervalle. */
const RAPPEL_JOURS = Number(process.env.PRODUIT_HORS_LIGNE_RAPPEL_JOURS || 7);
/**
 * Plafond par passage : une panne d'envoi ne doit pas se propager à toute la
 * base en une nuit. Compté en PRODUITS, pas en vendeurs — c'est la requête
 * qu'il borne.
 */
const MAX_PRODUITS = Number(process.env.PRODUIT_HORS_LIGNE_LOT || 500);

/**
 * L'interrupteur, lu dans l'environnement À CHAQUE PASSAGE (même raison que
 * `RAPPELS_ABONNEMENT` : figé au chargement, il obligerait à redémarrer pour
 * un changement qu'on croit pris en compte). Absent ou illisible : on envoie,
 * et la faute de frappe se voit dans le journal.
 */
function rappelsActifs() {
  const brut = process.env.RAPPELS_PRODUITS_HORS_LIGNE;
  const reglage = String(brut ?? 'true').trim().toLowerCase();
  if (reglage !== 'true' && reglage !== 'false') {
    logger.warn(
      `[produits] RAPPELS_PRODUITS_HORS_LIGNE="${brut}" non reconnu — rappels envoyés. `
      + 'Valeurs attendues : true ou false.',
    );
    return true;
  }
  return reglage === 'true';
}

/** « 1 autre produit » → « 2 autres produits », chaque mot accordé. */
const pluriel = (n, phrase) => `${n} ${n > 1
  ? phrase.split(' ').map((mot) => `${mot}s`).join(' ')
  : phrase}`;

/**
 * « depuis 2 jours », « depuis 3 mois » — une durée qui se lit.
 *
 * Au-delà d'un mois, les jours ne disent plus rien : « depuis 94 jours » se
 * recompte de tête, « depuis 3 mois » se comprend. Et « mois » est invariable,
 * d'où le cas écrit à la main plutôt que passé à [pluriel], qui en ferait
 * « 3 moiss ».
 */
function depuis(date, maintenant) {
  const jours = Math.max(1, Math.floor((maintenant - new Date(date)) / JOUR));
  if (jours < 31) return `depuis ${pluriel(jours, 'jour')}`;
  return `depuis ${Math.floor(jours / 30)} mois`;
}

/**
 * Le message, écrit à partir de ce qui est vraiment coupé.
 *
 * Deux situations à ne pas confondre, parce qu'elles n'appellent pas le même
 * geste : le produit que le vendeur a mis hors ligne (il suffit de le
 * rallumer) et celui que le serveur a coupé faute de stock (le rallumer sans
 * réapprovisionner le remettrait en vitrine marqué « Rupture de stock »).
 * Dire « remettez-le en ligne » dans le second cas serait un mauvais conseil.
 *
 * @param {Array} produits les produits coupés de CE vendeur, le plus ancien en tête
 * @param {Date} maintenant
 */
function composer(produits, maintenant = new Date()) {
  const premier = produits[0];
  const autres = produits.length - 1;
  const nom = String(premier.nom || 'Votre produit').slice(0, 60);
  const sansStock = produits.every((p) => (p.quantite || 0) <= 0);

  if (autres === 0) {
    return {
      titre: `« ${nom} » est hors ligne ${depuis(premier.indisponibleDepuis, maintenant)}`,
      message: sansStock
        ? 'Ce produit n’a plus de stock : reconstituez-le pour le remettre en vente.'
        : 'Ce produit n’apparaît pas dans votre boutique. Remettez-le en ligne en un geste.',
      image: premier.image || undefined,
    };
  }

  return {
    titre: `${produits.length} produits sont hors ligne`,
    message: sansStock
      ? `« ${nom} » et ${pluriel(autres, 'autre produit')} n’ont plus de stock. `
        + 'Reconstituez-le pour les remettre en vente.'
      : `« ${nom} » et ${pluriel(autres, 'autre produit')} n’apparaissent pas dans `
        + 'votre boutique. Remettez-les en ligne en un geste.',
    image: premier.image || undefined,
  };
}

/**
 * Un passage. Rendu testable comme `panierAbandonne` : il ne lit l'heure que
 * par son argument, et rend un compte-rendu plutôt que d'écrire seulement
 * dans le journal.
 */
async function rappelerProduitsHorsLigne(maintenant = new Date()) {
  if (!rappelsActifs()) {
    logger.info('[produits] rappels hors ligne désactivés (RAPPELS_PRODUITS_HORS_LIGNE=false)');
    return { examines: 0, rappels: 0, raison: 'desactive' };
  }

  const seuil = new Date(maintenant.getTime() - DELAI_JOURS * JOUR);
  const seuilRappel = new Date(maintenant.getTime() - RAPPEL_JOURS * JOUR);

  // `indisponible_depuis <= seuil` écarte déjà les NULL en SQL : un produit en
  // ligne n'a pas de date, et ne peut donc pas entrer ici.
  const produits = await Produit.findAll({
    where: {
      disponible: false,
      statut: 'approuve',
      indisponibleDepuis: { [Op.lte]: seuil },
      [Op.or]: [
        { rappelIndisponibleLe: null },
        { rappelIndisponibleLe: { [Op.lte]: seuilRappel } },
      ],
    },
    attributes: ['id', 'nom', 'image', 'quantite', 'vendeurId', 'indisponibleDepuis'],
    // Le plus ancien d'abord : c'est lui que la notification nommera, et c'est
    // celui dont l'absence coûte le plus cher.
    order: [['indisponibleDepuis', 'ASC']],
    limit: MAX_PRODUITS,
    raw: true,
  });

  if (!produits.length) return { examines: 0, rappels: 0, produits: 0 };

  const parVendeur = new Map();
  for (const produit of produits) {
    if (!parVendeur.has(produit.vendeurId)) parVendeur.set(produit.vendeurId, []);
    parVendeur.get(produit.vendeurId).push(produit);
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
  let signales = 0;
  for (const [vendeurId, lot] of parVendeur) {
    // Compte fermé ou suspendu : plus personne à qui écrire.
    if (!actifs.has(vendeurId)) continue;

    const boutique = boutiqueDe.get(vendeurId);
    // Pas de boutique, boutique suspendue, ou fermée exprès : on se tait.
    if (!boutique || boutique.statut !== 'actif' || boutique.enPause) continue;

    const { titre, message, image } = composer(lot, maintenant);
    try {
      await NotificationService.notifierUtilisateurs(
        [vendeurId], titre, message, 'produit',
        {
          // L'application ouvre « Mes produits » sur l'onglet « Hors ligne ».
          // Une version plus ancienne ignore `onglet` et ouvre la liste
          // entière : dégradation acceptable, le vendeur est au bon endroit.
          ecran: 'mes_produits',
          onglet: 'hors_ligne',
          pourVendeur: true,
          nombre: lot.length,
        },
        { image: image || boutique.logo || undefined },
      );

      // La trace est écrite APRÈS l'envoi : si la notification échoue, les
      // produits restent éligibles au prochain passage. L'inverse perdrait le
      // rappel en silence.
      await Produit.update(
        { rappelIndisponibleLe: maintenant },
        { where: { id: { [Op.in]: lot.map((p) => p.id) } } },
      );
      rappels += 1;
      signales += lot.length;
    } catch (err) {
      logger.warn('[produits] rappel hors ligne impossible', {
        vendeurId, message: err.message,
      });
    }
  }

  if (rappels) {
    logger.info(`[produits] ${rappels} vendeur(s) prévenu(s) pour ${signales} produit(s) hors ligne`);
  }
  return { examines: produits.length, rappels, produits: signales };
}

module.exports = rappelerProduitsHorsLigne;
module.exports.composer = composer;
module.exports.depuis = depuis;
module.exports.rappelsActifs = rappelsActifs;
module.exports.reglages = { DELAI_JOURS, RAPPEL_JOURS, MAX_PRODUITS };
