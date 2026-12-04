/**
 * UNE MIGRATION EN ÉCHEC NE DOIT PAS EMPORTER LES SUIVANTES.
 *
 * `migrate()` attrape l'erreur de chaque fichier et continue la boucle, et son
 * commentaire l'annonce : « Une migration en échec n'arrête pas les suivantes :
 * elles sont indépendantes ». **C'était faux en pratique.**
 *
 * Le mécanisme, reproduit sur une base jetable avant d'écrire ce test : **20**
 * des 44 fichiers de migration ouvrent leur propre transaction par un `BEGIN;`
 * — et non 24, qui est le compte des fichiers qui n'en ont PAS. Les deux
 * ensembles avaient été inversés ici et dans `migrate.js`, depuis corrigé.
 * Compté par `grep -lE '^[[:space:]]*BEGIN;' migrations/*.sql`, et vérifié
 * qu'aucun fichier n'ouvre de transaction autrement : zéro `START TRANSACTION`,
 * et les neuf `BEGIN` nus restants sont des corps `DO $$ … $$` de PL/pgSQL, qui
 * ne sont pas des transactions. Quand l'un échoue, PostgreSQL abandonne la
 * transaction, le `COMMIT` ne passe pas, et la connexion rendue au pool
 * Sequelize reste dans l'état « current transaction is aborted ». La boucle
 * continue, mais sur une connexion morte : tous les fichiers suivants échouent,
 * quels qu'ils soient.
 *
 * ## Pourquoi c'est grave et non cosmétique
 *
 * `server.js` lance `migrate()` au démarrage et **démarre le serveur même en
 * cas d'échec** : le `catch` n'écrit qu'une ligne de journal. Un échec sur la
 * première migration non appliquée laissait donc l'application tourner sur un
 * schéma ancien, sans que rien ne le signale. Dans l'ordre alphabétique :
 * `20261128_refresh_famille.sql` en échec, et ni `20261128_statut_non_nul.sql`
 * ni `20261204_statut_des_comptes_supprimes.sql` ne passaient — la révocation
 * de famille restait inerte, faute de colonne `famille` remplie, pendant que le
 * code la croyait en place.
 *
 * ## Ce que ce test simule
 *
 * Le faux `sequelize.query` reproduit le comportement réel de PostgreSQL : une
 * requête qui ouvre `BEGIN` et échoue met la connexion en état abandonné, et
 * tout ce qui suit échoue — SAUF un `ROLLBACK`, qui la remet d'aplomb. C'est la
 * seule façon de tenir la promesse du commentaire sans base de données.
 */

const AVORTEE = 'current transaction is aborted, commands ignored until end of transaction block';

/** Un faux Sequelize qui se souvient d'une transaction abandonnée. */
function fausseBase({ echouentSur = [] } = {}) {
  const appels = [];
  let abandonnee = false;

  const query = jest.fn(async (sql) => {
    const texte = String(sql).trim();
    appels.push(texte);

    if (/^ROLLBACK/i.test(texte)) {
      abandonnee = false;
      return [[], []];
    }
    if (abandonnee) throw new Error(AVORTEE);

    if (echouentSur.some((marqueur) => texte.includes(marqueur))) {
      // Le fichier portait son propre BEGIN : la transaction reste ouverte et
      // abandonnée, exactement comme le fait PostgreSQL.
      if (/BEGIN/i.test(texte)) abandonnee = true;
      throw new Error('relation "neant" does not exist');
    }
    if (/^SELECT nom FROM migration_appliquee/i.test(texte)) return [[], []];
    return [[], []];
  });

  return { query, appels, estAbandonnee: () => abandonnee };
}

const FICHIERS = ['20990101_fautive.sql', '20990102_valide.sql'];
const CONTENUS = {
  '20990101_fautive.sql': 'BEGIN;\nSELECT 1 FROM neant;\nCOMMIT;',
  '20990102_valide.sql': 'ALTER TABLE utilisateur ADD COLUMN IF NOT EXISTS essai INT;',
};

jest.mock('fs', () => ({
  existsSync: jest.fn(() => true),
  readdirSync: jest.fn(),
  readFileSync: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

/// Prépare un `migrate()` neuf avec sa fausse base et ses faux fichiers.
///
/// `jest.resetModules()` donne une nouvelle instance de CHAQUE module, `fs`
/// compris : il faut donc le re-réclamer ici pour configurer celui que
/// `migrate.js` recevra, et non une copie orpheline.
function preparer({ fichiers = FICHIERS, echouentSur = ['FROM neant'] } = {}) {
  jest.resetModules();
  const base = fausseBase({ echouentSur });
  jest.doMock('../../src/config/db', () => base);

  // eslint-disable-next-line global-require
  const fsMock = require('fs');
  fsMock.existsSync.mockReturnValue(true);
  fsMock.readdirSync.mockReturnValue([...fichiers]);
  fsMock.readFileSync.mockImplementation((chemin) => {
    const nom = String(chemin).split(/[\\/]/).pop();
    return CONTENUS[nom] ?? '';
  });

  // eslint-disable-next-line global-require
  return { base, migrate: require('../../src/seed/migrate') };
}

describe('migrate() — une migration en échec n’emporte pas les suivantes', () => {
  let base;
  let migrate;

  beforeEach(() => {
    ({ base, migrate } = preparer());
  });

  test('la migration VALIDE qui suit une fautive est tout de même appliquée', async () => {
    // `migrate()` lève à la fin, puisqu'un fichier a échoué : c'est voulu, et
    // `server.js` l'attrape. Ce qui compte est ce qui s'est passé AVANT.
    const erreur = await migrate().then(
      () => null,
      (e) => e,
    );
    expect(erreur).not.toBeNull();
    expect(erreur.message).toMatch(/en échec/);

    // La valide a bien été consignée : c'est le cœur du test.
    const insertions = base.appels.filter((a) => a.startsWith('INSERT INTO migration_appliquee'));
    expect(insertions).toHaveLength(1);
    expect(erreur.appliquees).toBe(1);

    // Et l'erreur ne nomme QUE la fautive. Si la valide y figure aussi, c'est
    // le domino : elle n'avait échoué que parce que la connexion était morte.
    expect(erreur.message).toContain('20990101_fautive.sql');
    expect(erreur.message).not.toContain('20990102_valide.sql');
  });

  test('un ROLLBACK est émis après l’échec, avant le fichier suivant', async () => {
    await expect(migrate()).rejects.toThrow(/en échec/);

    const iEchec = base.appels.findIndex((a) => a.includes('FROM neant'));
    const iSuivant = base.appels.findIndex((a) => a.includes('ADD COLUMN IF NOT EXISTS essai'));
    const iRollback = base.appels.findIndex((a) => /^ROLLBACK/i.test(a));

    expect(iEchec).toBeGreaterThanOrEqual(0);
    expect(iSuivant).toBeGreaterThanOrEqual(0);
    expect(iRollback).toBeGreaterThan(iEchec);
    expect(iRollback).toBeLessThan(iSuivant);
  });

  test('la connexion ne reste pas dans un état abandonné', async () => {
    await expect(migrate()).rejects.toThrow(/en échec/);
    expect(base.estAbandonnee()).toBe(false);
  });

  test('sans aucun échec, aucun ROLLBACK n’est émis', async () => {
    // Le remède ne doit pas s'inviter dans le cas courant.
    const propre = preparer({
      fichiers: ['20990102_valide.sql'],
      echouentSur: [],
    });

    await expect(propre.migrate()).resolves.toBe(1);
    expect(propre.base.appels.some((a) => /^ROLLBACK/i.test(a))).toBe(false);
  });
});
