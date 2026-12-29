// utils/csv.js
//
// Un analyseur de CSV, écrit ici plutôt qu'installé.
//
// ── POURQUOI PAS UNE BIBLIOTHÈQUE ──
//
// Le besoin tient en soixante lignes : lire un fichier que le vendeur a
// exporté d'Excel ou de Google Sheets. Les bibliothèques du domaine
// apportent les flux, les transformations, les en-têtes dynamiques et leurs
// propres avis de sécurité — pour un seul appel, sur un fichier d'un
// mégaoctet déjà entièrement en mémoire. Ce qui suit est ce dont l'import a
// besoin, et rien d'autre.
//
// ── LES TROIS PIÈGES QUI COMPTENT VRAIMENT ──
//
// Ils viennent tous du même endroit : le vendeur n'exporte pas un CSV, il
// exporte « le CSV d'Excel en français ».
//
//  1. LE SÉPARATEUR EST UN POINT-VIRGULE. Excel en version française écrit
//     `nom;prix` et non `nom,prix`, parce que la virgule est déjà le
//     séparateur décimal. Un analyseur qui ne lit que la virgule rend UNE
//     colonne par ligne, et le vendeur voit « colonne prix manquante » sur un
//     fichier où elle est bien là.
//  2. LE FICHIER COMMENCE PAR UN BOM. Excel préfixe ses exports UTF-8 de
//     trois octets invisibles. Sans les retirer, la première colonne
//     s'appelle « \uFEFFnom » et n'est jamais reconnue — une erreur
//     introuvable, puisque le fichier a l'air parfait à l'écran.
//  3. UN CHAMP ENTRE GUILLEMETS PEUT CONTENIR LE SÉPARATEUR, ET MÊME UN
//     RETOUR À LA LIGNE. Une description de produit en contient souvent.
//     Découper bêtement sur le séparateur casse la ligne en deux et décale
//     toutes les colonnes suivantes.

/** Les trois octets qu'Excel pose devant ses exports UTF-8. */
const BOM = '\uFEFF';

/**
 * Le séparateur du fichier, deviné sur sa PREMIÈRE ligne.
 *
 * Sur l'en-tête seulement, et non sur tout le fichier : une description
 * contenant « rouge, taille L » ferait pencher la balance vers la virgule
 * alors que le fichier est en point-virgule.
 */
function devinerSeparateur(premiereLigne) {
  const virgules = (premiereLigne.match(/,/g) || []).length;
  const pointsVirgules = (premiereLigne.match(/;/g) || []).length;
  const tabulations = (premiereLigne.match(/\t/g) || []).length;
  if (tabulations > virgules && tabulations > pointsVirgules) return '\t';
  // À égalité, la virgule : c'est le CSV de la norme, et c'est ce que
  // produisent Google Sheets et les exports d'autres plateformes.
  return pointsVirgules > virgules ? ';' : ',';
}

/**
 * Découpe un texte CSV en tableau de lignes, chaque ligne en tableau de
 * champs. Les guillemets sont retirés, `""` devient `"`.
 *
 * Les lignes entièrement vides sont ignorées : un export se termine presque
 * toujours par un retour à la ligne, et une dernière ligne vide serait
 * rapportée au vendeur comme « ligne 201 : nom manquant ».
 */
function analyser(texte) {
  const contenu = String(texte || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!contenu.trim()) return [];

  const separateur = devinerSeparateur(contenu.split('\n')[0]);

  const lignes = [];
  let champs = [];
  let champ = '';
  let dansGuillemets = false;

  for (let i = 0; i < contenu.length; i += 1) {
    const c = contenu[i];

    if (dansGuillemets) {
      if (c === '"') {
        // Deux guillemets de suite à l'intérieur d'un champ : c'est un
        // guillemet littéral, pas la fin du champ.
        if (contenu[i + 1] === '"') {
          champ += '"';
          i += 1;
        } else {
          dansGuillemets = false;
        }
      } else {
        champ += c;
      }
      continue;
    }

    if (c === '"' && champ === '') {
      dansGuillemets = true;
    } else if (c === separateur) {
      champs.push(champ.trim());
      champ = '';
    } else if (c === '\n') {
      champs.push(champ.trim());
      lignes.push(champs);
      champs = [];
      champ = '';
    } else {
      champ += c;
    }
  }

  // La dernière ligne, quand le fichier ne finit pas par un retour.
  if (champ !== '' || champs.length) {
    champs.push(champ.trim());
    lignes.push(champs);
  }

  return lignes.filter((l) => l.some((v) => v !== ''));
}

/**
 * Normalise un intitulé de colonne : minuscules, sans accents, sans
 * ponctuation ni espaces.
 *
 * « Prix de vente (FCFA) », « prix_de_vente » et « PRIX DE VENTE » deviennent
 * tous `prixdevente`. Sans cela, le vendeur qui a renommé ses colonnes à sa
 * façon — ou qui a simplement laissé un espace de trop — voit son import
 * refusé pour une raison qu'il ne peut pas deviner.
 */
function normaliserEntete(valeur) {
  return String(valeur || '')
    .replace(new RegExp(BOM, 'g'), '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

module.exports = { analyser, normaliserEntete, devinerSeparateur, BOM };
