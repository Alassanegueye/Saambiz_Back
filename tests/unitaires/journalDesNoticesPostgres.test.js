/**
 * LES MESSAGES DU SCHÉMA DOIVENT ATTEINDRE LES JOURNAUX.
 *
 * Pourquoi ce test existe, et pourquoi il porte sur deux choses à la fois :
 * le défaut qu'il fige demandait DEUX corrections, et l'une sans l'autre ne
 * sert à rien.
 *
 *  1. `dialectOptions.clientMinMessages = 'notice'`. Sequelize émet de
 *     lui-même `SET client_min_messages TO warning` sur chaque connexion
 *     (`dialects/postgres/connection-manager.js:171-173`). PostgreSQL cesse
 *     donc d'ENVOYER les NOTICE : aucun écouteur, où qu'il soit posé, ne peut
 *     les rattraper. Mesuré avant correction : `SHOW client_min_messages`
 *     renvoie « warning » sur une connexion Sequelize.
 *  2. Un écouteur `notice` sur chaque connexion, qui les passe au logger.
 *
 * Ce que cela rendait invisible : la migration
 * `20261204_statut_des_comptes_supprimes.sql` compte les comptes supprimés
 * restés au statut incohérent et l'annonce par `RAISE NOTICE`. Par `psql`, le
 * décompte s'affiche ; par le runner, rien. Le diagnostic était juste et muet,
 * ce qui est pire qu'absent : il laissait croire qu'on verrait passer le compte.
 *
 * Et c'est exactement le genre de correctif qu'une fusion défait sans bruit —
 * comme le `sid` de `jetonAcces` l'a été aujourd'hui. D'où ce test.
 */

const { EventEmitter } = require('events');

describe('config/db — les messages PostgreSQL arrivent aux journaux', () => {
  let sequelize;
  let logger;

  beforeEach(() => {
    jest.resetModules();
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_NAME = 'base_de_test';
    process.env.DB_USER = 'essai';
    process.env.DB_PASSWORD = 'essai';
    delete process.env.DATABASE_URL;

    jest.doMock('../../src/utils/logger', () => ({
      info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
    }));

    // eslint-disable-next-line global-require
    logger = require('../../src/utils/logger');
    // eslint-disable-next-line global-require
    sequelize = require('../../src/config/db');
  });

  test('le seuil des messages du serveur est abaissé à « notice »', () => {
    // Sans lui, PostgreSQL n'envoie rien et le reste de ce fichier ne prouve
    // qu'un écouteur qui n'aura jamais rien à écouter.
    expect(sequelize.options.dialectOptions.clientMinMessages).toBe('notice');
  });

  /** Déclenche le hook `afterConnect` sur une fausse connexion `pg`. */
  async function connexionFactice() {
    const connexion = new EventEmitter();
    await sequelize.runHooks('afterConnect', connexion, {});
    return connexion;
  }

  test('un RAISE NOTICE du schéma est journalisé', async () => {
    const connexion = await connexionFactice();
    connexion.emit('notice', {
      severity: 'NOTICE',
      code: '00000',
      message: '[20261204] comptes supprimés au statut incohérent : 3',
    });

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('comptes supprimés au statut incohérent : 3'),
    );
  });

  test('un RAISE WARNING passe en avertissement, pas en information', async () => {
    const connexion = await connexionFactice();
    connexion.emit('notice', { severity: 'WARNING', code: '01000', message: 'attention' });

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('attention'));
    expect(logger.info).not.toHaveBeenCalled();
  });

  test('le bavardage des « already exists, skipping » est écarté', async () => {
    // `sequelize.sync()` en produit un par table à CHAQUE démarrage, et chaque
    // worker PM2 a son pool. Sans ce tri, le décompte d'une migration se
    // noierait dans des dizaines de lignes sans intérêt.
    //
    // Le tri se fait par SQLSTATE et non sur le texte, qui est traduit selon
    // `lc_messages`. Codes relevés sur PostgreSQL 16.
    const connexion = await connexionFactice();
    connexion.emit('notice', {
      severity: 'NOTICE', code: '42P07', message: 'relation "utilisateur" already exists, skipping',
    });
    connexion.emit('notice', {
      severity: 'NOTICE', code: '42701', message: 'column "statut" ... already exists, skipping',
    });

    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('une connexion sans émetteur d’événements ne fait pas tomber le démarrage', async () => {
    // Un autre dialecte, ou un client bouchonné : le hook doit se taire.
    await expect(sequelize.runHooks('afterConnect', {}, {})).resolves.not.toThrow();
    await expect(sequelize.runHooks('afterConnect', null, {})).resolves.not.toThrow();
  });
});
