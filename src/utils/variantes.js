/**
 * STOCK PAR VARIANTE — la logique pure, sans base de données.
 *
 * Un produit « Boubou wax » décliné en S/M/L/XL et quatre couleurs n'a pas un
 * stock, il en a seize. Jusqu'ici `produit.quantite` était un nombre unique :
 * le vendeur annonçait 10 pièces, un client prenait le XL rouge qu'il n'avait
 * plus, payait, et la commande finissait annulée. C'est la première cause de
 * litige dans l'habillement.
 *
 * ── CE QU'ON SIGNE, ET POURQUOI CE N'EST PAS LA CLÉ ──
 *
 * Une combinaison est un objet `{ tailles: 'M', couleurs: 'Écru' }` : la clé
 * de la spécification, la valeur choisie. Mais le panier et la commande, eux,
 * gardent les LIBELLÉS tels que le client les a lus — `{ Tailles: 'M',
 * Couleurs: 'Écru' }` (voir `panierLigne.options`). Les deux côtés ne parlent
 * donc pas des mêmes clés, et rapprocher une ligne de sa variante par la clé
 * obligerait à traîner la table des libellés de la catégorie jusque dans la
 * transaction de commande.
 *
 * La signature ne retient donc QUE les valeurs, normalisées et triées :
 * `ecru|m`. Dans un même produit, deux spécifications ne proposent pas la
 * même valeur (une taille « M » et une couleur « M » n'existent pas
 * ensemble), et si cela arrivait les deux combinaisons seraient de toute
 * façon le même article aux yeux du client.
 *
 * ── CORRESPONDANCE PARTIELLE ──
 *
 * Une variante correspond à une ligne quand TOUTES ses valeurs sont dans les
 * options de la ligne — pas l'inverse. Un vendeur qui ne suit son stock que
 * par taille déclare `{ tailles: 'M' }` ; la ligne `{ Tailles: 'M',
 * Couleurs: 'Écru' }` tombe bien dessus. Quand plusieurs variantes
 * correspondent, la plus précise gagne (le plus de valeurs), puis la
 * signature départage — pour que deux lectures de la même commande donnent
 * toujours la même variante.
 */

// Au-delà, ce n'est plus un catalogue, c'est un tableur : 4 tailles × 5
// couleurs × 5 matières = 100. Le vendeur qui a davantage de références a
// besoin d'un import, pas d'un formulaire.
const MAX_VARIANTES = 100;

const ACCENTS = {
  à: 'a', â: 'a', ä: 'a', á: 'a', ã: 'a', å: 'a',
  ç: 'c',
  è: 'e', é: 'e', ê: 'e', ë: 'e',
  ì: 'i', í: 'i', î: 'i', ï: 'i',
  ñ: 'n',
  ò: 'o', ó: 'o', ô: 'o', ö: 'o', õ: 'o',
  ù: 'u', ú: 'u', û: 'u', ü: 'u',
  ÿ: 'y',
};

/** Minuscules, sans accents, espaces réduits : « Écru » et « ecru » sont un. */
function normaliser(valeur) {
  return String(valeur ?? '')
    .trim()
    .toLowerCase()
    .replace(/[àâäáãåçèéêëìíîïñòóôöõùúûüÿ]/g, (c) => ACCENTS[c] || c)
    .replace(/\s+/g, ' ');
}

/**
 * Les valeurs d'une combinaison ou d'options, normalisées, triées, sans
 * doublon ni vide.
 */
function valeursNormalisees(objet) {
  const vues = new Set();
  for (const valeur of Object.values(objet || {})) {
    // Une couleur arrive parfois en objet `{ code, nom }` : c'est son nom que
    // le client a lu et que le panier a retenu.
    const texte = (valeur && typeof valeur === 'object')
      ? (valeur.nom || valeur.code || '')
      : valeur;
    const n = normaliser(texte);
    if (n) vues.add(n);
  }
  return [...vues].sort();
}

/** La signature d'une combinaison : `ecru|m`. Vide si rien à signer. */
function signature(combinaison) {
  return valeursNormalisees(combinaison).join('|');
}

/**
 * La variante d'une ligne, d'après les options choisies par le client.
 *
 * @param {Array} variantes  objets portant au moins `{ combinaison }`
 * @param {Object} options   `{ Tailles: 'M', Couleurs: 'Écru' }`
 * @returns {Object|null}    la variante la plus précise, ou `null`
 */
function resoudreVariante(variantes, options) {
  const choisies = new Set(valeursNormalisees(options));
  if (!Array.isArray(variantes) || variantes.length === 0) return null;

  let gagnante = null;
  let meilleurScore = -1;
  let meilleureSignature = null;

  for (const variante of variantes) {
    const valeurs = valeursNormalisees(variante?.combinaison);
    // Une variante sans valeur correspondrait à tout : elle ne veut rien dire.
    if (valeurs.length === 0) continue;
    if (!valeurs.every((v) => choisies.has(v))) continue;

    const sign = valeurs.join('|');
    if (valeurs.length > meilleurScore
      || (valeurs.length === meilleurScore && sign < meilleureSignature)) {
      gagnante = variante;
      meilleurScore = valeurs.length;
      meilleureSignature = sign;
    }
  }
  return gagnante;
}

