const { Op } = require('sequelize');
const sequelize = require('../../config/db');
const {
  MouvementPortefeuille, Versement, Commande, Utilisateur, DemandeRetour,
} = require('../../models');
const ConfigService = require('../config/config.service');
const logger = require('../../utils/logger');

/**
 * Le portefeuille du vendeur : ce que la plateforme lui doit.
 *
 * ── CE QUI EST DÛ, ET CE QUI NE L'EST PAS ──
 *
 * Trois conditions, toutes nécessaires, pour qu'une commande devienne de
 * l'argent dû :
 *
 *  1. **réglée en ligne** (`modePaiement === 'en_ligne'`). Une commande payée
 *     à la livraison, le vendeur a déjà l'argent en main : la plateforme ne
 *     lui doit rien. C'est la condition qu'on oublie, et l'oublier ferait
 *     payer deux fois chaque vente en espèces.
 *  2. **encaissée** (`statutPaiement === 'paye'`). L'argent est arrivé chez la
 *     plateforme.
 *  3. **livrée** (`statut === 'livree'`). Avant la livraison, la vente peut
 *     encore être annulée et remboursée. Verser avant, c'est réclamer ensuite.
 *
 * Tant que 1 et 2 sont vraies mais pas 3, le montant figure « en attente » :
 * le vendeur voit ce qui arrive, sans pouvoir le demander.
 *
 * ── ET CE QUI REPART ──
 *
 * La livraison n'est pas la fin de l'histoire : un retour peut s'ouvrir
 * ensuite, et lui seul le peut — une demande de retour exige une commande
 * livrée. Tout retour arrive donc APRÈS le crédit, et la question n'est pas
 * s'il faut reprendre l'argent mais comment.
 *
 *  • pendant l'arbitrage, la somme contestée est GELÉE (`montantGele`) : elle
 *    reste au vendeur, mais il ne peut pas la retirer. Sans ce gel, le débit
 *    d'après arriverait sur un solde vide.
 *  • quand l'administration accepte le retour, elle est REPRISE
 *    (`debiterRemboursement`), du montant exact qui avait été crédité.
 *
 * Un solde peut devenir négatif — virement obtenu avant l'arbitrage, gel
 * contourné par une commande remboursée hors de ce chemin. C'est voulu : la
 * dette suit le vendeur et s'éteint sur ses ventes suivantes. L'effacer
 * reviendrait à offrir le remboursement.
 *
 * ── LES FRAIS DE LIVRAISON APPARTIENNENT AU VENDEUR ──
 *
 * C'est lui qui fixe son tarif (`fraisLivraison.model`) et lui qui paie le
 * livreur. Ils lui reviennent donc entiers, et la commission — quand il y en
 * aura une — ne porte que sur les produits.
 */

/** En dessous, un virement coûte plus cher en frais qu'il ne rapporte. */
const MONTANT_MINIMUM = Number(process.env.VERSEMENT_MONTANT_MINIMUM || 1000);

/** Deux décimales, jamais un flottant qui traîne : c'est de l'argent. */
const argent = (v) => Math.round(Number(v || 0) * 100) / 100;

class PortefeuilleService {
  /**
   * Écrit un mouvement et met la copie de lecture à jour, d'un seul geste.
   *
   * Le solde du grand livre est relu SOUS VERROU (`lock: UPDATE` sur le
   * compte) : deux crédits simultanés liraient sinon le même solde de départ
   * et écriraient deux fois le même `soldeApres`, ce qui rendrait
   * l'historique illisible même avec un total juste.
   *
   * Rend `null` si le mouvement existait déjà — une commande ne se crédite
   * qu'une fois, et un appel rejoué ne doit pas échouer pour autant.
   */
  static async _ecrire({
    vendeurId, type, montant, libelle, commandeId = null, versementId = null,
  }, transactionExterne) {
    const faire = async (t) => {
      // Le verrou porte sur le compte : c'est lui qui sérialise les
      // mouvements d'un même vendeur, sans bloquer ceux des autres.
      const compte = await Utilisateur.findByPk(vendeurId, {
        transaction: t, lock: t.LOCK.UPDATE,
      });
      if (!compte) return null;

      const total = await MouvementPortefeuille.sum('montant', {
        where: { vendeurId }, transaction: t,
      });
      const soldeApres = argent(Number(total || 0) + Number(montant));

      let mouvement;
      try {
        mouvement = await MouvementPortefeuille.create({
          vendeurId, type, montant: argent(montant), soldeApres, libelle, commandeId, versementId,
        }, { transaction: t });
      } catch (err) {
        // L'index unique a parlé : ce mouvement-là est déjà écrit. Ce n'est
        // pas une erreur, c'est la garantie qu'on voulait.
        if (err.name === 'SequelizeUniqueConstraintError') return null;
        throw err;
      }

      compte.soldeDisponible = soldeApres;
      await compte.save({ transaction: t });
      return mouvement;
    };

    return transactionExterne
      ? faire(transactionExterne)
      : sequelize.transaction(faire);
  }

