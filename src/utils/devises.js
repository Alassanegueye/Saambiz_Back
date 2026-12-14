/**
 * Les devises dans lesquelles un vendeur peut AFFICHER un second prix.
 *
 * ── CE QUE CES PRIX NE SONT PAS ──
 *
 * Ils ne servent jamais à encaisser. Le franc CFA reste la seule devise de
 * la transaction : le panier, la commande, le paiement et la facture lisent
 * `produit.prix`, et rien d'autre. Un prix en euros est une indication pour
 * un client de la diaspora, affichée à côté du prix en francs — pas une
 * option de paiement.
 *
 * C'est aussi pourquoi le vendeur saisit chaque montant à la main, sans
 * conversion automatique : un taux de change changerait les prix affichés
 * tout seul, du jour au lendemain, sans que personne l'ait décidé.
 *
 * ── POURQUOI UNE LISTE FERMÉE ──
 *
 * `devise` finit à l'écran, dans l'application et sur le site public. Une
 * saisie libre y laisserait passer des codes inventés, et le symbole
 * afficherait n'importe quoi. Les codes suivent la norme ISO 4217.
 *
 * XOF n'y est pas : c'est le franc CFA, déjà porté par `produit.prix`.
 */

const DEVISES = {
  EUR: { nom: 'Euro', symbole: '€' },
  USD: { nom: 'Dollar américain', symbole: '$' },
  GBP: { nom: 'Livre sterling', symbole: '£' },
  CAD: { nom: 'Dollar canadien', symbole: 'CA$' },
  CHF: { nom: 'Franc suisse', symbole: 'CHF' },
  AED: { nom: 'Dirham des Émirats', symbole: 'AED' },
  SAR: { nom: 'Riyal saoudien', symbole: 'SAR' },
  MAD: { nom: 'Dirham marocain', symbole: 'MAD' },
  XAF: { nom: 'Franc CFA (Afrique centrale)', symbole: 'FCFA' },
  NGN: { nom: 'Naira', symbole: '₦' },
  GHS: { nom: 'Cedi ghanéen', symbole: 'GH₵' },
  GMD: { nom: 'Dalasi gambien', symbole: 'D' },
  MRU: { nom: 'Ouguiya mauritanien', symbole: 'UM' },
  CNY: { nom: 'Yuan', symbole: '¥' },
  TRY: { nom: 'Livre turque', symbole: '₺' },
};

/**
 * Nombre de prix en devises par produit.
 *
 * Six valent déjà une fiche produit chargée ; au-delà, la liste se lit moins
 * bien qu'elle n'informe, et une fiche sans limite serait un champ libre
 * ouvert dans un JSONB.
 */
const MAX_PRIX_DEVISES = 6;

/** Deux décimales au plus : aucune devise d'ici n'en demande davantage. */
function arrondir(montant) {
  return Math.round(montant * 100) / 100;
}

/**
 * Ramène ce que le vendeur a envoyé à une liste propre, ou lève.
 *
 * Accepte le tableau tel quel ou sa forme JSON : le formulaire produit part
 * en multipart, où tout arrive en chaîne.
 *
 * Retourne `null` pour « aucun prix en devise » — y compris pour une liste
 * vide, qui est la façon dont le vendeur les retire.
 *
 * @throws {Error} message lisible par le vendeur, à envelopper par l'appelant.
 */
function normaliserPrixDevises(valeur) {
  if (valeur === undefined) return undefined;
  if (valeur === null || valeur === '') return null;

  let liste = valeur;
  if (typeof liste === 'string') {
    try {
      liste = JSON.parse(liste);
    } catch {
      throw new Error('Prix en devises : format illisible.');
    }
  }
  if (!Array.isArray(liste)) throw new Error('Prix en devises : liste attendue.');
  if (!liste.length) return null;
  if (liste.length > MAX_PRIX_DEVISES) {
    throw new Error(`Prix en devises : ${MAX_PRIX_DEVISES} au plus.`);
  }

  const vues = new Set();
  const propre = liste.map((entree) => {
    if (!entree || typeof entree !== 'object') {
      throw new Error('Prix en devises : entrée invalide.');
    }
    const devise = String(entree.devise ?? '').trim().toUpperCase();
    if (!DEVISES[devise]) {
      throw new Error(`Devise inconnue : ${devise || '(vide)'}.`);
    }
    if (vues.has(devise)) {
      throw new Error(`${devise} : un seul prix par devise.`);
    }
    vues.add(devise);

    const prix = Number(entree.prix);
    if (!Number.isFinite(prix) || prix <= 0) {
      throw new Error(`${devise} : prix invalide.`);
    }
    return { devise, prix: arrondir(prix) };
  });

  return propre;
}

/**
 * Forme d'affichage : le code, le montant, et de quoi l'écrire sans que
 * chaque client (application, site) refasse sa propre table de symboles.
 */
function prixDevisesPublics(brut) {
  if (!Array.isArray(brut)) return [];
  return brut
    .filter((e) => e && DEVISES[e.devise] && Number.isFinite(Number(e.prix)))
    .map((e) => ({
      devise: e.devise,
      prix: Number(e.prix),
      symbole: DEVISES[e.devise].symbole,
      nom: DEVISES[e.devise].nom,
    }));
}

module.exports = {
  DEVISES,
  MAX_PRIX_DEVISES,
  normaliserPrixDevises,
  prixDevisesPublics,
};