/**
 * Les valeurs que la fiche produit propose, par clé de spécification.
 * `{ tailles: ['S','M'], couleurs: ['Écru'] }` — les couleurs réduites à leur
 * nom, puisque c'est le nom qui circule.
 */
function valeursDesAttributs(attributs) {
  const parCle = {};
  for (const [cle, valeur] of Object.entries(attributs || {})) {
    if (!Array.isArray(valeur)) continue;
    const valeurs = valeur
      .map((v) => (v && typeof v === 'object') ? (v.nom || v.code || '') : v)
      .map((v) => String(v ?? '').trim())
      .filter(Boolean);
    if (valeurs.length) parCle[cle] = valeurs;
  }
  return parCle;
}

/**
 * Nettoie et contrôle les variantes reçues du vendeur.
 *
 * Refuse plutôt que de corriger en silence : une variante dont la valeur ne
 * figure plus dans les attributs est un stock que personne ne pourra jamais
 * acheter, et le vendeur doit l'apprendre maintenant, pas en lisant ses
 * ventes dans trois semaines.
 *
 * @returns {{ variantes: Array, erreurs: string[] }}
 */
function preparerVariantes(attributs, brutes) {
  const erreurs = [];
  if (brutes == null || brutes === '') return { variantes: null, erreurs };

  // Le formulaire produit est en multipart (il porte une image) : la liste
  // arrive donc en texte JSON, comme `attributs` et `prix_devises`.
  if (typeof brutes === 'string') {
    try {
      brutes = JSON.parse(brutes);
    } catch {
      return { variantes: null, erreurs: ['Variantes illisibles.'] };
    }
    if (brutes == null) return { variantes: null, erreurs };
  }

  if (!Array.isArray(brutes)) {
    return { variantes: null, erreurs: ['Les variantes doivent être une liste.'] };
  }
  if (brutes.length === 0) return { variantes: [], erreurs };
  if (brutes.length > MAX_VARIANTES) {
    erreurs.push(`Pas plus de ${MAX_VARIANTES} variantes par produit.`);
    return { variantes: null, erreurs };
  }

  const permises = valeursDesAttributs(attributs);
  const connues = new Set();
  for (const valeurs of Object.values(permises)) {
    for (const v of valeurs) connues.add(normaliser(v));
  }

  const variantes = [];
  const signatures = new Set();

  for (const brute of brutes) {
    const combinaison = {};
    for (const [cle, valeur] of Object.entries(brute?.combinaison || {})) {
      const texte = (valeur && typeof valeur === 'object')
        ? (valeur.nom || valeur.code || '')
        : valeur;
      const propre = String(texte ?? '').trim();
      if (propre) combinaison[cle] = propre;
    }

    const valeurs = valeursNormalisees(combinaison);
    if (valeurs.length === 0) {
      erreurs.push('Une variante sans aucune option a été ignorée.');
      continue;
    }

    const inconnue = valeurs.find((v) => !connues.has(v));
    if (inconnue) {
      erreurs.push(`La variante « ${Object.values(combinaison).join(' / ')} » utilise une option que le produit ne propose pas.`);
      continue;
    }

    const sign = valeurs.join('|');
    if (signatures.has(sign)) {
      erreurs.push(`La variante « ${Object.values(combinaison).join(' / ')} » est en double.`);
      continue;
    }
    signatures.add(sign);

    const brut = Number(brute?.quantite);
    const quantite = Number.isFinite(brut) ? Math.max(0, Math.trunc(brut)) : 0;

    variantes.push({ combinaison, signature: sign, quantite });
  }

  return { variantes: erreurs.length ? null : variantes, erreurs };
}

/** Le stock total d'un produit décliné : la somme de ses variantes. */
function stockTotal(variantes) {
  return (variantes || []).reduce(
    (somme, v) => somme + Math.max(0, parseInt(v.quantite, 10) || 0), 0,
  );
}

/**
 * Le stock disponible pour chaque valeur proposée, pour griser « XL » sur la
 * fiche quand il n'en reste plus : `{ 'M': 4, 'XL': 0 }`, par NOM affiché.
 *
 * Une valeur cumule toutes les variantes qui la portent : s'il reste un
 * « M / Écru », « M » est encore achetable.
 */
function stockParValeur(attributs, variantes) {
  const parValeur = {};
  if (!Array.isArray(variantes) || variantes.length === 0) return parValeur;

  for (const valeurs of Object.values(valeursDesAttributs(attributs))) {
    for (const valeur of valeurs) {
      const n = normaliser(valeur);
      let total = 0;
      let portee = false;
      for (const variante of variantes) {
        if (!valeursNormalisees(variante?.combinaison).includes(n)) continue;
        portee = true;
        total += Math.max(0, parseInt(variante.quantite, 10) || 0);
      }
      // Une valeur qu'aucune variante ne porte n'est pas « en rupture » :
      // elle n'est simplement pas suivie. La taire vaut mieux que de barrer
      // un article que le vendeur a en stock.
      if (portee) parValeur[valeur] = total;
    }
  }
  return parValeur;
}

module.exports = {
  MAX_VARIANTES,
  normaliser,
  valeursNormalisees,
  signature,
  resoudreVariante,
  valeursDesAttributs,
  preparerVariantes,
  stockTotal,
  stockParValeur,
};
