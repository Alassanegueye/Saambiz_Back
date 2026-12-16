/**
 * La vente sort le stock de la DÉCLINAISON choisie, pas du total du produit.
 *
 * ── CE QUE CE TEST EMPÊCHE ──
 *
 * `produit.quantite` était un nombre unique. Un boubou décliné en S/M/L/XL et
 * quatre couleurs annonçait donc dix pièces sans dire lesquelles : le client
 * prenait le XL rouge qu'il n'y avait plus, payait, et la commande finissait
 * annulée. C'est la première cause de litige dans l'habillement.
 *
 * ── ET CE QU'IL PROTÈGE EN MÊME TEMPS ──
 *
 * `produit.quantite` ne disparaît pas : une quarantaine d'endroits le lisent
 * encore (catalogue, filtres « en stock », vitrine, tableaux de bord). Il doit
 * rester la SOMME des variantes après chaque mouvement, sans quoi un article
 * épuisé continuerait d'apparaître dans les recherches.
 */

const mockCreerNotification = jest.fn(async () => ({}));
const mockLigneFindAll = jest.fn();
const mockProduitFindAll = jest.fn();
const mockVarianteFindAll = jest.fn();

jest.mock('../../src/services/socket.service', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: (...a) => mockCreerNotification(...a),
  notifierUtilisateurs: jest.fn(),
  notifierAbonnesBoutique: jest.fn(),
}));
jest.mock('../../src/services/resend.service', () => ({
  sendCommandeClientEmail: jest.fn(),
  sendNouvelleCommandeEmail: jest.fn(),
}));
jest.mock('../../src/models', () => ({
  Commande: { findByPk: jest.fn() },
  LigneCommande: { findAll: (...a) => mockLigneFindAll(...a) },
  Produit: { findAll: (...a) => mockProduitFindAll(...a) },
  VarianteProduit: { findAll: (...a) => mockVarianteFindAll(...a) },
  Utilisateur: { findByPk: jest.fn(async () => null) },
  Boutique: { findOne: jest.fn(async () => null) },
  HistoriqueCommande: { create: jest.fn(async () => ({})) },
}));
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(), define: jest.fn(() => ({})),
}));

const CommandeService = require('../../src/services/commandes/commande.service');

const vider = () => new Promise((r) => setImmediate(r));

function transactionFactice() {
  const hooks = [];
  return {
    LOCK: { UPDATE: 'UPDATE' },
    afterCommit: (fn) => hooks.push(fn),
    commit: async () => { for (const fn of hooks) await fn(); },
    hooks,
  };
}

const commande = (stockDecremente = false) => ({
  id: 'cmd-1',
  vendeurId: 'vendeur-1',
  stockDecremente,
  save: jest.fn(async () => {}),
});

function produit(nom, quantite) {
  return {
    id: `p-${nom}`, nom, quantite, disponible: true, statut: 'approuve',
    save: jest.fn(async () => {}),
  };
}

function variante(id, produitId, combinaison, quantite) {
  return { id, produitId, combinaison, quantite, save: jest.fn(async () => {}) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockVarianteFindAll.mockResolvedValue([]);
});