  /**
   * Crédite une commande livrée et encaissée. Idempotent.
   *
   * Rend le mouvement créé, ou `null` si la commande n'y a pas droit ou a
   * déjà été créditée.
   */
  static async crediterVente(commande, transaction) {
    if (!PortefeuilleService.estDue(commande)) return null;

    const montant = await PortefeuilleService.montantDu(commande);
    if (montant <= 0) return null;

    return PortefeuilleService._ecrire({
      vendeurId: commande.vendeurId,
      type: 'vente',
      montant,
      commandeId: commande.id,
      // `referenceCommande`, et non `reference` : c'est le nom du champ, et
      // c'est la référence que le vendeur lit sur sa commande. Se tromper ici
      // donnerait un historique rempli d'identifiants techniques.
      libelle: `Commande ${commande.referenceCommande || commande.id} livrée`,
    }, transaction);
  }

  /**
   * Reprend au vendeur l'argent d'une commande remboursée. Idempotent.
   *
   * ── POURQUOI LE MONTANT EST RELU, ET NON RECALCULÉ ──
   *
   * La tentation est d'appeler `montantDu(commande)` comme au crédit. Ce
   * serait faux : la commission vient de la configuration
   * (`ConfigService.getCommissionPourcentage()`) et peut avoir changé entre la
   * vente et le retour. On débiterait alors un montant différent de celui
   * qu'on a crédité, et il resterait un résidu au vendeur — ou on lui
   * reprendrait plus qu'il n'a reçu.
   *
   * La ligne `vente` dit ce qui a RÉELLEMENT été versé à cette commande. C'est
   * elle qui fait foi, et elle seule.
   *
   * ── POURQUOI L'ABSENCE DE LIGNE `vente` N'EST PAS UNE ERREUR ──
   *
   * Une commande payée à la livraison n'a jamais rien crédité : le vendeur a
   * encaissé l'argent en main propre, la plateforme ne lui doit rien et n'a
   * rien à reprendre. Débiter dans ce cas lui prendrait l'argent d'autres
   * ventes pour un remboursement qu'il a fait lui-même.
   *
   * Rend le mouvement créé, ou `null` s'il n'y a rien à reprendre ou si c'est
   * déjà fait.
   */
  static async debiterRemboursement(commande, transaction) {
    if (!commande?.id || !commande.vendeurId) return null;

    const vente = await MouvementPortefeuille.findOne({
      where: { commandeId: commande.id, type: 'vente' },
      transaction,
    });
    if (!vente) return null;

    const montant = argent(vente.montant);
    if (montant <= 0) return null;

    return PortefeuilleService._ecrire({
      vendeurId: commande.vendeurId,
      type: 'remboursement',
      montant: -montant,
      commandeId: commande.id,
      libelle: `Retour accepté — commande ${commande.referenceCommande || commande.id}`,
    }, transaction);
  }

  /**
   * L'argent gelé : les ventes dont le retour est en cours d'arbitrage.
   *
   * ── CE QUE CE GEL EMPÊCHE ──
   *
   * Sans lui, `debiterRemboursement` arrive trop tard. Le circuit est le
   * suivant : la commande est livrée, donc créditée ; l'acheteur ouvre un
   * retour ; le vendeur demande son virement et la plateforme le paie ;
   * l'administration accepte le retour. Le débit s'écrit alors sur un solde
   * déjà vidé, et la plateforme court après son argent.
   *
   * Le gel ne porte QUE sur les commandes contestées, jamais sur le solde
   * entier. Bloquer tout le portefeuille d'un vendeur parce qu'un client sur
   * cent conteste une commande à 5 000 FCFA serait une sanction, pas une
   * précaution — et le vendeur n'y pourrait rien, puisque l'arbitrage ne lui
   * appartient pas.
   *
   * Les commandes déjà remboursées sont exclues : leur débit est écrit, la
   * somme n'est plus dans le solde, la geler la compterait deux fois.
   */
  static async montantGele(vendeurId, transaction) {
    const contestees = sequelize.literal(
      '(SELECT "commande_id" FROM "demande_retour" '
      + "WHERE \"statut\" = 'en_attente')",
    );
    const dejaReprises = sequelize.literal(
      '(SELECT "commande_id" FROM "mouvement_portefeuille" '
      + "WHERE \"type\" = 'remboursement' AND \"commande_id\" IS NOT NULL)",
    );

    const total = await MouvementPortefeuille.sum('montant', {
      where: {
        vendeurId,
        type: 'vente',
        commandeId: { [Op.and]: [{ [Op.in]: contestees }, { [Op.notIn]: dejaReprises }] },
      },
      transaction,
    });
    return argent(total || 0);
  }

