/**
 * On note l'ARTICLE, pas seulement la boutique.
 *
 * ── CE QUI MANQUAIT ──
 *
 * `avis` ne portait qu'un `boutiqueId` : on pouvait dire « ce vendeur livre
 * vite », jamais « ce boubou taille petit ». Or c'est l'avis produit qui
 * décide de l'achat, et c'est lui qu'un client cherche avant de payer.
 *
 * ── CE QUE CE TEST TIENT EN PLACE ──
 *
 * Trois choses, et chacune s'est déjà cassée ailleurs :
 *  - les deux notes restent SÉPARÉES (un article raté ne doit pas faire
 *    baisser la note d'un commerçant qui livre bien, et le nombre affiché
 *    depuis toujours sur la fiche boutique ne doit pas changer de sens) ;
 *  - un avis produit porte sur un article DE cette boutique ;
 *  - le badge « achat vérifié » se vérifie à l'article près, parce que c'est
 *    cela que le lecteur veut savoir.
 */

const mockAvisFindOne = jest.fn();
const mockAvisFindAll = jest.fn();
const mockAvisFindOrCreate = jest.fn();
const mockAvisDestroy = jest.fn();
const mockBoutiqueFindByPk = jest.fn();
const mockBoutiqueFindOne = jest.fn();
const mockProduitFindByPk = jest.fn();
const mockCommandeFindAll = jest.fn();
const mockLigneFindAll = jest.fn();
const mockCreerNotification = jest.fn(async () => ({}));

jest.mock('../../src/models', () => ({
  Avis: {
    findOne: (...a) => mockAvisFindOne(...a),
    findAll: (...a) => mockAvisFindAll(...a),
    findOrCreate: (...a) => mockAvisFindOrCreate(...a),
    destroy: (...a) => mockAvisDestroy(...a),
  },
  Boutique: {
    findByPk: (...a) => mockBoutiqueFindByPk(...a),
    findOne: (...a) => mockBoutiqueFindOne(...a),
  },
  Produit: { findByPk: (...a) => mockProduitFindByPk(...a) },
  Utilisateur: { findByPk: jest.fn(async () => ({ prenom: 'Fatou', nom: 'Ndiaye' })) },
  Commande: { findAll: (...a) => mockCommandeFindAll(...a) },
  LigneCommande: { findAll: (...a) => mockLigneFindAll(...a) },
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: (...a) => mockCreerNotification(...a),
}));

const AvisService = require('../../src/services/avis/avis.service');

const vider = () => new Promise((r) => setImmediate(r));

const BOUTIQUE = { id: 'b-1', nom: 'Chez Fatou', vendeurId: 'vend-1' };
const PRODUIT = { id: 'p-1', nom: 'Boubou wax', vendeurId: 'vend-1' };

beforeEach(() => {
  jest.clearAllMocks();
  mockBoutiqueFindByPk.mockResolvedValue(BOUTIQUE);
  mockProduitFindByPk.mockResolvedValue(PRODUIT);
  mockAvisFindOne.mockResolvedValue({ moyenne: '4.5', total: '2' });
  mockAvisFindAll.mockResolvedValue([]);
  mockLigneFindAll.mockResolvedValue([]);
  mockCommandeFindAll.mockResolvedValue([]);
  mockAvisFindOrCreate.mockResolvedValue([{ update: jest.fn() }, true]);
});

