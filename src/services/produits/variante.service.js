const { VarianteProduit } = require('../../models');
const { preparerVariantes, stockTotal, stockParValeur } = require('../../utils/variantes');
const { BadRequestError } = require('../../errors/AppError');

/**
 * Le stock par variante d'un produit : l'écrire, le lire, le recalculer.
 *
 * La logique pure (signature, correspondance, contrôles) est dans
 * `utils/variantes.js` et se teste sans base. Ici, il n'y a que ce qui touche
 * aux tables.
 */
class VarianteService {
  /**
   * Remplace les variantes d'un produit par celles que le vendeur envoie, et
   * recale `produit.quantite` sur leur somme.
   *
   * ── POURQUOI ON NE SUPPRIME PAS TOUT POUR TOUT RECRÉER ──
   *
   * Ce serait deux lignes de moins, et ça casserait les commandes : une ligne
   * de commande pointe sur une variante (`ligne_commande.variante_id`), et la
   * suppression met ce lien à NULL. Un vendeur qui corrige le stock d'une
   * taille perdrait donc la trace de ce que ses commandes en cours ont
   * réservé, et l'annulation rendrait le stock à personne. Les variantes sont
   * donc rapprochées par signature : celle qui existe est mise à jour, et
   * seules les vraies disparues sont supprimées.
   *
   * @param {string} produitId
   * @param {Array|null} brutes  `null`/`undefined` : on ne touche à rien.
   *                             `[]` : le produit repasse en stock simple.
   * @param {Object} attributs   les options de la fiche, pour contrôler que
   *                             chaque variante porte des valeurs existantes.
   * @returns {Promise<Array|null>} les variantes en base, ou `null` si rien
   *                                n'a été touché.
   */
  static async remplacer(produitId, brutes, attributs, transaction) {
    if (brutes === undefined || brutes === null) return null;

    const { variantes, erreurs } = preparerVariantes(attributs, brutes);
    if (erreurs.length) throw new BadRequestError(erreurs[0]);

    const existantes = await VarianteProduit.findAll({
      where: { produitId },
      transaction,
    });
    const parSignature = new Map(existantes.map((v) => [v.signature, v]));

    const gardees = [];
    for (const voulue of variantes) {
      const deja = parSignature.get(voulue.signature);
      if (deja) {
        parSignature.delete(voulue.signature);
        // La combinaison peut avoir changé de casse ou d'accent sans changer
        // de signature (« ecru » devenu « Écru ») : on garde l'écriture du
        // vendeur, c'est elle que le client lira.
        await deja.update(
          { combinaison: voulue.combinaison, quantite: voulue.quantite },
          { transaction },
        );
        gardees.push(deja);
      } else {
        gardees.push(await VarianteProduit.create(
          { produitId, ...voulue },
          { transaction },
        ));
      }
    }

    const aSupprimer = [...parSignature.values()].map((v) => v.id);
    if (aSupprimer.length) {
      await VarianteProduit.destroy({ where: { id: aSupprimer }, transaction });
    }

    return gardees;
  }

  /**
   * `produit.quantite` recalé sur la somme des variantes.
   *
   * Appelé après chaque écriture ET après chaque mouvement de stock. C'est ce
   * qui permet au catalogue, aux filtres « en stock », à la vitrine et aux
   * tableaux de bord — une quarantaine d'endroits — de continuer à lire
   * `produit.quantite` sans rien savoir des variantes.
   *
   * Un produit sans variante n'est pas touché : sa quantité est celle que le
   * vendeur a saisie.
   */
  static async recalculerStock(produit, variantes, transaction) {
    if (!Array.isArray(variantes) || variantes.length === 0) return;
    produit.quantite = stockTotal(variantes);
    await produit.save({ transaction });
  }

  /** Les variantes de plusieurs produits, en une requête. */
  static async pourProduits(produitIds = []) {
    const ids = [...new Set((produitIds || []).filter(Boolean))];
    if (!ids.length) return new Map();
    const lignes = await VarianteProduit.findAll({
      where: { produitId: ids },
      attributes: ['id', 'produitId', 'combinaison', 'signature', 'quantite'],
      order: [['signature', 'ASC']],
    });
    const parProduit = new Map();
    for (const ligne of lignes) {
      const liste = parProduit.get(ligne.produitId) || [];
      liste.push(ligne);
      parProduit.set(ligne.produitId, liste);
    }
    return parProduit;
  }

  /**
   * La forme publique des variantes d'un produit, pour l'application : de quoi
   * griser « XL » sur la fiche et dire « il en reste 2 ».
   */
  static formaterPourFiche(attributs, variantes) {
    if (!Array.isArray(variantes) || variantes.length === 0) return null;
    return {
      variantes: variantes.map((v) => ({
        id: v.id,
        combinaison: v.combinaison,
        quantite: Math.max(0, parseInt(v.quantite, 10) || 0),
      })),
      stockParValeur: stockParValeur(attributs, variantes),
    };
  }

  /** Les variantes d'un produit, verrouillées pour une transaction de vente. */
  static async verrouiller(produitIds, transaction) {
    const ids = [...new Set((produitIds || []).filter(Boolean))];
    if (!ids.length) return new Map();
    const lignes = await VarianteProduit.findAll({
      where: { produitId: ids },
      // Même ordre que `_verrouillerProduits` : deux commandes simultanées
      // prennent les verrous dans le même sens, donc jamais en croix.
      order: [['id', 'ASC']],
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
    const parProduit = new Map();
    for (const ligne of lignes) {
      const liste = parProduit.get(ligne.produitId) || [];
      liste.push(ligne);
      parProduit.set(ligne.produitId, liste);
    }
    return parProduit;
  }

  /** Le produit a-t-il des variantes ? (une requête, pour un seul produit) */
  static async aDesVariantes(produitId) {
    const n = await VarianteProduit.count({ where: { produitId } });
    return n > 0;
  }

  /** Libellé lisible d'une combinaison : « M / Écru ». */
  static libelle(combinaison) {
    return Object.values(combinaison || {})
      .map((v) => String(v ?? '').trim())
      .filter(Boolean)
      .join(' / ');
  }
}

module.exports = VarianteService;
