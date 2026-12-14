const { FraisLivraison } = require('../../models');
const { ConflictError, NotFoundError } = require('../../errors/AppError');

/**
 * Frais de livraison fixés par chaque vendeur.
 *
 * ── CE QUE VAUT UNE LIVRAISON QUAND LE VENDEUR N'A RIEN FIXÉ ──
 *
 * Zéro, et la commande ne porte aucune ligne « livraison ». Ce n'est pas un
 * repli commode, c'est le seul comportement honnête : avant, l'API inventait
 * 1 000 FCFA pour tout le monde, le client payait un montant que son vendeur
 * n'avait jamais annoncé, et le vendeur voyait partir une somme qu'il n'avait
 * pas demandée. Tant qu'il n'a pas fixé son tarif, la livraison se convient
 * entre lui et son client, hors de la commande — et l'application le dit.
 *
 * Remettre ici un montant deviné (l'ancien 1 000, ou une clé de
 * configuration globale) ramènerait exactement ce défaut.
 */
class FraisLivraisonService {
  /**
   * Le tarif du vendeur, ou `null` s'il n'en a pas encore.
   *
   * Le message part d'ici, pas de l'application : c'est le serveur qui sait
   * ce qu'il advient d'une commande sans tarif, et lui seul se corrige d'un
   * coup pour tous les téléphones déjà installés.
   */
  static async mesFrais(vendeurId) {
    const frais = await FraisLivraison.findOne({ where: { vendeurId } });
    if (!frais) {
      return {
        success: true,
        fraisLivraison: null,
        message: "Vous n'avez pas encore fixé vos frais de livraison. "
          + 'En attendant, vos commandes n\'en portent aucun : la livraison reste à convenir avec le client.',
      };
    }
    return { success: true, fraisLivraison: FraisLivraisonService._sortie(frais) };
  }

  /**
   * Premier (et seul) tarif du vendeur.
   *
   * Deux gardes, pas une : le `findOne` répond vite et dit pourquoi, la
   * contrainte UNIQUE de la base tranche la course entre deux requêtes
   * simultanées. Sans la seconde, un double appui sur « Ajouter » créait
   * deux lignes.
   */
  static async creer(vendeurId, { montant }) {
    const deja = await FraisLivraison.findOne({ where: { vendeurId } });
    if (deja) throw new ConflictError(FraisLivraisonService.MESSAGE_DEJA_DEFINI);

    try {
      const frais = await FraisLivraison.create({ vendeurId, montant });
      return {
        success: true,
        message: 'Vos frais de livraison sont enregistrés.',
        fraisLivraison: FraisLivraisonService._sortie(frais),
      };
    } catch (e) {
      // `SequelizeUniqueConstraintError` : l'autre requête a gagné la course.
      // Le vendeur n'a pas à lire un message de base de données.
      if (e && e.name === 'SequelizeUniqueConstraintError') {
        throw new ConflictError(FraisLivraisonService.MESSAGE_DEJA_DEFINI);
      }
      throw e;
    }
  }

  /** Change le montant du tarif existant. */
  static async modifier(vendeurId, { montant }) {
    const frais = await FraisLivraison.findOne({ where: { vendeurId } });
    if (!frais) {
      throw new NotFoundError(
        "Vous n'avez pas encore de frais de livraison. Ajoutez-les d'abord.",
      );
    }
    await frais.update({ montant });
    return {
      success: true,
      message: 'Vos frais de livraison ont été modifiés.',
      fraisLivraison: FraisLivraisonService._sortie(frais),
    };
  }

  /**
   * Ce que coûte une livraison chez ce vendeur, en FCFA.
   *
   * Appelé à chaque commande et à chaque lecture de panier : il renvoie un
   * nombre, jamais `null`, pour qu'aucun appelant n'ait à choisir lui-même
   * un montant de repli — c'est ainsi que le 1 000 en dur s'était installé.
   */
  static async montantPour(vendeurId) {
    if (!vendeurId) return 0;
    const frais = await FraisLivraison.findOne({
      where: { vendeurId },
      attributes: ['montant'],
    });
    return frais ? Number(frais.montant) || 0 : 0;
  }

  /**
   * Les tarifs de plusieurs vendeurs d'un coup — un panier peut contenir les
   * produits de plusieurs boutiques, et une requête par ligne les
   * multiplierait pour rien.
   *
   * @returns {Promise<Map<string, number>>} vendeurId → montant (les vendeurs
   *   sans tarif n'y figurent pas ; l'appelant lit alors 0).
   */
  static async montantsPour(vendeurIds = []) {
    const uniques = [...new Set(vendeurIds.filter(Boolean))];
    if (!uniques.length) return new Map();
    const lignes = await FraisLivraison.findAll({
      where: { vendeurId: uniques },
      attributes: ['vendeurId', 'montant'],
    });
    return new Map(lignes.map((l) => [l.vendeurId, Number(l.montant) || 0]));
  }

  /** Ce que l'API rend : le montant en nombre, jamais la chaîne du DECIMAL. */
  static _sortie(frais) {
    return {
      id: frais.id,
      vendeurId: frais.vendeurId,
      montant: Number(frais.montant) || 0,
      createdAt: frais.createdAt,
      updatedAt: frais.updatedAt,
    };
  }
}

// Une seule formulation pour le refus, que la course soit perdue devant le
// `findOne` ou devant la contrainte : le vendeur doit lire la même phrase.
FraisLivraisonService.MESSAGE_DEJA_DEFINI = 'Vous avez déjà des frais de livraison. '
  + 'Modifiez-les plutôt que d\'en ajouter d\'autres.';

module.exports = FraisLivraisonService;
