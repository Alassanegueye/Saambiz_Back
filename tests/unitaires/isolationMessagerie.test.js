/**
 * ISOLATION DES MESSAGES ET DES NOTIFICATIONS.
 *
 * Ce sont des données personnelles : une conversation n'appartient qu'à ses
 * deux participants, une notification qu'à son destinataire. Personne
 * d'autre ne doit pouvoir les lire, ni les marquer comme lues.
 *
 * L'audit du 23 novembre 2026 a vérifié ces trois contrôles PAR LECTURE et
 * les a classés PASS — mais « NOT TESTED » : aucun test ne les exerçait.
 * Ce fichier comble ce vide. Il couvre A-18 (conversation bornée aux deux
 * participants), A-19 (marquage borné au destinataire) et A-21
 * (notifications bornées au propriétaire).
 *
 * Ce qui est vérifié ici, c'est la CLAUSE `where` envoyée à PostgreSQL, et
 * non ce que rend une doublure. La différence compte : un test qui se
 * contente de regarder le résultat d'un `findAll` simulé passerait encore le
 * jour où la clause cesserait de nommer l'appelant.
 *
 * Les filtres ajoutés à la liste des notifications (`du`, `au`, `type`,
 * `nonLues`, `q`) sont étalés dans la même clause que `utilisateurId`. Un
 * paramètre d'URL qui porterait ce nom écraserait donc le cloisonnement :
 * le dernier test de ce fichier est là pour que cela ne devienne jamais vrai
 * sans qu'on le remarque.
 */

const { Op } = require('sequelize');

const mockMessageFindAll = jest.fn(async () => []);
const mockMessageFindOne = jest.fn(async () => null);
const mockMessageCount = jest.fn(async () => 0);
const mockMessageSiteCount = jest.fn(async () => 0);

const mockNotifFindAndCountAll = jest.fn(async () => ({ rows: [], count: 0 }));
const mockNotifFindOne = jest.fn(async () => null);
const mockNotifUpdate = jest.fn(async () => [0]);
const mockNotifCount = jest.fn(async () => 0);

jest.mock('../../src/models', () => ({
  Message: {
    findAll: (...a) => mockMessageFindAll(...a),
    findOne: (...a) => mockMessageFindOne(...a),
    count: (...a) => mockMessageCount(...a),
    create: jest.fn(),
  },
  MessageSite: {
    count: (...a) => mockMessageSiteCount(...a),
    findAndCountAll: jest.fn(async () => ({ rows: [], count: 0 })),
    update: jest.fn(async () => [0]),
    destroy: jest.fn(async () => 0),
  },
  Notification: {
    findAndCountAll: (...a) => mockNotifFindAndCountAll(...a),
    findOne: (...a) => mockNotifFindOne(...a),
    update: (...a) => mockNotifUpdate(...a),
    count: (...a) => mockNotifCount(...a),
    getAttributes: () => ({
      type: {
        values: ['nouveau_produit', 'promotion', 'abonnement', 'systeme', 'commande', 'panier'],
      },
    }),
  },
  Utilisateur: { findByPk: jest.fn() },
  Favori: {},
  Boutique: {},
}));
jest.mock('../../src/config/db', () => ({}));
jest.mock('../../src/services/socket.service', () => ({
  getIO: () => { throw new Error('pas de socket en test'); },
}));
jest.mock('../../src/services/push.service', () => ({ sendPushToUsers: jest.fn(async () => {}) }));

const MessageService = require('../../src/services/messagerie/message.service');
const NotificationService = require('../../src/services/notifications/notification.service');

const MOI = 'aaaaaaaa-0000-4000-8000-000000000001';
const AUTRE = 'bbbbbbbb-0000-4000-8000-000000000002';
const TIERS = 'cccccccc-0000-4000-8000-000000000003';

/** Toutes les valeurs d'un objet de clauses, aplaties, en chaînes. */
function valeurs(objet) {
  return JSON.stringify(objet);
}

beforeEach(() => {
  [
    mockMessageFindAll, mockMessageFindOne, mockMessageCount, mockMessageSiteCount,
    mockNotifFindAndCountAll, mockNotifFindOne, mockNotifUpdate, mockNotifCount,
  ].forEach((m) => m.mockClear());
});

describe('A-18 — une conversation ne se lit qu\'entre ses deux participants', () => {
  test('la requête nomme l\'appelant dans les DEUX sens, et seulement eux', async () => {
    await MessageService.getConversation(MOI, AUTRE);

    const { where } = mockMessageFindAll.mock.calls[0][0];
    expect(where[Op.or]).toEqual([
      { expediteurId: MOI, destinataireId: AUTRE },
      { expediteurId: AUTRE, destinataireId: MOI },
    ]);
  });

  test('aucune branche ne décrit une conversation entre deux tiers', async () => {
    await MessageService.getConversation(MOI, AUTRE);

    const { where } = mockMessageFindAll.mock.calls[0][0];
    // L'appelant figure dans chaque branche : c'est ce qui rend impossible
    // de lire la conversation de deux autres personnes en changeant l'URL.
    for (const branche of where[Op.or]) {
      expect(Object.values(branche)).toContain(MOI);
    }
    expect(valeurs(where[Op.or])).not.toContain(TIERS);
  });

  test('demander la conversation de quelqu\'un d\'autre rend la SIENNE avec lui', async () => {
    // `GET /messages/:userId` ne prend que l'interlocuteur en paramètre ;
    // l'appelant vient du jeton. Mettre l'identifiant d'un tiers dans l'URL
    // demande donc « ma conversation avec ce tiers », pas « la conversation
    // de ce tiers ». Signalé I-04 dans l'audit, et non une fuite.
    await MessageService.getConversation(MOI, TIERS);

    const { where } = mockMessageFindAll.mock.calls[0][0];
    for (const branche of where[Op.or]) {
      expect(Object.values(branche)).toContain(MOI);
    }
  });
});

