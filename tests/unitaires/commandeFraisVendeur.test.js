/**
 * UNE COMMANDE LIVRÉE PAIE LE TARIF DE SON VENDEUR — plus le 1 000 d'avant.
 *
 * `_getFraisLivraison` ne connaissait que le mode de livraison : il lisait une
 * clé de configuration GLOBALE, et retombait sur 1 000 FCFA écrits en dur.
 * Toutes les boutiques du pays facturaient donc la même livraison, et le
 * vendeur ne pouvait pas y toucher.
 *
 * Ce fichier tient les trois règles qui remplacent ce chiffre :
 *   - un retrait en boutique ne coûte rien (c'était déjà vrai, ça doit le
 *     rester : le tarif du vendeur ne doit pas s'appliquer à ce qu'on vient
 *     chercher soi-même) ;
 *   - une livraison coûte ce que CE vendeur a fixé ;
 *   - un vendeur sans tarif ne facture rien. Si ce dernier test tombe sur un
 *     1 000 réapparu, c'est le défaut d'origine qui est revenu.
 */

const mockFraisMontantPour = jest.fn();

jest.mock('../../src/services/livraison/fraisLivraison.service', () => ({
  montantPour: (...a) => mockFraisMontantPour(...a),
  montantsPour: jest.fn(),
}));

const mockModeleFactice = () => ({
  findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(),
  create: jest.fn(), update: jest.fn(), destroy: jest.fn(), count: jest.fn(),
  bulkCreate: jest.fn(), sum: jest.fn(), increment: jest.fn(),
  belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(),
  belongsToMany: jest.fn(), addHook: jest.fn(), sync: jest.fn(),
  rawAttributes: {},
});

jest.mock('../../src/config/db', () => ({
  // `define` doit rendre un modèle complet : des modules chargés en cascade
  // (socket.service → utilisateur.model) posent des hooks au chargement.
  define: () => ({
    findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(),
    create: jest.fn(), update: jest.fn(), destroy: jest.fn(), count: jest.fn(),
    belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(),
    belongsToMany: jest.fn(), addHook: jest.fn(), sync: jest.fn(),
    rawAttributes: {},
  }),
  transaction: async (rappel) => {
    const t = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
    if (typeof rappel === 'function') return rappel(t);
    return t;
  },
  query: jest.fn(),
  fn: (...a) => ({ fn: a }),
  col: (...a) => ({ col: a }),
  literal: (...a) => ({ literal: a }),
  authenticate: jest.fn(),
  QueryTypes: { SELECT: 'SELECT' },
}));

jest.mock('../../src/models', () => ({
  Commande: mockModeleFactice(),
  LigneCommande: mockModeleFactice(),
  Produit: mockModeleFactice(),
  Utilisateur: mockModeleFactice(),
  Boutique: mockModeleFactice(),
  HistoriqueCommande: mockModeleFactice(),
}));

jest.mock('../../src/services/notifications/notification.service', () => ({
  notifierUtilisateur: jest.fn(),
  notifierUtilisateurs: jest.fn(),
  notifierAbonnesDuVendeur: jest.fn(),
  creerNotification: jest.fn(),
}));

const CommandeService = require('../../src/services/commandes/commande.service');

const VENDEUR_A = 'aaaaaaaa-0000-4000-8000-00000000000a';

beforeEach(() => mockFraisMontantPour.mockReset().mockResolvedValue(0));

describe('Les frais d\'une commande', () => {
  it('un retrait en boutique ne coûte rien, et ne consulte même pas le tarif', async () => {
    const frais = await CommandeService._getFraisLivraison('retrait', VENDEUR_A);

    expect(frais).toBe(0);
    expect(mockFraisMontantPour).not.toHaveBeenCalled();
  });

  it('une livraison coûte ce que CE vendeur a fixé', async () => {
    mockFraisMontantPour.mockResolvedValue(2500);

    const frais = await CommandeService._getFraisLivraison('livraison', VENDEUR_A);

    expect(frais).toBe(2500);
    expect(mockFraisMontantPour).toHaveBeenCalledWith(VENDEUR_A);
  });

  it('le vendeur sans tarif ne facture rien — ni 1 000, ni un autre montant deviné', async () => {
    mockFraisMontantPour.mockResolvedValue(0);

    const frais = await CommandeService._getFraisLivraison('livraison', VENDEUR_A);

    expect(frais).toBe(0);
  });

  it('un vendeur qui offre la livraison la facture 0, comme il l\'a demandé', async () => {
    mockFraisMontantPour.mockResolvedValue(0);

    await expect(CommandeService._getFraisLivraison('livraison', VENDEUR_A)).resolves.toBe(0);
  });
});