  /**
   * Le détail de ce qui est gelé : quelles commandes, et pour combien.
   *
   * ── POURQUOI LE MONTANT NE SUFFIT PAS ──
   *
   * Dire au vendeur « 45 000 FCFA sont bloqués » sans dire lesquels le laisse
   * devant un chiffre qu'il ne peut ni vérifier ni faire avancer. Avec la
   * référence de la commande, il sait quel client rappeler, quel colis
   * reprendre, et quoi répondre à l'administration qui doit trancher. Le gel
   * cesse d'être une sanction opaque pour devenir une affaire à régler.
   *
   * Le montant affiché est celui de la ligne `vente`, donc ce qu'il perdrait
   * réellement si le retour était accepté — et non le total payé par
   * l'acheteur, qui inclut une commission qu'il n'a jamais touchée.
   */
  static async commandesGelees(vendeurId) {
    const demandes = await DemandeRetour.findAll({
      where: { statut: 'en_attente' },
      attributes: ['id', 'commandeId', 'raison', 'createdAt'],
      include: [{
        model: Commande,
        as: 'commande',
        required: true, // INNER JOIN : seules les commandes de CE vendeur
        where: { vendeurId },
        attributes: ['id', 'referenceCommande'],
      }],
      order: [['createdAt', 'ASC']],
    });
    if (demandes.length === 0) return [];

    // Les lignes du grand livre pour ces commandes : la vente dit le montant,
    // un éventuel remboursement dit que l'affaire est déjà close.
    const mouvements = await MouvementPortefeuille.findAll({
      where: {
        vendeurId,
        commandeId: { [Op.in]: demandes.map((d) => d.commandeId) },
        type: { [Op.in]: ['vente', 'remboursement'] },
      },
      attributes: ['commandeId', 'type', 'montant'],
    });

    const ventes = new Map();
    const reprises = new Set();
    for (const m of mouvements) {
      if (m.type === 'vente') ventes.set(m.commandeId, argent(m.montant));
      else reprises.add(m.commandeId);
    }

    return demandes
      // Déjà reprise : la demande traîne peut-être encore en « en_attente »
      // après un remboursement passé par un autre chemin, mais l'argent, lui,
      // est parti. Le geler une seconde fois le bloquerait deux fois.
      .filter((d) => !reprises.has(d.commandeId) && ventes.has(d.commandeId))
      .map((d) => ({
        commandeId: d.commandeId,
        reference: d.commande?.referenceCommande || null,
        montant: ventes.get(d.commandeId),
        demandeeLe: d.createdAt,
      }));
  }

  /** Les trois conditions de l'en-tête, en une seule phrase de code. */
  static estDue(commande) {
    return !!commande
      && commande.modePaiement === 'en_ligne'
      && commande.statutPaiement === 'paye'
      && commande.statut === 'livree';
  }

  /** Ce que le vendeur touche sur une commande : le total, moins la commission. */
  static async montantDu(commande) {
    const produits = Number(commande.montantProduits || 0);
    const livraison = Number(commande.fraisLivraison || 0);
    const taux = await ConfigService.getCommissionPourcentage();
    const commission = argent((produits * taux) / 100);
    return argent(produits + livraison - commission);
  }

  /**
   * Crédite les commandes livrées qui ne le sont pas encore.
   *
   * Appelé à chaque lecture du portefeuille. C'est le filet : le crédit a
   * normalement lieu au passage à « livrée », mais un serveur redémarré au
   * mauvais moment, une notification perdue, un statut changé par un script —
   * et la commande serait livrée sans que l'argent suive. Plutôt que
   * d'espérer, on répare à la lecture.
   *
   * Bon marché : la requête est bornée, indexée, et ne trouve rien dans le cas
   * courant.
   */
  static async rattraper(vendeurId) {
    const dejaCreditees = sequelize.literal(
      '(SELECT "commande_id" FROM "mouvement_portefeuille" '
      + "WHERE \"type\" = 'vente' AND \"commande_id\" IS NOT NULL)",
    );
    const oubliees = await Commande.findAll({
      where: {
        vendeurId,
        statut: 'livree',
        statutPaiement: 'paye',
        modePaiement: 'en_ligne',
        id: { [Op.notIn]: dejaCreditees },
      },
      limit: 200,
      order: [['created_at', 'ASC']],
    });

    let reparees = 0;
    for (const commande of oubliees) {
      const mouvement = await PortefeuilleService.crediterVente(commande);
      if (mouvement) reparees += 1;
    }
    if (reparees) {
      logger.warn(`[portefeuille] ${reparees} vente(s) créditée(s) en rattrapage`, { vendeurId });
    }
    return reparees;
  }