describe('A-18 — la liste des conversations est bornée à l\'appelant', () => {
  test('seuls les messages envoyés ou reçus par lui sont lus', async () => {
    await MessageService.getConversations(MOI, {});

    const { where } = mockMessageFindAll.mock.calls[0][0];
    expect(where[Op.or]).toEqual([{ expediteurId: MOI }, { destinataireId: MOI }]);
  });

  test('le regroupement ne compte comme non lus que les messages REÇUS', () => {
    const msg = (de, a, lu) => ({
      toJSON: () => ({
        id: `${de}-${a}`, contenu: 'x', lu, createdAt: new Date(),
        expediteurId: de, destinataireId: a,
        expediteur: { id: de }, destinataire: { id: a },
      }),
    });
    // Mes propres messages non lus par l'autre ne sont pas « non lus » pour
    // moi : la pastille compterait ce que j'ai écrit.
    const [conv] = MessageService.regrouperConversations(
      [msg(AUTRE, MOI, false), msg(MOI, AUTRE, false), msg(AUTRE, MOI, false)],
      MOI,
    );
    expect(conv.interlocuteurId).toBe(AUTRE);
    expect(conv.nombreNonLus).toBe(2);
  });
});

describe('A-19 — marquer lu n\'est possible que pour le destinataire', () => {
  test('la requête exige que l\'appelant soit le destinataire', async () => {
    await MessageService.marquerLu('msg-1', MOI);

    expect(mockMessageFindOne).toHaveBeenCalledWith({
      where: { id: 'msg-1', destinataireId: MOI },
    });
  });

  test('le message d\'un autre est « introuvable », et rien n\'est modifié', async () => {
    mockMessageFindOne.mockResolvedValueOnce(null);
    const resultat = await MessageService.marquerLu('msg-du-voisin', MOI);

    expect(resultat.success).toBe(false);
    expect(resultat.message).toBe('Message introuvable');
  });

  test('le compteur de non-lus ne compte que les siens', async () => {
    await MessageService.getNbNonLus(MOI);

    expect(mockMessageCount).toHaveBeenCalledWith({
      where: { destinataireId: MOI, lu: false },
    });
    expect(mockMessageSiteCount).toHaveBeenCalledWith({
      where: { vendeurId: MOI, lu: false },
    });
  });
});

describe('A-21 — les notifications sont bornées à leur propriétaire', () => {
  test('la liste nomme toujours l\'appelant', async () => {
    await NotificationService.mesNotifications(MOI, {});

    const { where } = mockNotifFindAndCountAll.mock.calls[0][0];
    expect(where.utilisateurId).toBe(MOI);
  });

  test('les filtres s\'ajoutent au cloisonnement, ils ne le remplacent pas', async () => {
    await NotificationService.mesNotifications(MOI, {
      du: '2026-12-01', au: '2026-12-14', type: 'commande', nonLues: 'true', q: 'sucre',
    });

    const { where } = mockNotifFindAndCountAll.mock.calls[0][0];
    expect(where.utilisateurId).toBe(MOI);
    expect(where.type).toBe('commande');
    expect(where.lue).toBe(false);
    expect(where.createdAt).toBeDefined();
    expect(where[Op.or]).toHaveLength(2);
  });

  test('aucun paramètre d\'URL ne peut se faire passer pour le cloisonnement', () => {
    // Les filtres sont étalés APRÈS `utilisateurId` dans la même clause. Si
    // un jour `filtresNotifications` rendait une clé `utilisateurId`, elle
    // écraserait celle de l'appelant et ouvrirait la boîte d'autrui. Elle ne
    // rend que des clés connues : c'est ce que ce test fige.
    const clauses = NotificationService.filtresNotifications({
      utilisateurId: TIERS,
      du: '2026-12-01',
      type: 'commande',
    });

    expect(clauses.utilisateurId).toBeUndefined();
    expect(valeurs(clauses)).not.toContain(TIERS);
    expect(Object.keys(clauses)).toEqual(expect.arrayContaining(['createdAt', 'type']));
  });

  test('marquer une notification lue exige d\'en être le propriétaire', async () => {
    await NotificationService.marquerLue('notif-1', MOI);

    expect(mockNotifFindOne).toHaveBeenCalledWith({
      where: { id: 'notif-1', utilisateurId: MOI },
    });
  });

  test('la notification d\'un autre est « introuvable » — un 404, pas un 403', async () => {
    // Un 403 confirmerait qu'elle existe. Le service refuse de le dire.
    mockNotifFindOne.mockResolvedValueOnce(null);
    const resultat = await NotificationService.marquerLue('notif-du-voisin', MOI);

    expect(resultat.success).toBe(false);
    expect(resultat.message).toBe('Notification introuvable');
  });

  test('« tout marquer comme lu » ne touche que les siennes', async () => {
    await NotificationService.marquerToutesLues(MOI);

    expect(mockNotifUpdate).toHaveBeenCalledWith(
      { lue: true },
      { where: { utilisateurId: MOI, lue: false } },
    );
  });

  test('le compteur de non-lues ne compte que les siennes', async () => {
    await NotificationService.getNbNonLues(MOI);

    expect(mockNotifCount).toHaveBeenCalledWith({
      where: { utilisateurId: MOI, lue: false },
    });
  });
});
