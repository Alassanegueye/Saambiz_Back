const crypto = require('crypto');
const { Op } = require('sequelize');
const sequelize = require('../../config/db');
const {
  PanierLigne, Produit, Boutique, Utilisateur,
} = require('../../models');
const logger = require('../../utils/logger');
const FraisLivraisonService = require('../livraison/fraisLivraison.service');
const VarianteService = require('../produits/variante.service');
const { resoudreVariante } = require('../../utils/variantes');

/** Au-delà, ce n'est plus un panier. Protège aussi la lecture, qui résout
 *  chaque produit : cent lignes, cent produits, une requête. */
const MAX_LIGNES = 100;
const MAX_QUANTITE = 999;

// ─────────────────────────────────────────────────────────────────────────────
//  Clé d'une ligne
//
//  Elle doit valoir EXACTEMENT celle du téléphone (`PanierItem.cle`), sans
//  quoi la fusion verrait deux lignes différentes là où le client en voit une,
//  et doublerait ses quantités à chaque connexion.
// ─────────────────────────────────────────────────────────────────────────────

/** « produitId » ou « produitId|Parfum=Bissap&Taille=XL » (options triées). */
function cleDe(produitId, options) {
  const propres = Object.entries(options || {})
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(([k, v]) => [String(k), String(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!propres.length) return String(produitId);
  return `${produitId}|${propres.map(([k, v]) => `${k}=${v}`).join('&')}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalise ce que le téléphone envoie : garde ce qui est exploitable, jette
 * le reste sans se plaindre.
 *
 * Tolérant par choix. Une synchronisation de panier n'est pas un formulaire :
 * refuser le lot entier parce qu'une ligne porte un identifiant abîmé ferait
 * perdre au client TOUT son panier, pour une ligne. On garde ce qu'on
 * comprend.
 */
function normaliser(lignes) {
  if (!Array.isArray(lignes)) return [];
  const parCle = new Map();
  for (const brute of lignes.slice(0, MAX_LIGNES * 2)) {
    if (!brute || typeof brute !== 'object') continue;
    const produitId = String(brute.produitId || '').trim();
    if (!UUID.test(produitId)) continue;

    const options = {};
    if (brute.options && typeof brute.options === 'object' && !Array.isArray(brute.options)) {
      for (const [k, v] of Object.entries(brute.options)) {
        if (v == null) continue;
        const cle = String(k).slice(0, 60);
        const valeur = String(v).slice(0, 120);
        if (cle.trim() && valeur.trim()) options[cle] = valeur;
      }
    }

    const brut = Number(brute.quantite);
    const quantite = Number.isFinite(brut) ? Math.min(MAX_QUANTITE, Math.max(1, Math.trunc(brut))) : 1;

    const cle = cleDe(produitId, options);
    const deja = parCle.get(cle);
    // Deux lignes de même clé dans le même envoi : on garde la plus grande
    // quantité, pas la somme. Un client qui renvoie son panier deux fois ne
    // doit pas se retrouver avec le double.
    if (deja) deja.quantite = Math.max(deja.quantite, quantite);
    else parCle.set(cle, { produitId, options, quantite, cle });
  }
  return [...parCle.values()].slice(0, MAX_LIGNES);
}

// ─────────────────────────────────────────────────────────────────────────────

class PanierService {
  /**
   * Le panier d'un acheteur, prêt à afficher.
   *
   * Les prix, noms et photos sont relus sur les produits — jamais conservés
   * dans la ligne (voir l'en-tête de `panierLigne.model.js`). Une ligne dont
   * le produit a disparu, a été retiré de la vente ou dont la boutique est
   * fermée n'est pas rendue muette : elle sort dans `indisponibles`, pour que
   * l'application le dise au lieu de laisser le client le découvrir à la
   * caisse.
   */
  static async lire(acheteurId) {
    const lignes = await PanierLigne.findAll({
      where: { acheteurId },
      order: [['created_at', 'ASC']],
    });
    if (!lignes.length) {
      return { items: [], indisponibles: [], nombreArticles: 0, total: 0 };
    }

    const produits = await Produit.findAll({
      where: { id: { [Op.in]: lignes.map((l) => l.produitId) } },
      attributes: ['id', 'nom', 'prix', 'prix_promo', 'image', 'quantite', 'disponible', 'statut', 'vendeurId'],
    });
    const parId = new Map(produits.map((p) => [p.id, p]));

    const vendeurIds = [...new Set(produits.map((p) => p.vendeurId))];
    const [boutiques, vendeurs, fraisDe] = await Promise.all([
      vendeurIds.length
        ? Boutique.findAll({
          where: { vendeurId: { [Op.in]: vendeurIds } },
          attributes: ['vendeurId', 'nom', 'logo', 'statut'],
        })
        : [],
      vendeurIds.length
        ? Utilisateur.findAll({
          where: { id: { [Op.in]: vendeurIds } },
          attributes: ['id', 'statut', 'compteSupprime'],
        })
        : [],
      // Les frais de livraison du vendeur voyagent avec la ligne : sans eux,
      // l'application afficherait un total « hors livraison » et le client
      // découvrirait le supplément à la validation. Chaque vendeur fixe le
      // sien, l'application n'a donc aucun moyen de le deviner.
      FraisLivraisonService.montantsPour(vendeurIds),
    ]);
    const boutiqueDe = new Map(boutiques.map((b) => [b.vendeurId, b]));
    const vendeurDe = new Map(vendeurs.map((v) => [v.id, v]));

    // Stock par déclinaison : le panier doit dire « il n'en reste que 2 en
    // XL », pas « il en reste 40 » parce que les autres tailles sont pleines.
    const variantesDe = await VarianteService.pourProduits(
      lignes.map((l) => l.produitId),
    );

    const items = [];
    const indisponibles = [];

    for (const ligne of lignes) {
      const produit = parId.get(ligne.produitId);
      const boutique = produit ? boutiqueDe.get(produit.vendeurId) : null;
      const vendeur = produit ? vendeurDe.get(produit.vendeurId) : null;

      // La déclinaison que cette ligne vise, d'après les options choisies.
      // `null` quand le produit n'est pas décliné, ou quand aucune variante
      // ne correspond — on retombe alors sur le stock du produit.
      const variante = produit
        ? resoudreVariante(variantesDe.get(produit.id) || [], ligne.options)
        : null;

      const motif = PanierService._motifIndisponible(produit, boutique, vendeur, variante);
      if (motif) {
        indisponibles.push({
          cle: ligne.cle,
          produitId: ligne.produitId,
          nom: produit ? produit.nom : null,
          motif,
        });
        continue;
      }

      const promo = produit.prix_promo != null && Number(produit.prix_promo) < Number(produit.prix);
      const prix = Number(promo ? produit.prix_promo : produit.prix);
      // La quantité demandée ne peut pas dépasser le stock : elle est rabotée
      // ici plutôt qu'au paiement, où le client aurait déjà choisi son mode
      // de livraison et saisi son adresse.
      const stock = variante
        ? Math.max(0, parseInt(variante.quantite, 10) || 0)
        : produit.quantite;
      const quantite = Math.max(1, Math.min(ligne.quantite, stock));

      items.push({
        cle: ligne.cle,
        produitId: produit.id,
        nom: produit.nom,
        prix,
        prixBarre: promo ? Number(produit.prix) : null,
        image: produit.image || null,
        vendeurId: produit.vendeurId,
        vendeurNom: boutique ? boutique.nom : null,
        boutiqueLogo: boutique ? boutique.logo : null,
        // `null` quand ce vendeur n'a pas fixé de tarif : la livraison est
        // alors à convenir avec lui, et la commande n'en portera aucun.
        // À ne pas confondre avec 0, qui veut dire « livraison offerte ».
        fraisLivraison: fraisDe.has(produit.vendeurId) ? fraisDe.get(produit.vendeurId) : null,
        options: ligne.options || {},
        quantite,
        quantiteDemandee: ligne.quantite,
        stock,
        sousTotal: prix * quantite,
      });
    }

    return {
      items,
      indisponibles,
      nombreArticles: items.reduce((s, i) => s + i.quantite, 0),
      total: items.reduce((s, i) => s + i.sousTotal, 0),
    };
  }

  /** Pourquoi une ligne ne peut pas être commandée, ou null si elle le peut. */
  static _motifIndisponible(produit, boutique, vendeur, variante = null) {
    if (!produit) return 'retire';
    if (produit.statut !== 'approuve') return 'retire';
    if (vendeur && (vendeur.compteSupprime || vendeur.statut !== 'actif')) return 'boutique_fermee';
    if (boutique && boutique.statut !== 'actif') return 'boutique_fermee';
    if (!produit.disponible) return 'indisponible';
    // La déclinaison choisie prime sur le total : le boubou se vend encore,
    // mais plus en XL, et c'est du XL que cette ligne parle.
    if (variante) return Number(variante.quantite) <= 0 ? 'rupture' : null;
    if (Number(produit.quantite) <= 0) return 'rupture';
    return null;
  }

  /**
   * Remplace le panier du serveur par celui du téléphone.
   *
   * C'est le téléphone qui fait foi, et c'est voulu : l'écran du panier vit
   * là-bas, le client y coche, y change les quantités, y supprime des lignes
   * — y compris sans réseau. Un serveur qui « fusionnerait » à chaque envoi
   * ferait réapparaître les lignes que le client vient de supprimer.
   *
   * La fusion a lieu une seule fois, à la connexion : voir `fusionner`.
   */
  static async remplacer(acheteurId, lignesBrutes) {
    const lignes = normaliser(lignesBrutes);
    await sequelize.transaction(async (t) => {
      await PanierLigne.destroy({ where: { acheteurId }, transaction: t });
      if (lignes.length) {
        await PanierLigne.bulkCreate(
          lignes.map((l) => ({ ...l, acheteurId })),
          { transaction: t },
        );
      }
    });
    return PanierService.lire(acheteurId);
  }

  /**
   * Rapproche le panier du téléphone de celui du compte, à la connexion.
   *
   * ── POURQUOI LE MAXIMUM, ET NON LA SOMME ──
   *
   * Même article des deux côtés, 2 sur le téléphone et 3 sur le compte : la
   * somme donnerait 5, alors que le client n'en a jamais voulu que 3. Et
   * comme une connexion peut se rejouer (reconnexion automatique, changement
   * de jeton), la somme grossirait le panier à chaque fois. Le maximum, lui,
   * est stable : le rejouer ne change rien.
   */
  static async fusionner(acheteurId, lignesBrutes) {
    const locales = normaliser(lignesBrutes);
    if (!locales.length) return PanierService.lire(acheteurId);

    await sequelize.transaction(async (t) => {
      const existantes = await PanierLigne.findAll({
        where: { acheteurId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      const parCle = new Map(existantes.map((l) => [l.cle, l]));

      const aCreer = [];
      for (const locale of locales) {
        const deja = parCle.get(locale.cle);
        if (!deja) {
          if (parCle.size + aCreer.length >= MAX_LIGNES) break;
          aCreer.push({ ...locale, acheteurId });
        } else if (locale.quantite > deja.quantite) {
          deja.quantite = locale.quantite;
          await deja.save({ transaction: t });
        }
      }
      if (aCreer.length) {
        await PanierLigne.bulkCreate(aCreer, {
          transaction: t,
          // Deux appareils qui se connectent en même temps viseraient la même
          // clé : l'un passe, l'autre serait refusé par l'index unique. On
          // l'ignore plutôt que de faire échouer la connexion entière.
          ignoreDuplicates: true,
        });
      }
    });
    return PanierService.lire(acheteurId);
  }

  static async vider(acheteurId) {
    await PanierLigne.destroy({ where: { acheteurId } });
    return { items: [], indisponibles: [], nombreArticles: 0, total: 0 };
  }

  /**
   * Retire du panier les lignes qui viennent d'être commandées.
   *
   * Appelé après la création d'une commande : sans cela, le client retrouve
   * dans son panier, sur un autre appareil, ce qu'il a déjà payé.
   */
  static async retirerProduits(acheteurId, items) {
    if (!acheteurId || !Array.isArray(items) || !items.length) return;
    const cles = normaliser(items).map((l) => l.cle);
    if (!cles.length) return;
    try {
      await PanierLigne.destroy({ where: { acheteurId, cle: { [Op.in]: cles } } });
    } catch (err) {
      // Au mieux : une commande réussie ne doit pas échouer parce que le
      // panier n'a pas pu être nettoyé.
      logger.warn('[panier] nettoyage après commande impossible', { message: err.message });
    }
  }

  /**
   * Empreinte d'un panier : les lignes et leurs quantités, triées.
   *
   * Sert à la relance (voir `panierAbandonne.job`) : deux paniers de même
   * signature sont le même panier, donc le second ne mérite pas un second
   * rappel.
   */
  static signature(lignes) {
    const corps = [...lignes]
      .map((l) => `${l.cle}x${l.quantite}`)
      .sort()
      .join('|');
    return crypto.createHash('sha256').update(corps).digest('hex');
  }

  /** Nombre d'articles, pour la pastille de l'application. */
  static async compter(acheteurId) {
    const total = await PanierLigne.sum('quantite', { where: { acheteurId } });
    return Number(total) || 0;
  }
}

module.exports = PanierService;
module.exports.cleDe = cleDe;
module.exports.normaliser = normaliser;
module.exports.MAX_LIGNES = MAX_LIGNES;