  /**
   * Le résumé affiché en tête de l'écran « Portefeuille ».
   *
   * `enAttente` est calculé, pas stocké : c'est une projection des commandes
   * en cours, qui change à chaque changement de statut. La stocker
   * obligerait à la corriger à chaque transition, donc à se tromper.
   */
  static async resume(vendeurId) {
    await PortefeuilleService.rattraper(vendeurId);

    const [total, enAttente, verse, enCours, gele, gelees] = await Promise.all([
      MouvementPortefeuille.sum('montant', { where: { vendeurId } }),
      // Encaissé mais pas encore livré : l'argent arrive, il n'est pas dû.
      Commande.sum('montantTotal', {
        where: {
          vendeurId,
          statutPaiement: 'paye',
          modePaiement: 'en_ligne',
          statut: { [Op.notIn]: ['livree', 'annulee', 'rejetee'] },
        },
      }),
      MouvementPortefeuille.sum('montant', { where: { vendeurId, type: 'versement' } }),
      Versement.findOne({
        where: { vendeurId, statut: 'demande' },
        order: [['created_at', 'DESC']],
      }),
      PortefeuilleService.montantGele(vendeurId),
      // Le détail du gel : sans lui, le vendeur lit un montant bloqué sans
      // savoir quelle commande le bloque, ni quoi faire pour le débloquer.
      PortefeuilleService.commandesGelees(vendeurId),
    ]);

    const solde = argent(total || 0);
    // `disponible` est ce que le vendeur peut RÉELLEMENT demander : le solde
    // moins ce qui est en arbitrage. Afficher le solde brut ici et refuser le
    // virement ensuite serait la pire façon de l'apprendre — il verrait un
    // montant, demanderait ce montant, et se le verrait refuser sans
    // comprendre.
    const disponible = argent(Math.max(0, solde - gele));
    return {
      disponible,
      // Le solde entier, et la part gelée : de quoi expliquer l'écart à
      // l'écran plutôt que de laisser le vendeur compter lui-même.
      solde,
      gele,
      commandesGelees: gelees,
      enAttente: argent(enAttente || 0),
      // Les débits sont négatifs dans le grand livre ; ce qui a été versé est
      // leur valeur absolue.
      totalVerse: argent(Math.abs(verse || 0)),
      montantMinimum: MONTANT_MINIMUM,
      versementPossible: disponible >= MONTANT_MINIMUM && !enCours,
      versementEnCours: enCours
        ? {
          id: enCours.id,
          montant: argent(enCours.montant),
          methode: enCours.methode,
          demandeeLe: enCours.createdAt,
        }
        : null,
    };
  }

  /** L'historique, du plus récent au plus ancien. */
  static async mouvements(vendeurId, { page = 1, limite = 20 } = {}) {
    const taille = Math.min(50, Math.max(1, Number(limite) || 20));
    const numero = Math.max(1, Number(page) || 1);

    const { rows, count } = await MouvementPortefeuille.findAndCountAll({
      where: { vendeurId },
      order: [['created_at', 'DESC']],
      limit: taille,
      offset: (numero - 1) * taille,
    });

    return {
      mouvements: rows.map((m) => ({
        id: m.id,
        type: m.type,
        montant: argent(m.montant),
        soldeApres: argent(m.soldeApres),
        libelle: m.libelle,
        commandeId: m.commandeId,
        versementId: m.versementId,
        date: m.createdAt,
      })),
      total: count,
      page: numero,
      pages: Math.ceil(count / taille) || 1,
    };
  }

  /**
   * Recalcule la copie de lecture à partir du grand livre.
   *
   * La copie ne devrait jamais diverger — elle est écrite dans la même
   * transaction. Cette fonction existe pour le prouver (un test compare les
   * deux) et pour réparer si jamais une écriture directe en base passait à
   * côté.
   */
  static async recalculer(vendeurId) {
    const total = await MouvementPortefeuille.sum('montant', { where: { vendeurId } });
    const solde = argent(total || 0);
    await Utilisateur.update({ soldeDisponible: solde }, { where: { id: vendeurId } });
    return solde;
  }

  static get MONTANT_MINIMUM() { return MONTANT_MINIMUM; }
}

module.exports = PortefeuilleService;
module.exports.argent = argent;