describe('Sortie de stock', () => {
  test('la vente sort le stock de la déclinaison, et le total suit', async () => {
    const boubou = produit('Boubou', 6);
    const m = variante('v-m', 'p-Boubou', { tailles: 'M' }, 4);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 2);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 2, options: { Tailles: 'XL' } },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([m, xl]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t);

    expect(xl.quantite).toBe(0);
    expect(m.quantite).toBe(4);
    // Le total du produit est la somme des variantes, pas l'ancien nombre
    // moins deux : c'est la somme qui fait foi.
    expect(boubou.quantite).toBe(4);
  });

  test('un XL épuisé ne met pas le produit hors ligne', async () => {
    // Le boubou se vend encore en M. Le retirer de la vente parce qu'il n'y a
    // plus de XL ferait perdre toutes les autres tailles.
    const boubou = produit('Boubou', 6);
    const m = variante('v-m', 'p-Boubou', { tailles: 'M' }, 4);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 2);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([m, xl]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t);
    await t.commit();
    await vider();

    expect(boubou.disponible).toBe(true);
    // Le vendeur l'apprend quand même : « plus de XL » n'est pas « plus de
    // boubous », et c'est la taille qu'il doit recommander.
    expect(mockCreerNotification).toHaveBeenCalledTimes(1);
    const envoi = mockCreerNotification.mock.calls[0][0];
    expect(envoi.titre).toMatch(/Déclinaison épuisée/);
    expect(envoi.message).toContain('Boubou (XL)');
    expect(envoi.message).toMatch(/reste en vente/);
  });

  test('la dernière déclinaison vendue met bien le produit hors ligne', async () => {
    const boubou = produit('Boubou', 2);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 2);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([xl]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t);
    await t.commit();
    await vider();

    expect(boubou.quantite).toBe(0);
    expect(boubou.disponible).toBe(false);
    // Une seule nouvelle : le produit en rupture. Annoncer en plus la
    // déclinaison serait dire deux fois la même chose.
    expect(mockCreerNotification).toHaveBeenCalledTimes(1);
    expect(mockCreerNotification.mock.calls[0][0].titre).toMatch(/Produit en rupture/);
  });

  test('refuse de vendre plus que ce que la déclinaison porte', async () => {
    const boubou = produit('Boubou', 10);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL', couleurs: 'Rouge' }, 1);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 3 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([xl]);

    // Le total du produit dit dix : sans le contrôle par déclinaison, la
    // vente passait.
    await expect(
      CommandeService._decrementerStock(commande(), transactionFactice()),
    ).rejects.toThrow(/Boubou \(XL \/ Rouge\).*reste 1/);
  });

  test('une commande saisie par le vendeur ne descend pas sous zéro', async () => {
    const boubou = produit('Boubou', 1);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 1);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 5 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([xl]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t, { forcer: true });

    expect(xl.quantite).toBe(0);
    expect(boubou.quantite).toBe(0);
    expect(boubou.disponible).toBe(true);
  });

  test('un produit sans déclinaison se comporte exactement comme avant', async () => {
    const foulard = produit('Foulard', 3);
    mockLigneFindAll.mockResolvedValue([{ produitId: 'p-Foulard', quantite: 3 }]);
    mockProduitFindAll.mockResolvedValue([foulard]);
    mockVarianteFindAll.mockResolvedValue([]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t);

    expect(foulard.quantite).toBe(0);
    expect(foulard.disponible).toBe(false);
  });

  test('une commande passée avant les déclinaisons sort du total, sans deviner', async () => {
    // Commande du lundi, variantes déclarées le mardi : la ligne ne porte
    // aucune déclinaison, et il n'y a rien à deviner. On retombe sur le
    // total, plutôt que d'imputer la vente à une taille au hasard.
    const boubou = produit('Boubou', 6);
    const m = variante('v-m', 'p-Boubou', { tailles: 'M' }, 6);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: null, quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([m]);

    const t = transactionFactice();
    await CommandeService._decrementerStock(commande(), t);

    expect(m.quantite).toBe(6);
    expect(boubou.quantite).toBe(4);
  });
});

describe('Retour de stock', () => {
  test('le stock revient à la déclinaison qui l\'avait sorti', async () => {
    const boubou = produit('Boubou', 4);
    const m = variante('v-m', 'p-Boubou', { tailles: 'M' }, 4);
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 0);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([m, xl]);

    const t = transactionFactice();
    await CommandeService._restaurerStock(commande(true), t);

    expect(xl.quantite).toBe(2);
    expect(m.quantite).toBe(4);
    expect(boubou.quantite).toBe(6);
    expect(boubou.disponible).toBe(true);
  });

  test('le retour ne défait pas une décision de modération', async () => {
    const boubou = produit('Boubou', 0);
    boubou.statut = 'rejete';
    boubou.disponible = false;
    const xl = variante('v-xl', 'p-Boubou', { tailles: 'XL' }, 0);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: 'v-xl', quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([xl]);

    const t = transactionFactice();
    await CommandeService._restaurerStock(commande(true), t);

    expect(xl.quantite).toBe(2);
    expect(boubou.disponible).toBe(false);
  });

  test('une ligne dont la déclinaison a disparu rend le stock au total', async () => {
    // Le vendeur a retiré la taille XL de sa fiche : `variante_id` est passé
    // à NULL (ON DELETE SET NULL). L'annulation ne doit rien perdre.
    const boubou = produit('Boubou', 4);
    const m = variante('v-m', 'p-Boubou', { tailles: 'M' }, 4);

    mockLigneFindAll.mockResolvedValue([
      { produitId: 'p-Boubou', varianteId: null, quantite: 2 },
    ]);
    mockProduitFindAll.mockResolvedValue([boubou]);
    mockVarianteFindAll.mockResolvedValue([m]);

    const t = transactionFactice();
    await CommandeService._restaurerStock(commande(true), t);

    expect(boubou.quantite).toBe(6);
    expect(m.quantite).toBe(4);
  });
});
