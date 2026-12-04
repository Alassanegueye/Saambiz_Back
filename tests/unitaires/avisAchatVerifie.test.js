/**
 * BADGE « ACHAT VÉRIFIÉ » — ce que le serveur appelle un achat.
 *
 * Le badge est additif : aucun avis n'est retiré ni refusé, on ajoute à
 * chaque avis un booléen `achatVerifie`. Il est CALCULÉ À LA LECTURE
 * (jamais figé sur l'avis), à partir des commandes de l'auteur chez la
 * boutique notée — voir avis.service.js:acheteursAvecAchat.
 *
 * Un achat, pour le badge, c'est une commande `livree` et NON `rembourse`.
 * Ces tests verrouillent cette définition : si quelqu'un élargit la clause
 * (compter `payee`, oublier d'exclure les remboursements) ou fige le drapeau
 * sur l'avis, un test ci-dessous casse.
 *
 * Le cas décisif — livrée, notée, PUIS remboursée — est celui qui distingue
 * un drapeau figé d'un calcul à la lecture : après remboursement, le badge
 * doit disparaître. On le prouve en vérifiant que la requête exclut
 * `rembourse`, donc qu'un avis dont la seule commande est remboursée ressort
 * NON vérifié.
 */

const { Op } = require('sequelize');

const mockAvisFindAll = jest.fn();
const mockAvisFindOne = jest.fn();
const mockBoutiqueFindByPk = jest.fn();
const mockCommandeFindAll = jest.fn();

const mockModeleFactice = () => ({
  findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(),
  create: jest.fn(), update: jest.fn(), destroy: jest.fn(), count: jest.fn(),
  belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(),
  belongsToMany: jest.fn(), addHook: jest.fn(), sync: jest.fn(),
});

jest.mock('../../src/config/db', () => ({
  define: () => mockModeleFactice(),
  transaction: jest.fn(),
  query: jest.fn(),
  fn: (...a) => ({ fn: a }),
  col: (...a) => ({ col: a }),
  literal: (...a) => ({ literal: a }),
  authenticate: jest.fn(),
  QueryTypes: { SELECT: 'SELECT' },
}));

jest.mock('../../src/models', () => ({
  Avis: {
    findAll: (...a) => mockAvisFindAll(...a),
    findOne: (...a) => mockAvisFindOne(...a),
    findByPk: jest.fn(), findOrCreate: jest.fn(), destroy: jest.fn(),
  },
  Boutique: { findByPk: (...a) => mockBoutiqueFindByPk(...a), findOne: jest.fn() },
  Utilisateur: { findByPk: jest.fn(), findOne: jest.fn() },
  Commande: {
    findAll: (...a) => mockCommandeFindAll(...a),
    findByPk: jest.fn(), findOne: jest.fn(),
  },
}));

jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: jest.fn(),
}));

const AvisService = require('../../src/services/avis/avis.service');

const VENDEUR_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BOUTIQUE_A = 'b0000000-0000-4000-8000-0000000000b0';
const ACHETEUR_ACHETE = 'cccccccc-0000-4000-8000-00000000000c'; // a une commande livrée
const ACHETEUR_SANS = 'dddddddd-0000-4000-8000-00000000000d'; // aucune commande
const ACHETEUR_REMBOURSE = 'eeeeeeee-0000-4000-8000-00000000000e'; // livrée puis remboursée

/** Un avis avec le minimum que `avisBoutique` lit : acheteurId + toJSON(). */
function avisDe(acheteurId, note = 5) {
  return {
    acheteurId,
    toJSON: () => ({ id: `avis-${acheteurId}`, acheteurId, note, commentaire: 'ok' }),
  };
}

beforeEach(() => {
  for (const m of [mockAvisFindAll, mockAvisFindOne, mockBoutiqueFindByPk, mockCommandeFindAll]) {
    m.mockReset();
  }
  // statsBoutique : moyenne/total, sans incidence sur le badge.
  mockAvisFindOne.mockResolvedValue({ moyenne: '4.5', total: '2' });
  mockBoutiqueFindByPk.mockResolvedValue({ vendeurId: VENDEUR_A });
});

