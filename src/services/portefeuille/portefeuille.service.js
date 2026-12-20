const { Op } = require('sequelize');
const sequelize = require('../../config/db');
const {
  MouvementPortefeuille, Versement, Commande, Utilisateur,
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

    const [total, enAttente, verse, enCours] = await Promise.all([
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
    ]);

    const disponible = argent(total || 0);
    return {
      disponible,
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
