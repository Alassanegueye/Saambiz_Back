/**
 * Aucun modèle ne déclare d'index sur une colonne ajoutée par migration.
 *
 * ── CE QUE CE TEST EMPÊCHE, ET CE QUE ÇA A COÛTÉ ──
 *
 * `bootstrap.js` appelle `sequelize.sync({ force: false })` (ligne 38) AVANT
 * `migrate()` (ligne 43). Sur une base qui existe déjà, `sync` ne touche pas
 * aux colonnes — mais il RÉCONCILIE LES INDEX : il lit ceux de la table et
 * crée ceux qui manquent.
 *
 * Déclarer dans un modèle un index sur une colonne qu'une migration ajoute
 * revient donc à demander `CREATE INDEX` sur une colonne qui n'existe pas
 * encore. PostgreSQL refuse, `sync` lève, `bootstrap` sort en 1, et le
 * `command` du compose (`node src/seed/bootstrap.js && node src/server.js`)
 * court-circuite : le serveur ne démarre jamais. Le conteneur redémarre en
 * boucle et Nginx rend 502 sur TOUTE l'API.
 *
 * Ce n'est pas une hypothèse. `{ fields: ['famille'] }` dans
 * `refreshToken.model.js` a coupé la production du 2026-12-04 17h26 au
 * 2026-12-06, et a fait échouer trois déploiements de suite, chacun avec la
 * même ligne :
 *
 *   [bootstrap] Échec de la préparation de la base column "famille" does not exist
 *
 * Le défaut est invisible en test et en développement, parce qu'une base
 * neuve voit `sync` créer la table AVEC la colonne — elle est dans les
 * attributs du modèle. Il ne se manifeste que sur une base qui existait
 * avant la migration : exactement la production, et elle seule.
 *
 * ── CE QUE CE TEST NE FAIT PAS ──
 *
 * Il ne lance aucune base de données : il compare deux textes, les
 * déclarations `indexes` des modèles et les `ADD COLUMN` des migrations. Il
 * vaut donc aussi en intégration continue, où aucun PostgreSQL ne tourne —
 * et c'est volontaire, puisque c'est précisément l'absence de base qui
 * masquait le défaut.
 */
const fs = require('fs');
const path = require('path');

const RACINE = path.join(__dirname, '..', '..');
const DOSSIER_MIGRATIONS = path.join(RACINE, 'migrations');
const DOSSIER_MODELES = path.join(RACINE, 'src', 'models');

/**
 * Les colonnes que les migrations ajoutent, par table.
 *
 * On ne retient que `ADD COLUMN` : une colonne présente dès le `CREATE TABLE`
 * d'une migration est créée en même temps que la table, donc jamais absente
 * au moment où `sync` réconcilie les index.
 */
function colonnesAjouteesParMigration() {
  const parTable = new Map();
  for (const fichier of fs.readdirSync(DOSSIER_MIGRATIONS).filter((f) => f.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(DOSSIER_MIGRATIONS, fichier), 'utf8');
    const motif = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?[\s\S]*?ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/gi;
    for (const m of sql.matchAll(motif)) {
      const table = m[1].toLowerCase();
      if (!parTable.has(table)) parTable.set(table, new Map());
      parTable.get(table).set(m[2].toLowerCase(), fichier);
    }
  }
  return parTable;
}

/** Les index déclarés par les modèles, par table, lus sans charger Sequelize. */
function indexDeclaresParModele() {
  const trouves = [];
  for (const fichier of fs.readdirSync(DOSSIER_MODELES).filter((f) => f.endsWith('.model.js'))) {
    const source = fs.readFileSync(path.join(DOSSIER_MODELES, fichier), 'utf8');

    const tableM = source.match(/tableName:\s*'([^']+)'/);
    if (!tableM) continue;
    const table = tableM[1].toLowerCase();

    // Le bloc `indexes: [ … ]`, commentaires compris — on les retire ensuite,
    // sans quoi une colonne citée dans une explication serait prise pour une
    // déclaration (ce fichier-ci en donne l'exemple dans refreshToken).
    const blocM = source.match(/indexes:\s*\[([\s\S]*?)\n\s*\]/);
    if (!blocM) continue;
    const bloc = blocM[1].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

    for (const m of bloc.matchAll(/fields:\s*\[([^\]]*)\]/g)) {
      for (const brut of m[1].split(',')) {
        const champ = brut.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
        if (champ) trouves.push({ fichier, table, champ });
      }
    }
  }
  return trouves;
}

/**
 * Les cas antérieurs, tolérés — et pourquoi ils ne coupent rien.
 *
 * `boutique.slug` est ajouté par `20260703_adaptation_jendal.sql`, appliquée
 * depuis juillet sur toutes les bases en service. La colonne existe donc
 * partout au moment où `sync` réconcilie les index : il la trouve, crée
 * l'index s'il manque, et rien n'échoue. Ce n'est pas un danger ACTIF, c'est
 * le même motif rattrapé par le temps.
 *
 * Il redeviendrait dangereux sur une base restaurée d'une sauvegarde
 * antérieure à juillet — le serveur refuserait alors de démarrer, comme pour
 * `famille`. Si ce cas se présente, la correction est la même : retirer
 * l'index du modèle, et le laisser à la migration.
 *
 * Cette liste ne doit pas grandir. Une colonne ajoutée par une migration
 * RÉCENTE n'a rien à faire ici : le temps ne l'a pas encore rattrapée, et
 * c'est exactement la situation qui a coupé la production.
 */
const TOLERES = new Set(['boutique.slug']);

describe('Index des modèles contre colonnes de migration', () => {
  const ajoutees = colonnesAjouteesParMigration();
  const declares = indexDeclaresParModele();

  it('la lecture des deux côtés a bien trouvé quelque chose', () => {
    // Garde-fou du test lui-même : si une refonte change le format des
    // modèles ou des migrations, les expressions ci-dessus rendraient des
    // listes vides et le test passerait au vert sans rien vérifier.
    expect(ajoutees.size).toBeGreaterThan(0);
    expect(declares.length).toBeGreaterThan(0);
    expect(ajoutees.get('refresh_token')?.has('famille')).toBe(true);
  });

  it('aucun index de modèle ne porte sur une colonne ajoutée par migration', () => {
    const fautifs = declares
      .filter(({ table, champ }) => ajoutees.get(table)?.has(champ))
      .filter(({ table, champ }) => !TOLERES.has(`${table}.${champ}`))
      .map(({ fichier, table, champ }) => `${fichier} : index sur ${table}.${champ}`
        + ` — colonne ajoutée par ${ajoutees.get(table).get(champ)}`);

    expect(fautifs).toEqual([]);
  });

  it('les tolérances ne couvrent que des colonnes réellement anciennes', () => {
    // Une tolérance qui survivrait à la disparition de sa migration
    // deviendrait un trou silencieux dans le garde-fou.
    for (const cle of TOLERES) {
      const [table, champ] = cle.split('.');
      expect(ajoutees.get(table)?.has(champ)).toBe(true);
    }
  });

  it('`famille` reste un attribut du modèle, seul son index est interdit', () => {
    // La correction consiste à retirer l'INDEX, pas la colonne : sans
    // l'attribut, Sequelize ne saurait ni lire ni écrire `famille`, et la
    // révocation de famille deviendrait silencieusement inopérante.
    const source = fs.readFileSync(path.join(DOSSIER_MODELES, 'refreshToken.model.js'), 'utf8');
    expect(source).toMatch(/famille:\s*\{/);
  });
});
