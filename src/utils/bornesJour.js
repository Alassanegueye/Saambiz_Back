/**
 * Les bornes d'une période écrite en jours, telle qu'elle arrive dans une
 * URL : `?du=2026-12-01&au=2026-12-14`.
 *
 * Un jour n'est pas un instant. `au=2026-12-14` désigne le 14 tout entier,
 * et ce qui est arrivé à 23 h 59 ce jour-là doit être gardé : la borne haute
 * est donc le début du jour SUIVANT, exclue. C'est la faute classique de ce
 * genre de filtre, et elle est silencieuse — on ne la remarque qu'en
 * cherchant quelque chose qu'on sait être là.
 *
 * Partagé par la liste des notifications et celle des conversations, qui
 * acceptent la même paire de paramètres et doivent l'entendre pareil.
 */

const FORMAT_JOUR = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `AAAA-MM-JJ` en Date, à minuit UTC, décalée de [joursEnPlus].
 * `null` si la valeur n'est pas un jour lisible — un paramètre d'URL
 * incompréhensible est ignoré, jamais transmis à PostgreSQL.
 *
 * @param {string} valeur
 * @param {number} [joursEnPlus]
 * @returns {Date|null}
 */
function jour(valeur, joursEnPlus = 0) {
  if (!FORMAT_JOUR.test(String(valeur || ''))) return null;
  const d = new Date(`${valeur}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + joursEnPlus);
  return d;
}

/**
 * Le couple (début inclus, fin exclue) d'une période, chacun pouvant être
 * `null`. Le Sénégal vit à UTC toute l'année : le jour civil et le jour UTC
 * y coïncident, et aucune conversion de fuseau n'est nécessaire.
 *
 * @returns {{ debut: Date|null, fin: Date|null }}
 */
function bornesJour(du, au) {
  return { debut: jour(du, 0), fin: jour(au, 1) };
}

module.exports = { jour, bornesJour, FORMAT_JOUR };
