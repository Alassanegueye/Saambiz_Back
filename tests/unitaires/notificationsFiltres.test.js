/**
 * Les filtres de `GET /notifications` : periode, type, non lues, recherche.
 *
 * Ils sont rendus par PostgreSQL et non par le telephone. La liste sort dix
 * par page : filtrer la page affichee ne filtrerait que ces dix lignes, et
 * « cette semaine » rendrait un resultat different selon la page ouverte.
 *
 * Deux pieges sont verifies ici. La borne haute d'abord : `au` designe un
 * jour, pas un instant, et ce qui arrive a 23h59 ce jour-la doit rester.
 * Le type ensuite : la colonne est un ENUM, et transmettre `?type=nimporte`
 * ferait repondre 500 au lieu d'ignorer un parametre qu'on ne comprend pas.
 */

const { Op } = require('sequelize');

jest.mock('../../src/models', () => ({
  Notification: {
    getAttributes: () => ({
      type: {
        values: ['nouveau_produit', 'promotion', 'abonnement', 'systeme', 'commande', 'panier'],
      },
    }),
  },
  Utilisateur: {},
  Favori: {},
  Boutique: {},
}));
jest.mock('../../src/services/socket.service', () => ({ getIO: () => { throw new Error('pas de socket'); } }));
jest.mock('../../src/services/push.service', () => ({ sendPushToUsers: jest.fn(async () => {}) }));

const NotificationService = require('../../src/services/notifications/notification.service');

describe('filtres des notifications', () => {
  test('sans parametre, aucune clause', () => {
    expect(NotificationService.filtresNotifications({})).toEqual({});
    expect(NotificationService.filtresNotifications()).toEqual({});
  });

  test('la periode garde le dernier jour en entier', () => {
    const where = NotificationService.filtresNotifications({ du: '2026-12-10', au: '2026-12-14' });
    expect(where.createdAt[Op.gte]).toEqual(new Date('2026-12-10T00:00:00.000Z'));
    // Le 15 a minuit, borne exclue : 23h59 le 14 est donc gardee.
    expect(where.createdAt[Op.lt]).toEqual(new Date('2026-12-15T00:00:00.000Z'));
  });

  test('une seule borne suffit', () => {
    const depuis = NotificationService.filtresNotifications({ du: '2026-12-10' });
    expect(depuis.createdAt[Op.gte]).toEqual(new Date('2026-12-10T00:00:00.000Z'));
    expect(depuis.createdAt[Op.lt]).toBeUndefined();

    const jusqua = NotificationService.filtresNotifications({ au: '2026-12-10' });
    expect(jusqua.createdAt[Op.lt]).toEqual(new Date('2026-12-11T00:00:00.000Z'));
    expect(jusqua.createdAt[Op.gte]).toBeUndefined();
  });

  test('une date illisible est ignoree, pas transmise', () => {
    expect(NotificationService.filtresNotifications({ du: 'hier', au: '14/12/2026' })).toEqual({});
  });

  test('un type connu filtre, un type inconnu est ignore', () => {
    expect(NotificationService.filtresNotifications({ type: 'commande' }).type).toBe('commande');
    expect(NotificationService.filtresNotifications({ type: 'nimporte' }).type).toBeUndefined();
  });

  test('nonLues ne garde que les non lues, et seulement sur « true »', () => {
    expect(NotificationService.filtresNotifications({ nonLues: 'true' }).lue).toBe(false);
    expect(NotificationService.filtresNotifications({ nonLues: 'false' }).lue).toBeUndefined();
  });

  test('la recherche porte sur le titre et sur le message', () => {
    const where = NotificationService.filtresNotifications({ q: '  sucre ' });
    expect(where[Op.or]).toEqual([
      { titre: { [Op.iLike]: '%sucre%' } },
      { message: { [Op.iLike]: '%sucre%' } },
    ]);
    expect(NotificationService.filtresNotifications({ q: '   ' })[Op.or]).toBeUndefined();
  });
});
