/**
 * Où se range un produit ÉPUISÉ dans les promotions.
 *
 * Le catalogue public ne filtre que sur `statut: 'approuve'` : un article
 * épuisé ou retiré par son vendeur reste visible, grisé par l'application.
 * C'est voulu — le client voit qu'il existe, peut l'aimer et suivre la
 * boutique pour son retour.
 *
 * Mais rien ne le rangeait, et le tri par remise le remontait volontiers en
 * tête : sur l'accueil, les DEUX PREMIÈRES cartes de « Promotions du
 * moment » étaient grisées pendant que des promos disponibles attendaient
 * derrière, hors de l'écran.
 *
 * Deux endroits décident de cet ordre, et il faut les deux :
 *   - la requête, qui classe la page entière (et donc aussi la page
 *     « Voir tout », paginée, que le tri en mémoire ne touche jamais) ;
 *   - le tri en mémoire de `promotions()`, qui reclasse ensuite par urgence
 *     et défaisait le travail de la requête.
 */

jest.mock('../../src/models', () => {
  const vide = {
    findAll: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findByPk: jest.fn().mockResolvedValue(null),
    count: jest.fn().mockResolvedValue(0),
    findAndCountAll: jest.fn().mockResolvedValue({ rows: [], count: 0 }),
  };
  return {
    Produit: { ...vide },
    Boutique: { ...vide },
    Utilisateur: { ...vide },
    Categorie: { ...vide },
    Promotion: { ...vide },
    ProduitImage: { ...vide },
    Avis: { ...vide },
    Favori: { ...vide },
  };
});
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(), define: jest.fn(() => ({})),
  fn: jest.fn(), col: jest.fn(), literal: jest.fn(),
}));

const { Produit } = require('../../src/models');
const CatalogueService = require('../../src/services/catalogue/catalogue.service');

/** Le texte SQL des clauses ORDER BY passées à la requête. */
function clausesOrdre() {
  const { order } = Produit.findAndCountAll.mock.calls.at(-1)[0];
  return order.map(([colonne]) =>
    colonne && typeof colonne === 'object' && 'val' in colonne
      ? String(colonne.val)
      : String(colonne)
  );
}

const EST_ACHETABLE = /COALESCE\("Produit"\."disponible"/;

describe('la requête range les épuisés en dernier, mais seulement en promo', () => {
  beforeEach(() => {
    Produit.findAndCountAll.mockClear();
    Produit.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });
  });

  test('en promotion, « encore achetable » passe avant le tri demandé', async () => {
    await CatalogueService.lister({ promo: true, tri: 'promos' });
    const clauses = clausesOrdre();
    expect(clauses[0]).toMatch(EST_ACHETABLE);
    expect(clauses.length).toBeGreaterThan(1); // le tri demandé le suit
  });

  test('le sens est DESC : ce qui est achetable (TRUE) d’abord', async () => {
    // Sous Postgres, ASC mettrait FALSE en tête — exactement l'inverse.
    await CatalogueService.lister({ promo: '1' });
    const [, sens] = Produit.findAndCountAll.mock.calls.at(-1)[0].order[0];
    expect(sens).toBe('DESC');
  });

  test('la disponibilité est lue à l’abri des NULL', async () => {
    // `disponible` et `quantite` acceptent NULL, et un NULL dans un
    // `ORDER BY ... DESC` remonterait en PREMIER.
    await CatalogueService.lister({ promo: true });
    expect(clausesOrdre()[0]).toMatch(/COALESCE\("Produit"\."quantite", 0\) > 0/);
  });

  test('hors promotion, l’ordre du catalogue ne bouge pas', async () => {
    // Une catégorie ou une boutique montre son catalogue tel qu'il est.
    await CatalogueService.lister({ tri: 'recents' });
    expect(clausesOrdre().some((c) => EST_ACHETABLE.test(c))).toBe(false);
  });

  test('un `promo` qui n’en est pas un ne change rien', async () => {
    await CatalogueService.lister({ promo: 'peut-etre' });
    expect(clausesOrdre().some((c) => EST_ACHETABLE.test(c))).toBe(false);
  });
});

describe('le carrousel reclasse par urgence sans remonter les épuisés', () => {
  const produit = (nom, extra = {}) => ({
    nom,
    disponible: true,
    enRupture: false,
    remise: 10,
    finPromotion: null,
    ...extra,
  });

  async function ordreRendu(produits) {
    jest
      .spyOn(CatalogueService, 'lister')
      .mockResolvedValue({ produits: [...produits] });
    const res = await CatalogueService.promotions({ limit: 30 });
    CatalogueService.lister.mockRestore();
    return res.produits.map((p) => p.nom);
  }

  test('l’épuisé passe derrière, même s’il finit le plus tôt', async () => {
    // Le cas qui cassait : une date de fin proche suffisait à le remonter.
    const ordre = await ordreRendu([
      produit('Épuisé', {
        disponible: false,
        finPromotion: '2030-01-01T00:00:00Z',
      }),
      produit('Dispo', { finPromotion: '2030-06-01T00:00:00Z' }),
    ]);
    expect(ordre).toEqual(['Dispo', 'Épuisé']);
  });

  test('« en rupture » compte comme épuisé', async () => {
    // En ligne, mais il n'en reste rien : le bouton « + » a disparu.
    const ordre = await ordreRendu([
      produit('Rupture', { enRupture: true }),
      produit('Dispo'),
    ]);
    expect(ordre).toEqual(['Dispo', 'Rupture']);
  });

  test('entre disponibles, l’urgence décide toujours', async () => {
    const ordre = await ordreRendu([
      produit('Plus tard', { finPromotion: '2030-12-01T00:00:00Z' }),
      produit('Bientôt', { finPromotion: '2030-02-01T00:00:00Z' }),
    ]);
    expect(ordre).toEqual(['Bientôt', 'Plus tard']);
  });

  test('entre disponibles sans date, la plus grosse remise d’abord', async () => {
    const ordre = await ordreRendu([
      produit('Petite', { remise: 5 }),
      produit('Grosse', { remise: 40 }),
    ]);
    expect(ordre).toEqual(['Grosse', 'Petite']);
  });

  test('entre épuisés, l’ordre habituel reprend ses droits', async () => {
    const ordre = await ordreRendu([
      produit('Épuisé tard', {
        disponible: false,
        finPromotion: '2030-12-01T00:00:00Z',
      }),
      produit('Épuisé tôt', {
        disponible: false,
        finPromotion: '2030-02-01T00:00:00Z',
      }),
    ]);
    expect(ordre).toEqual(['Épuisé tôt', 'Épuisé tard']);
  });
});
