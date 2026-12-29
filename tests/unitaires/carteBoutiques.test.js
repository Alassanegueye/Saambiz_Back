/**
 * La carte des boutiques, et les deux rayons classés de l'accueil.
 *
 * ── POURQUOI UNE MÉTHODE DE PLUS POUR LA CARTE ──
 *
 * `AcheteurService.boutiquesProches` existait déjà. Elle ne convient pas, et
 * ces tests fixent les quatre différences qui comptent :
 *
 *  1. elle exige un compte — la carte est ce qui peut décider un visiteur à
 *     s'inscrire, la lui cacher est un contresens ;
 *  2. elle ne filtre ni la boutique suspendue, ni celle en pause, ni le
 *     vendeur désactivé : tous apparaissaient sur le résultat ;
 *  3. elle n'a aucune limite — à 500 km, elle rend la base entière ;
 *  4. elle renvoie la ligne complète, blocs de vitrine compris, pour afficher
 *     un nom et un logo.
 *
 * ── ET POURQUOI LES RAYONS PORTENT UN SEUIL ──
 *
 * « Top des ventes » trié sans filtre remonte, sur une place jeune, des
 * articles à zéro vente : le tri n'a rien à départager, et le rayon affiche
 * donc les mêmes produits que « Nouveautés » sous un titre qui promet autre
 * chose.
 */

const mockBoutique = { findAll: jest.fn(async () => []) };
const mockProduit = { findAndCountAll: jest.fn(async () => ({ rows: [], count: 0 })) };

jest.mock('../../src/models', () => ({
  Boutique: mockBoutique,
  Produit: mockProduit,
  Utilisateur: {},
  Categorie: { findAll: jest.fn(async () => []) },
  Promotion: {},
  ProduitImage: {},
  Avis: { findAll: jest.fn(async () => []) },
}));
jest.mock('../../src/config/db', () => ({
  define: jest.fn(() => ({})),
  transaction: jest.fn(),
}));
jest.mock('../../src/services/categories/categorie.service', () => ({
  trouver: jest.fn(),
  getAllCategories: jest.fn(async () => ({ categories: [] })),
}));
jest.mock('../../src/services/catalogue/rechercheFloue', () => ({
  disponible: jest.fn(async () => false),
  conditions: jest.fn(() => ({ motif: '%x%', ressemblance: null, pertinence: null })),
  appliquerSeuil: jest.fn(),
}));

const CatalogueService = require('../../src/services/catalogue/catalogue.service');

beforeEach(() => {
  jest.clearAllMocks();
  mockBoutique.findAll.mockResolvedValue([]);
  mockProduit.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });
});

/** Une boutique telle que la requête la rend. */
function boutique(extra = {}) {
  return {
    toJSON: () => ({
      id: 'b-1',
      nom: 'Chez Awa',
      slug: 'chez-awa',
      logo: 'https://img/logo.jpg',
      categorie: 'Mode',
      ville: 'Dakar',
      localisation: 'Médina',
      telephone: '770000000',
      whatsapp: null,
      latitude: '14.7167',
      longitude: '-17.4677',
      distance: 1.234,
      vendeur: { id: 'v-1', statutValidation: 'approuve' },
      ...extra,
    }),
  };
}

/** Les options passées au dernier `Boutique.findAll`. */
function optionsCarte() {
  return mockBoutique.findAll.mock.calls[0][0];
}

// ════════════════════════════════════════════════════════════════════
//  LA CARTE
// ════════════════════════════════════════════════════════════════════