describe('avisBoutique — le badge « achat vérifié »', () => {
  it('marque vérifié l\'auteur qui a une commande livrée chez la boutique', async () => {
    mockAvisFindAll.mockResolvedValue([avisDe(ACHETEUR_ACHETE)]);
    // La boutique renvoie que cet acheteur a bien acheté.
    mockCommandeFindAll.mockResolvedValue([{ acheteurId: ACHETEUR_ACHETE }]);

    const res = await AvisService.avisBoutique(BOUTIQUE_A);

    expect(res.avis).toHaveLength(1);
    expect(res.avis[0].achatVerifie).toBe(true);
  });

  it('laisse NON vérifié l\'auteur sans aucune commande', async () => {
    mockAvisFindAll.mockResolvedValue([avisDe(ACHETEUR_SANS)]);
    mockCommandeFindAll.mockResolvedValue([]); // aucun achat

    const res = await AvisService.avisBoutique(BOUTIQUE_A);

    expect(res.avis[0].achatVerifie).toBe(false);
  });

  it('distingue, sur une même page, le vérifié du non vérifié', async () => {
    mockAvisFindAll.mockResolvedValue([avisDe(ACHETEUR_ACHETE), avisDe(ACHETEUR_SANS)]);
    mockCommandeFindAll.mockResolvedValue([{ acheteurId: ACHETEUR_ACHETE }]);

    const res = await AvisService.avisBoutique(BOUTIQUE_A);
    const parAuteur = Object.fromEntries(res.avis.map((a) => [a.acheteurId, a.achatVerifie]));

    expect(parAuteur[ACHETEUR_ACHETE]).toBe(true);
    expect(parAuteur[ACHETEUR_SANS]).toBe(false);
  });

  it('CAS DÉCISIF : une commande remboursée ne vaut pas achat — la requête exclut `rembourse`', async () => {
    mockAvisFindAll.mockResolvedValue([avisDe(ACHETEUR_REMBOURSE)]);
    // La base ne renvoie cet acheteur QUE si la requête ne l'a pas filtré.
    // La vraie requête SQL exclut `rembourse`, donc en conditions réelles
    // elle ne renverrait rien ici. On le prouve en inspectant la clause.
    mockCommandeFindAll.mockResolvedValue([]);

    const res = await AvisService.avisBoutique(BOUTIQUE_A);

    expect(res.avis[0].achatVerifie).toBe(false);

    const where = mockCommandeFindAll.mock.calls[0][0].where;
    expect(where.statut).toBe('livree');
    expect(where.statutPaiement).toEqual({ [Op.ne]: 'rembourse' });
    expect(where.vendeurId).toBe(VENDEUR_A);
  });

  it('la requête des achats est bornée aux auteurs de la page (Op.in)', async () => {
    mockAvisFindAll.mockResolvedValue([avisDe(ACHETEUR_ACHETE), avisDe(ACHETEUR_SANS)]);
    mockCommandeFindAll.mockResolvedValue([{ acheteurId: ACHETEUR_ACHETE }]);

    await AvisService.avisBoutique(BOUTIQUE_A);

    const where = mockCommandeFindAll.mock.calls[0][0].where;
    const ids = where.acheteurId[Op.in];
    expect(ids).toEqual(expect.arrayContaining([ACHETEUR_ACHETE, ACHETEUR_SANS]));
    expect(ids).toHaveLength(2);
  });
});

describe('acheteursAvecAchat — les garde-fous du calcul', () => {
  it('ne touche pas la base sans vendeur ni acheteurs, et rend un ensemble vide', async () => {
    expect((await AvisService.acheteursAvecAchat(null, [ACHETEUR_ACHETE])).size).toBe(0);
    expect((await AvisService.acheteursAvecAchat(VENDEUR_A, [])).size).toBe(0);
    expect(mockCommandeFindAll).not.toHaveBeenCalled();
  });

  it('déduplique les auteurs avant d\'interroger la base', async () => {
    mockCommandeFindAll.mockResolvedValue([]);
    await AvisService.acheteursAvecAchat(VENDEUR_A, [ACHETEUR_ACHETE, ACHETEUR_ACHETE, null]);

    const ids = mockCommandeFindAll.mock.calls[0][0].where.acheteurId[Op.in];
    expect(ids).toEqual([ACHETEUR_ACHETE]);
  });
});
