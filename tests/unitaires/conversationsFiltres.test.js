/**
 * Les filtres de `GET /messages/conversations` : période, interlocuteur,
 * état, recherche.
 *
 * Le point qui demande de l'attention est l'ORDRE. Une conversation est le
 * dernier message échangé avec quelqu'un : le regroupement vient donc après
 * la lecture. Filtrer les messages AVANT ce regroupement changerait lequel
 * est le dernier — une conversation d'hier afficherait un extrait d'il y a
 * trois semaines, et « hier » ne voudrait plus rien dire. On regroupe, on
 * filtre, puis on pagine, pour que le total annoncé corresponde à ce qui
 * est montré.
 *
 * C'est aussi ce qui distingue ce filtre de celui des notifications, rendu
 * par PostgreSQL : ici la liste est déjà entièrement en mémoire, le
 * regroupement l'exige.
 */

jest.mock('../../src/models', () => ({
  Message: { findAll: jest.fn() },
  MessageSite: {},
  Utilisateur: {},
  Boutique: {},
}));
jest.mock('../../src/config/db', () => ({}));
jest.mock('../../src/services/socket.service', () => ({ getIO: jest.fn() }));

const MessageService = require('../../src/services/messagerie/message.service');

const boutique = { id: 'b1', nom: 'Autour du sucre', logo: null };

/** Une conversation telle que `regrouperConversations` la rend. */
const conv = ({ nom = 'Awa', contenu = 'Bonjour', jour = '2026-12-14', nonLus = 0, avecBoutique = false }) => ({
  contenu,
  createdAt: `${jour}T10:00:00.000Z`,
  nombreNonLus: nonLus,
  interlocuteur: {
    id: `i-${nom}`,
    prenom: nom,
    nom: 'Ndiaye',
    boutique: avecBoutique ? boutique : null,
  },
});

const noms = (liste) => liste.map((c) => c.interlocuteur.prenom);

describe('Période — sur la date du dernier message', () => {
  const liste = [
    conv({ nom: 'Aujourdhui', jour: '2026-12-14' }),
    conv({ nom: 'Hier', jour: '2026-12-13' }),
    conv({ nom: 'Ancienne', jour: '2026-11-02' }),
  ];

  test('sans borne, rien n’est écarté', () => {
    expect(MessageService.filtrerConversations(liste, {})).toHaveLength(3);
    expect(MessageService.filtrerConversations(liste)).toHaveLength(3);
  });

  test('le dernier jour de la période est gardé en entier', () => {
    // Une conversation du 14 à 10 h doit survivre à `au=2026-12-14`.
    const retenues = MessageService.filtrerConversations(liste, {
      du: '2026-12-13',
      au: '2026-12-14',
    });
    expect(noms(retenues)).toEqual(['Aujourdhui', 'Hier']);
  });

  test('une seule borne suffit', () => {
    expect(noms(MessageService.filtrerConversations(liste, { du: '2026-12-14' })))
      .toEqual(['Aujourdhui']);
    expect(noms(MessageService.filtrerConversations(liste, { au: '2026-12-13' })))
      .toEqual(['Hier', 'Ancienne']);
  });

  test('une date illisible est ignorée, elle ne vide pas la liste', () => {
    expect(MessageService.filtrerConversations(liste, { du: 'hier' })).toHaveLength(3);
  });

  test('une conversation sans date est écartée quand une période est demandée', () => {
    // Sans date, impossible de dire si elle est dans la période : la garder
    // ferait apparaître n'importe quoi sous « aujourd'hui ».
    const sansDate = [{ ...conv({ nom: 'Muette' }), createdAt: null }];
    expect(MessageService.filtrerConversations(sansDate, { du: '2026-12-14' })).toHaveLength(0);
    expect(MessageService.filtrerConversations(sansDate, {})).toHaveLength(1);
  });
});

