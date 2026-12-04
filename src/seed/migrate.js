// Applique les migrations SQL du dossier `migrations/`, dans l'ordre des noms
// de fichiers (préfixés par une date : 20260703_… puis 20260901_…).
//
// Pourquoi ce script existe : `sequelize.sync({ force: false })` crée les
// tables MANQUANTES mais n'ajoute jamais une colonne à une table existante.
// Sur un volume qui contient déjà des données, les nouvelles colonnes
// (statut_validation, piece_identite…) n'apparaîtraient donc jamais et l'API
// planterait à la première requête. Les migrations comblent ce trou.
//
// Chaque fichier n'est appliqué qu'une fois : les noms déjà passés sont
// consignés dans la table `migration_appliquee`. Les fichiers restent malgré
// tout écrits pour être rejouables sans dégât (IF NOT EXISTS partout).

const fs = require('fs');
const path = require('path');
const sequelize = require('../config/db');
const logger = require('../utils/logger');

const DOSSIER = path.join(__dirname, '..', '..', 'migrations');

async function creerTableSuivi() {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS migration_appliquee (
      nom        VARCHAR(255) PRIMARY KEY,
      appliquee_le TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function dejaAppliquees() {
  const [lignes] = await sequelize.query('SELECT nom FROM migration_appliquee');
  return new Set(lignes.map((l) => l.nom));
}

async function migrate() {
  if (!fs.existsSync(DOSSIER)) {
    logger.info('[migrate] Aucun dossier migrations — rien à appliquer');
    return 0;
  }

  await creerTableSuivi();
  const passees = await dejaAppliquees();

  const fichiers = fs
    .readdirSync(DOSSIER)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  let appliquees = 0;
  // Une migration en échec n'arrête pas les suivantes : elles sont
  // indépendantes, et en bloquer une (une colonne de refresh_token, par
  // exemple) ferait échouer toutes les requêtes qui en dépendent — la
  // connexion comprise. Le fichier fautif sera retenté au prochain démarrage.
  //
  // Cette indépendance n'était PAS tenue : voir le `ROLLBACK` du `catch`
  // ci-dessous, sans lequel une transaction abandonnée emportait tous les
  // fichiers suivants. `tests/unitaires/migrationsIndependantes.test.js` la
  // fige désormais.
  const echecs = [];
  for (const fichier of fichiers) {
    if (passees.has(fichier)) continue;

    const sql = fs.readFileSync(path.join(DOSSIER, fichier), 'utf8');
    try {
      // Les fichiers portent leur propre BEGIN/COMMIT : on les exécute tels
      // quels plutôt que dans une transaction Sequelize qui entrerait en
      // conflit avec (CREATE TYPE ne supporte pas toujours l'imbrication).
      await sequelize.query(sql);
      await sequelize.query(
        'INSERT INTO migration_appliquee (nom) VALUES (:nom) ON CONFLICT DO NOTHING',
        { replacements: { nom: fichier } }
      );
      appliquees++;
      logger.info(`[migrate] ${fichier} appliquée`);
    } catch (err) {
      logger.error(`[migrate] Échec sur ${fichier}`, { message: err.message });
      echecs.push({ fichier, err });
      // INDISPENSABLE, et pas une précaution. **20 des 44** fichiers ouvrent
      // leur propre transaction par un `BEGIN;` d'instruction : quand l'un
      // échoue, PostgreSQL abandonne la transaction, le `COMMIT` ne passe pas,
      // et la connexion rendue au pool reste en « current transaction is
      // aborted ». La boucle continuait donc sur une connexion morte, et TOUS
      // les fichiers suivants échouaient quels qu'ils soient — ce qui
      // contredisait l'indépendance annoncée plus haut.
      //
      // Le chiffre se vérifie par `grep -lE '^[[:space:]]*BEGIN[[:space:]]*;'`
      // et non par une recherche du mot « begin », qui en trouve 24 : les 4
      // d'écart sont les `BEGIN` des blocs `DO $$ … END $$` (8 fichiers en
      // contiennent). Un `BEGIN` de bloc plpgsql n'ouvre AUCUNE transaction et
      // ne peut donc pas empoisonner la connexion. La distinction est notée
      // parce que le premier chiffre écrit ici était le mauvais.
      //
      // Mesuré avant d'écrire ceci : un échec sur `20261128_refresh_famille`
      // emportait `20261128_statut_non_nul` et
      // `20261204_statut_des_comptes_supprimes`. Or `server.js` démarre le
      // serveur même quand `migrate()` lève : l'application tournait sur un
      // schéma ancien, la révocation de famille inerte faute de colonne
      // `famille` remplie, avec pour seule trace une ligne de journal.
      //
      // Le `ROLLBACK` remet la connexion d'aplomb. Il échoue sans dommage s'il
      // n'y avait aucune transaction ouverte, d'où le `catch` vide.
      try {
        await sequelize.query('ROLLBACK');
      } catch (_) {
        /* aucune transaction à annuler : tant mieux */
      }
    }
  }

  if (echecs.length > 0) {
    const err = new Error(
      `${echecs.length} migration(s) en échec : ${echecs.map((e) => `${e.fichier} (${e.err.message})`).join(' ; ')}`
    );
    err.echecs = echecs;
    err.appliquees = appliquees;
    throw err;
  }

  if (appliquees === 0) {
    logger.info(`[migrate] Base à jour (${fichiers.length} migration(s) déjà passée(s))`);
  }
  return appliquees;
}

module.exports = migrate;

// Exécution directe : `npm run migrate`
if (require.main === module) {
  require('dotenv').config();
  (async () => {
    try {
      await sequelize.authenticate();
      const n = await migrate();
      logger.info(`[migrate] Terminé — ${n} migration(s) appliquée(s)`);
      await sequelize.close();
      process.exit(0);
    } catch (err) {
      logger.error('[migrate] Échec', { message: err.message });
      process.exit(1);
    }
  })();
}
