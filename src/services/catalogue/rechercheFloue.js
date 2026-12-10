const { literal } = require('sequelize');
const sequelize = require('../../config/db');
const logger = require('../../utils/logger');

/**
 * Recherche tolérante aux fautes de frappe.
 *
 * ── POURQUOI CE MODULE EXISTE SÉPARÉMENT ──
 *
 * Il tient deux choses que le service du catalogue n'a pas à connaître :
 *
 *  1. **pg_trgm est peut-être absent.** `CREATE EXTENSION` demande des droits
 *     que certains hébergeurs refusent. Le module interroge la base une fois,
 *     retient la réponse, et rend des conditions SQL qui marchent dans les
 *     deux cas. Le catalogue, lui, appelle la même fonction sans savoir.
 *
 *  2. **Le SQL est écrit à la main.** Sequelize ne sait pas exprimer
 *     `similarity()`. Qui dit littéral dit échappement à la main, et un seul
 *     endroit où se tromper vaut mieux que quatre.
 */

// ── Ressemblance de MOT, et non de chaîne entière ────────────────────────────
//
// pg_trgm offre deux mesures, et le choix entre les deux décide si la
// fonctionnalité marche ou non. Mesuré sur la base, avec « chaussre » :
//
//   similarity('chaussre', 'Chaussure de sport homme')       → 0,259
//   word_similarity('chaussre', 'Chaussure de sport homme')  → 0,667
//
// `similarity` compare les deux chaînes ENTIÈRES : plus le nom du produit est
// long, plus le score s'effondre, quelle que soit la qualité de la
// correspondance. Un seuil assez bas pour l'attraper ramasserait n'importe
// quoi. C'est une impasse, et c'est le piège classique de pg_trgm.
//
// `word_similarity` cherche le MEILLEUR passage du texte : exactement la
// question posée — « ce que le client a tapé se retrouve-t-il quelque part
// dans ce nom ? ». L'opérateur correspondant est `<%`, et il utilise l'index
// GIN comme `%`.
//
// ── LE SEUIL ──
//
// Relevé sur les produits de test : les bonnes correspondances tombent entre
// 0,571 et 1,000 ; les fausses à 0,286 (« samsng » contre « Sandales en
// cuir »). 0,45 est au milieu du vide qui sépare les deux, avec de la marge
// des deux côtés. Réglable sans redéploiement.
const SEUIL = (() => {
  const brut = Number(process.env.RECHERCHE_SEUIL_RESSEMBLANCE);
  return Number.isFinite(brut) && brut > 0 && brut < 1 ? brut : 0.45;
})();

// En dessous, la ressemblance n'a pas de sens : sur deux ou trois lettres,
// tout ressemble à tout. Ces requêtes-là restent littérales.
const LONGUEUR_MINIMALE = 4;

let etat = null; // null = pas encore demandé ; true/false = réponse retenue

/**
 * pg_trgm est-il installé ? La question n'est posée à PostgreSQL qu'une fois.
 *
 * Une extension ne s'installe ni ne se désinstalle en cours de route : la
 * retenir évite une requête à chaque recherche. En cas d'erreur (base
 * injoignable au démarrage), on répond non et on retentera au prochain appel
 * — mieux vaut une recherche stricte qu'une recherche en panne.
 */
async function disponible() {
  if (etat !== null) return etat;
  try {
    const [lignes] = await sequelize.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm' LIMIT 1",
    );
    etat = lignes.length > 0;
    logger.info(`[recherche] tolérance aux fautes : ${etat ? 'active' : 'indisponible'}`);
    return etat;
  } catch (err) {
    logger.warn('[recherche] état de pg_trgm indéterminé', { message: err.message });
    return false;
  }
}

/** Remet le module à zéro. Pour les tests seulement. */
function oublier() {
  etat = null;
}

/** `%mot%` échappé pour ILIKE : les jokers saisis par le client sont du texte. */
function motifLike(q) {
  return `%${String(q).replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
}

/**
 * Les conditions de recherche, mot pour mot, selon ce que la base sait faire.
 *
 * @param {string} q        la saisie du client, déjà bornée en longueur
 * @param {boolean} flou    le résultat de `disponible()`
 * @returns {{ motif: string, ressemblance: object|null, pertinence: object|null }}
 *   `motif` est le `%texte%` échappé pour ILIKE ; `ressemblance` est la
 *   condition à ajouter au `[Op.or]` ; `pertinence` est l'expression de tri à
 *   utiliser QUAND le client n'a pas choisi le sien. Les deux dernières sont
 *   nulles si la base ne sait pas mesurer la ressemblance, ou si la saisie est
 *   trop courte pour que cela ait un sens.
 */
function conditions(q, flou) {
  const motif = motifLike(q);

  if (!flou || q.length < LONGUEUR_MINIMALE) {
    return { motif, ressemblance: null, pertinence: null };
  }

  // `sequelize.escape` pose les quotes et double celles de la saisie : une
  // recherche « l'été » ne doit pas fermer la chaîne SQL.
  const texte = sequelize.escape(q);

  // `<%` est l'opérateur de `word_similarity`, et c'est LUI qui utilise
  // l'index GIN — écrire `word_similarity(a, b) > seuil` ferait un parcours
  // complet de la table. L'ordre des opérandes compte : la SAISIE à gauche,
  // le texte cherché à droite. Le seuil est une variable de session, posée
  // par `appliquerSeuil()` avant la requête.
  const ressemblance = literal(
    `(${texte} <% "Produit"."nom" OR ${texte} <% "Produit"."marque")`,
  );

  // Le meilleur des deux scores décide du rang : un produit dont la marque
  // colle doit remonter autant qu'un produit dont le nom colle.
  const pertinence = literal(
    `GREATEST(word_similarity(${texte}, "Produit"."nom"), `
    + `COALESCE(word_similarity(${texte}, "Produit"."marque"), 0))`,
  );

  return { motif, ressemblance, pertinence };
}

/**
 * Pose le seuil de l'opérateur `<%` pour la session en cours.
 *
 * Indispensable : sans cela PostgreSQL applique son défaut de 0,6, et le
 * réglage ci-dessus ne servirait à rien.
 *
 * Attention au réglage visé : `set_limit()` règle le seuil de `%`
 * (`similarity`), pas celui de `<%`. Celui de `<%` est le paramètre
 * `pg_trgm.word_similarity_threshold`, et c'est bien lui qu'il faut poser —
 * sans quoi le seuil semble réglé et ne l'est pas.
 *
 * Le réglage vaut pour la connexion, et le pool en recycle : on le repose
 * donc avant chaque recherche floue. Un aller-retour, contre des résultats
 * silencieusement faux.
 */
async function appliquerSeuil(transaction) {
  try {
    await sequelize.query("SELECT set_config('pg_trgm.word_similarity_threshold', :seuil, false)", {
      replacements: { seuil: String(SEUIL) },
      ...(transaction ? { transaction } : {}),
    });
    return true;
  } catch (err) {
    logger.warn('[recherche] seuil de ressemblance non appliqué', { message: err.message });
    return false;
  }
}

module.exports = {
  disponible, conditions, appliquerSeuil, motifLike, oublier,
  SEUIL, LONGUEUR_MINIMALE,
};
