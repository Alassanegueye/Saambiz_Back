/**
 * Le nuancier des couleurs de produits : les teintes proposées au vendeur.
 *
 * ── CE QUE CE NUANCIER N'EST PAS ──
 *
 * Il n'a rien à voir avec les couleurs du thème de l'application, ni avec
 * `boutique.couleur_theme`. Ce sont ici des données commerciales : la teinte
 * d'un boubou, pas celle d'un bouton. Les deux ne doivent jamais être
 * confondues, et aucune valeur de ce fichier ne doit servir à peindre une
 * interface.
 *
 * ── POURQUOI UNE LISTE, ALORS QUE LE SERVEUR ACCEPTE TOUT HEX ──
 *
 * `nettoyerCouleurs` (services/categories/specifications.js) accepte
 * n'importe quel `#rrggbb` : la liste ne restreint rien, elle PROPOSE. Sans
 * elle, chaque vendeur nommerait ses teintes à sa façon et le client
 * retrouverait « rouge », « Rouge vif » et « bordeaux » pour la même étoffe
 * — précisément ce que le type `couleurs` est venu corriger.
 *
 * Le vendeur garde la main : il réécrit le nom, et « Autre couleur » ouvre
 * un sélecteur libre pour une teinte qui n'est pas ici.
 *
 * ── CE FICHIER EST RECOPIÉ DANS L'APPLICATION MOBILE ──
 *
 * `Saambiz_Mobile/lib/features/categories/data/nuancier.dart` en tient la
 * même liste, dans le même ordre. Recopiée et non téléchargée, pour que le
 * formulaire produit marche même quand la configuration n'a pas pu être
 * chargée — comme la liste des devises.
 *
 * LES DEUX FICHIERS SE MODIFIENT ENSEMBLE. Une teinte ajoutée ici et oubliée
 * là-bas ne se voit pas : le vendeur sur téléphone ne la verra simplement
 * jamais, sans le moindre message d'erreur.
 *
 * Les codes sont ceux que le tableau de bord vendeur proposait déjà, pour
 * qu'une teinte choisie hier reste exactement la même aujourd'hui.
 */

const NUANCIER = [
  { code: '#000000', nom: 'Noir' },
  { code: '#ffffff', nom: 'Blanc' },
  { code: '#aaa9ad', nom: 'Argenté' },
  { code: '#808080', nom: 'Gris' },
  { code: '#c0392b', nom: 'Rouge' },
  { code: '#7f1d1d', nom: 'Bordeaux' },
  { code: '#e67e22', nom: 'Orange' },
  { code: '#ff7f50', nom: 'Corail' },
  { code: '#f1c40f', nom: 'Jaune' },
  { code: '#f2b705', nom: 'Ocre' },
  { code: '#b8860b', nom: 'Doré' },
  { code: '#27ae60', nom: 'Vert' },
  { code: '#145a32', nom: 'Vert foncé' },
  { code: '#8a7f4a', nom: 'Kaki' },
  { code: '#14b8a6', nom: 'Turquoise' },
  { code: '#2980b9', nom: 'Bleu' },
  { code: '#7dd3fc', nom: 'Bleu ciel' },
  { code: '#0d1b3d', nom: 'Bleu nuit' },
  { code: '#8e44ad', nom: 'Violet' },
  { code: '#5b2a4e', nom: 'Prune' },
  { code: '#ff9ff3', nom: 'Rose' },
  { code: '#795548', nom: 'Marron' },
  { code: '#c19a6b', nom: 'Camel' },
  { code: '#d2b48c', nom: 'Beige' },
  { code: '#f5f0e1', nom: 'Écru' },
];

/** Les codes du nuancier, en minuscules, pour une recherche rapide. */
const CODES = new Set(NUANCIER.map((t) => t.code));

/**
 * Le nom que porte un code du nuancier, ou `null`.
 *
 * Sert à proposer un nom, jamais à l'imposer : ce que le vendeur a écrit
 * fait foi.
 */
function nomDuCode(code) {
  const c = String(code || '').trim().toLowerCase();
  return NUANCIER.find((t) => t.code === c)?.nom || null;
}

module.exports = { NUANCIER, CODES, nomDuCode };