describe('Laisser un avis sur un produit', () => {
  test('l\'avis est rangé sous le produit, pas sous le couple acheteur/boutique', async () => {
    await AvisService.laisserAvis('ach-1', 'b-1', 5, 'Très beau', 'p-1');

    const { where, defaults } = mockAvisFindOrCreate.mock.calls[0][0];
    // Sans `produitId` dans la clé, noter un deuxième article écraserait le
    // premier : les deux avis auraient la même clé.
    expect(where).toEqual({ acheteurId: 'ach-1', produitId: 'p-1' });
    expect(defaults.boutiqueId).toBe('b-1');
    expect(defaults.produitId).toBe('p-1');
  });

  test('un avis de boutique garde sa clé d\'avant, `produitId` explicitement nul', async () => {
    await AvisService.laisserAvis('ach-1', 'b-1', 4, 'Rapide');

    expect(mockAvisFindOrCreate.mock.calls[0][0].where).toEqual({
      acheteurId: 'ach-1', boutiqueId: 'b-1', produitId: null,
    });
  });

  test('refuse de noter l\'article d\'un autre vendeur au crédit de celui-ci', async () => {
    mockProduitFindByPk.mockResolvedValue({ ...PRODUIT, vendeurId: 'vend-2' });

    const res = await AvisService.laisserAvis('ach-1', 'b-1', 5, null, 'p-1');

    expect(res.success).toBe(false);
    expect(res.message).toMatch(/n'appartient pas/);
    expect(mockAvisFindOrCreate).not.toHaveBeenCalled();
  });

  test('refuse un produit introuvable', async () => {
    mockProduitFindByPk.mockResolvedValue(null);
    const res = await AvisService.laisserAvis('ach-1', 'b-1', 5, null, 'p-99');
    expect(res.success).toBe(false);
    expect(res.message).toMatch(/Produit introuvable/);
  });

  test('retrouve la boutique par le vendeur quand elle n\'est pas fournie', async () => {
    // L'application la connaît presque toujours, mais une fiche dont la
    // boutique n'a pas encore été créée n'en porte pas — ce n'est pas une
    // raison pour refuser l'avis.
    mockBoutiqueFindByPk.mockResolvedValue(null);
    mockProduitFindByPk
      .mockResolvedValueOnce({ vendeurId: 'vend-1' })
      .mockResolvedValueOnce(PRODUIT);
    mockBoutiqueFindOne.mockResolvedValue(BOUTIQUE);

    const res = await AvisService.laisserAvis('ach-1', null, 5, null, 'p-1');

    expect(res.success).toBe(true);
    expect(mockBoutiqueFindOne).toHaveBeenCalled();
  });

  test('refuse toujours une note hors de 1 à 5', async () => {
    for (const note of [0, 6, 'bien', null]) {
      const res = await AvisService.laisserAvis('ach-1', 'b-1', note, null, 'p-1');
      expect(res.success).toBe(false);
    }
  });

  test('le vendeur est prévenu, avec le nom de l\'article et le bon écran', async () => {
    await AvisService.laisserAvis('ach-1', 'b-1', 2, 'Taille petit', 'p-1');
    await vider();

    expect(mockCreerNotification).toHaveBeenCalledTimes(1);
    const envoi = mockCreerNotification.mock.calls[0][0];
    expect(envoi.message).toContain('Boubou wax');
    expect(envoi.message).toContain('Taille petit');
    // « Ça taille petit » se corrige sur la fiche produit, pas sur la
    // devanture de la boutique.
    expect(envoi.data.ecran).toBe('mes_produits');
    expect(envoi.data.produitId).toBe('p-1');
  });

  test('un vendeur qui note son propre article ne se notifie pas lui-même', async () => {
    await AvisService.laisserAvis('vend-1', 'b-1', 5, null, 'p-1');
    await vider();
    expect(mockCreerNotification).not.toHaveBeenCalled();
  });
});

describe('Les deux notes restent séparées', () => {
  test('la note de la boutique ignore les avis produit', async () => {
    await AvisService.statsBoutique('b-1');
    // Sans `produitId: null`, un article raté ferait baisser la note du
    // commerçant, et le nombre affiché depuis toujours sur la fiche boutique
    // changerait de sens du jour au lendemain.
    expect(mockAvisFindOne.mock.calls[0][0].where).toEqual({
      boutiqueId: 'b-1', produitId: null,
    });
  });

  test('la note du produit ne regarde que ce produit', async () => {
    await AvisService.statsProduit('p-1');
    expect(mockAvisFindOne.mock.calls[0][0].where).toEqual({ produitId: 'p-1' });
  });

  test('la liste des avis d\'une boutique ne mélange pas les deux', async () => {
    mockBoutiqueFindByPk.mockResolvedValue({ vendeurId: 'vend-1' });
    await AvisService.avisBoutique('b-1');
    expect(mockAvisFindAll.mock.calls[0][0].where).toEqual({
      boutiqueId: 'b-1', produitId: null,
    });
  });

  test('les moyennes de boutiques en lot excluent elles aussi les avis produit', async () => {
    mockAvisFindAll.mockResolvedValue([]);
    await AvisService.moyennesPourBoutiques(['b-1', 'b-2']);
    expect(mockAvisFindAll.mock.calls[0][0].where).toMatchObject({ produitId: null });
  });

  test('« mon avis » sur une boutique ne rend pas un avis produit', async () => {
    mockAvisFindOne.mockResolvedValue(null);
    await AvisService.monAvis('ach-1', 'b-1');
    expect(mockAvisFindOne.mock.calls[0][0].where).toEqual({
      acheteurId: 'ach-1', boutiqueId: 'b-1', produitId: null,
    });
  });

  test('retirer son avis de boutique ne retire pas ses avis produit', async () => {
    mockAvisDestroy.mockResolvedValue(1);
    await AvisService.supprimerAvis('ach-1', 'b-1');
    expect(mockAvisDestroy.mock.calls[0][0].where).toEqual({
      acheteurId: 'ach-1', boutiqueId: 'b-1', produitId: null,
    });
  });
});

describe('Lire les avis d\'un produit', () => {
  const avis = (id, note, acheteurId) => ({
    id, note, acheteurId,
    toJSON: () => ({ id, note, acheteurId }),
  });

  test('rend la répartition par note, et pas seulement la moyenne', async () => {
    // Un 4,2 fait de quatre-vingts « 4 » ne se lit pas comme un 4,2 fait de
    // moitié de « 5 » et moitié de « 3 ».
    mockAvisFindAll.mockResolvedValue([
      avis('a1', 5, 'ach-1'), avis('a2', 5, 'ach-2'), avis('a3', 1, 'ach-3'),
    ]);
    mockAvisFindOne.mockResolvedValue({ moyenne: '3.6666', total: '3' });

    const res = await AvisService.avisProduit('p-1');

    expect(res.repartition).toEqual({ 1: 1, 2: 0, 3: 0, 4: 0, 5: 2 });
    expect(res.moyenne).toBe(3.7);
    expect(res.total).toBe(3);
  });

  test('le badge « achat vérifié » se vérifie à l\'article près', async () => {
    mockAvisFindAll.mockResolvedValue([avis('a1', 5, 'ach-1'), avis('a2', 2, 'ach-2')]);
    // Seul `ach-1` a reçu CE produit. `ach-2` a commandé chez le vendeur,
    // mais pas cet article-là : son avis reste publié, sans le badge.
    mockLigneFindAll.mockResolvedValue([{ commande: { acheteurId: 'ach-1' } }]);

    const res = await AvisService.avisProduit('p-1');

    expect(res.avis.find((a) => a.id === 'a1').achatVerifie).toBe(true);
    expect(res.avis.find((a) => a.id === 'a2').achatVerifie).toBe(false);
  });

  test('l\'achat vérifié passe par les lignes de commande livrées et non remboursées', async () => {
    await AvisService.acheteursAvecAchatProduit('p-1', ['ach-1']);

    const appel = mockLigneFindAll.mock.calls[0][0];
    expect(appel.where).toEqual({ produitId: 'p-1' });
    const jointure = appel.include[0];
    expect(jointure.required).toBe(true);
    expect(jointure.where.statut).toBe('livree');
    // Un remboursement défait l'achat : il ne vaut plus badge.
    expect(jointure.where.statutPaiement).toBeDefined();
  });

  test('aucune requête quand il n\'y a personne à vérifier', async () => {
    const res = await AvisService.acheteursAvecAchatProduit('p-1', []);
    expect(res.size).toBe(0);
    expect(mockLigneFindAll).not.toHaveBeenCalled();
  });

  test('un produit sans avis rend zéro, pas une erreur', async () => {
    mockAvisFindAll.mockResolvedValue([]);
    mockAvisFindOne.mockResolvedValue({ moyenne: null, total: '0' });

    const res = await AvisService.avisProduit('p-1');

    expect(res).toMatchObject({ moyenne: 0, total: 0, avis: [] });
    expect(res.repartition).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  });
});

describe('Notes des produits en lot, pour les cartes du catalogue', () => {
  test('une seule requête par page, et une moyenne arrondie au dixième', async () => {
    mockAvisFindAll.mockResolvedValue([
      { produitId: 'p-1', moyenne: '4.6666', total: '3' },
      { produitId: 'p-2', moyenne: '5', total: '1' },
    ]);

    const map = await AvisService.moyennesPourProduits(['p-1', 'p-2', 'p-3']);

    expect(mockAvisFindAll).toHaveBeenCalledTimes(1);
    expect(map.get('p-1')).toEqual({ moyenne: 4.7, total: 3 });
    expect(map.get('p-2')).toEqual({ moyenne: 5, total: 1 });
    // Un produit sans avis n'entre pas dans la carte : l'appelant affiche
    // alors zéro étoile, pas « 0/5 ».
    expect(map.has('p-3')).toBe(false);
  });

  test('ne demande rien quand la liste est vide', async () => {
    const map = await AvisService.moyennesPourProduits([]);
    expect(map.size).toBe(0);
    expect(mockAvisFindAll).not.toHaveBeenCalled();
  });

  test('dédoublonne les identifiants avant d\'interroger la base', async () => {
    mockAvisFindAll.mockResolvedValue([]);
    await AvisService.moyennesPourProduits(['p-1', 'p-1', null, 'p-2']);
    expect(mockAvisFindAll.mock.calls[0][0].where.produitId).toEqual(['p-1', 'p-2']);
  });
});