describe('État et interlocuteur', () => {
  const liste = [
    conv({ nom: 'Boutique', avecBoutique: true, nonLus: 3 }),
    conv({ nom: 'Cliente', avecBoutique: false, nonLus: 0 }),
  ];

  test('« non lues » ne garde que celles qui attendent une lecture', () => {
    expect(noms(MessageService.filtrerConversations(liste, { nonLues: 'true' })))
      .toEqual(['Boutique']);
    // Seul « true » filtre : un paramètre absent ou faux ne doit rien faire.
    expect(MessageService.filtrerConversations(liste, { nonLues: 'false' })).toHaveLength(2);
  });

  test('« boutiques » et « clients » se distinguent par la boutique de l’interlocuteur', () => {
    expect(noms(MessageService.filtrerConversations(liste, { avec: 'boutique' })))
      .toEqual(['Boutique']);
    expect(noms(MessageService.filtrerConversations(liste, { avec: 'personne' })))
      .toEqual(['Cliente']);
  });

  test('une valeur inconnue est ignorée plutôt que de tout écarter', () => {
    expect(MessageService.filtrerConversations(liste, { avec: 'nimporte' })).toHaveLength(2);
  });
});

describe('Recherche', () => {
  const liste = [
    conv({ nom: 'Ndeye', contenu: 'Le gâteau est prêt', avecBoutique: true }),
    conv({ nom: 'Moussa', contenu: 'Merci beaucoup' }),
  ];

  test('cherche dans le nom de la boutique', () => {
    expect(noms(MessageService.filtrerConversations(liste, { q: 'sucre' })))
      .toEqual(['Ndeye']);
  });

  test('cherche dans le prénom de la personne', () => {
    expect(noms(MessageService.filtrerConversations(liste, { q: 'moussa' })))
      .toEqual(['Moussa']);
  });

  test('cherche dans le dernier message', () => {
    expect(noms(MessageService.filtrerConversations(liste, { q: 'gateau' })))
      .toEqual(['Ndeye']);
  });

  test('les accents ne sont pas exigés — les claviers d’ici ne les ont pas', () => {
    expect(noms(MessageService.filtrerConversations(liste, { q: 'GÂTEAU' })))
      .toEqual(['Ndeye']);
    expect(noms(MessageService.filtrerConversations(liste, { q: 'gateau' })))
      .toEqual(['Ndeye']);
  });

  test('une recherche vide de sens n’écarte rien', () => {
    expect(MessageService.filtrerConversations(liste, { q: '   ' })).toHaveLength(2);
  });
});

describe('Les filtres se combinent', () => {
  test('période ET non lues ET boutique', () => {
    const liste = [
      conv({ nom: 'Retenue', jour: '2026-12-14', nonLus: 2, avecBoutique: true }),
      conv({ nom: 'TropAncienne', jour: '2026-10-01', nonLus: 2, avecBoutique: true }),
      conv({ nom: 'DejaLue', jour: '2026-12-14', nonLus: 0, avecBoutique: true }),
      conv({ nom: 'Personne', jour: '2026-12-14', nonLus: 2, avecBoutique: false }),
    ];

    const retenues = MessageService.filtrerConversations(liste, {
      du: '2026-12-14', au: '2026-12-14', nonLues: 'true', avec: 'boutique',
    });
    expect(noms(retenues)).toEqual(['Retenue']);
  });
});

describe('Qui a écrit en dernier', () => {
  const MOI = 'moi';
  const AUTRE = 'autre';
  const msg = (de, a, contenu) => ({
    toJSON: () => ({
      id: `${de}-${contenu}`, contenu, lu: true, createdAt: '2026-12-14T10:00:00.000Z',
      expediteurId: de, destinataireId: a,
      expediteur: { id: de }, destinataire: { id: a },
    }),
  });

  test('`envoyeParMoi` distingue ma réponse du message reçu', () => {
    // L'écran préfixe l'extrait par « Vous : ». Sans ce drapeau, une liste
    // où l'on a répondu en dernier se lit comme si l'autre venait d'écrire.
    const [mienne] = MessageService.regrouperConversations([msg(MOI, AUTRE, 'a demain')], MOI);
    expect(mienne.envoyeParMoi).toBe(true);

    const [recue] = MessageService.regrouperConversations([msg(AUTRE, MOI, 'bonjour')], MOI);
    expect(recue.envoyeParMoi).toBe(false);
  });
});