describe('Les boutiques sur la carte', () => {
  test('rend les coordonnées, sans quoi aucune épingle ne se pose', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    const { boutiques } = await CatalogueService.boutiquesSurCarte({
      lat: 14.69, lng: -17.44,
    });

    expect(boutiques[0].latitude).toBe(14.7167);
    expect(boutiques[0].longitude).toBe(-17.4677);
    // Rendues en NOMBRES : Sequelize donne les DECIMAL en chaînes, et une
    // chaîne passée à une carte ne place rien.
    expect(typeof boutiques[0].latitude).toBe('number');
    expect(boutiques[0].distanceKm).toBe(1.2);
  });

  test('n’expose que ce qu’une épingle affiche', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    const { boutiques } = await CatalogueService.boutiquesSurCarte({
      lat: 14.69, lng: -17.44,
    });

    // Pas de blocs de vitrine, pas de description, pas de sections : des
    // dizaines de kilo-octets par épingle pour rien.
    expect(Object.keys(boutiques[0]).sort()).toEqual([
      'categorie', 'distanceKm', 'id', 'latitude', 'localisation', 'logo',
      'longitude', 'nom', 'slug', 'telephone', 'verifiee', 'whatsapp',
    ]);
  });

  test('écarte les boutiques suspendues, en pause et sans position', async () => {
    await CatalogueService.boutiquesSurCarte({ lat: 14.69, lng: -17.44 });
    const { where, include } = optionsCarte();

    expect(where.statut).toBe('actif');
    expect(where.enPause).toBe(false);
    // Une boutique sans coordonnées ne se devine pas : elle est simplement
    // absente de la carte.
    expect(where.latitude).toBeDefined();
    expect(where.longitude).toBeDefined();
    // Et le vendeur doit être actif : `required: true` fait un INNER JOIN.
    expect(include[0]).toMatchObject({ required: true, where: { statut: 'actif' } });
  });

  test('le rayon est appliqué dans le WHERE, pas en HAVING', async () => {
    await CatalogueService.boutiquesSurCarte({ lat: 14.69, lng: -17.44, rayon: 30 });
    const { where } = optionsCarte();

    // En `having`, le filtre s'évalue après le tri ET la limite : on rendait
    // les 100 plus proches, puis on en écartait, et la carte arrivait à
    // moitié vide.
    const clause = JSON.stringify(where[Object.getOwnPropertySymbols(where)
      .find((s) => String(s) === 'Symbol(and)')]);
    expect(clause).toContain('<= 30');
  });

  test('la distance est bornée pour que acos ne rende pas NaN', async () => {
    await CatalogueService.boutiquesSurCarte({ lat: 14.69, lng: -17.44 });
    const sql = JSON.stringify(optionsCarte().attributes);

    // Les arrondis flottants donnent 1.0000000000000002 pour un point
    // confondu avec le centre, et `acos` rend alors NaN : une distance nulle
    // devenait une boutique sans distance.
    expect(sql).toContain('LEAST(1, GREATEST(-1');
  });

  test('le rayon par défaut couvre Dakar, le maximum est plafonné', async () => {
    const parDefaut = await CatalogueService.boutiquesSurCarte({
      lat: 14.69, lng: -17.44,
    });
    expect(parDefaut.rayonKm).toBe(25);

    const trop = await CatalogueService.boutiquesSurCarte({
      lat: 14.69, lng: -17.44, rayon: 5000,
    });
    // Au-delà, la carte montre un pays et une épingle n'y veut plus rien dire.
    expect(trop.rayonKm).toBe(200);
  });

  test('le nombre d’épingles est plafonné', async () => {
    await CatalogueService.boutiquesSurCarte({ lat: 14.69, lng: -17.44, limit: 9999 });

    expect(optionsCarte().limit).toBe(300);
  });

  test('des coordonnées invalides sont refusées', async () => {
    await expect(
      CatalogueService.boutiquesSurCarte({ lat: 'ici', lng: -17.44 }),
    ).rejects.toThrow(/coordonnées/i);

    await expect(
      CatalogueService.boutiquesSurCarte({ lat: 91, lng: -17.44 }),
    ).rejects.toThrow(/coordonnées/i);
  });

  test('rend le centre demandé, pour que la carte s’y positionne', async () => {
    const res = await CatalogueService.boutiquesSurCarte({ lat: 14.69, lng: -17.44 });

    expect(res.centre).toEqual({ latitude: 14.69, longitude: -17.44 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LES RAYONS CLASSÉS
// ════════════════════════════════════════════════════════════════════

describe('Top des ventes et Les plus consultés', () => {
  /** La clause `where` du dernier `findAndCountAll`. */
  function where() {
    return mockProduit.findAndCountAll.mock.calls[0][0].where;
  }

  test('« Top des ventes » écarte les articles à zéro vente', async () => {
    await CatalogueService.lister({ tri: 'ventes', ventesMin: 1 });

    expect(where().nombre_ventes).toBeDefined();
  });

  test('« Les plus consultés » applique son propre seuil', async () => {
    await CatalogueService.lister({ tri: 'vues', vuesMin: 5 });

    expect(where().vues).toBeDefined();
  });

  test('sans seuil, aucun filtre n’est posé', async () => {
    // Les autres appels au catalogue ne doivent pas hériter du filtre.
    await CatalogueService.lister({ tri: 'recents' });

    expect(where().nombre_ventes).toBeUndefined();
    expect(where().vues).toBeUndefined();
  });

  test('les deux tris ne mesurent pas la même chose', async () => {
    // `populaires` mêle ventes et vues ; les séparer est tout l'intérêt des
    // deux rayons — un article très vu et peu acheté a un problème de prix
    // ou de photo, et c'est l'écart qui le dit.
    await CatalogueService.lister({ tri: 'ventes' });
    const ventes = JSON.stringify(mockProduit.findAndCountAll.mock.calls[0][0].order);
    mockProduit.findAndCountAll.mockClear();

    await CatalogueService.lister({ tri: 'vues' });
    const vues = JSON.stringify(mockProduit.findAndCountAll.mock.calls[0][0].order);

    expect(ventes).toContain('nombre_ventes');
    expect(vues).toContain('vues');
    expect(ventes).not.toEqual(vues);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE SCAN
// ════════════════════════════════════════════════════════════════════

describe('La recherche par code-barres', () => {
  function where() {
    return mockProduit.findAndCountAll.mock.calls[0][0].where;
  }

  test('ne garde que les chiffres du code scanné', async () => {
    await CatalogueService.lister({ codeBarres: '618-110 0100231' });

    expect(where().code_barres).toBe('6181100100231');
  });

  test('cherche une égalité, et non un début de code', async () => {
    await CatalogueService.lister({ codeBarres: '6181100100231' });

    // En `iLike '%618%'`, un scan rendrait tout le catalogue d'un fabricant.
    expect(typeof where().code_barres).toBe('string');
  });

  test('un scan illisible ne trouve rien, et ne rend pas tout', async () => {
    await CatalogueService.lister({ codeBarres: 'abcd' });

    expect(where().code_barres).toBe('');
  });
});
