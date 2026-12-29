/**
 * Le catalogue public doit SÉLECTIONNER la colonne de la vidéo.
 *
 * `_formater` construit la vidéo avec `videoPublique(p.videoUrl)`. Si
 * `videoUrl` n'est pas dans la liste d'attributs de la requête, Sequelize ne
 * met jamais la valeur sur l'instance : `p.videoUrl` vaut `undefined`, et
 * `videoPublique` répond `null`. Aucune erreur, aucun test rouge, et la
 * vidéo disparaît simplement pour TOUS les produits côté acheteur.
 *
 * C'est exactement ce qui a été livré : la vitrine affichait la vidéo —
 * son propre service sélectionnait bien la colonne — mais l'application ne
 * la montrait nulle part, ni en liste, ni sur la fiche, ni dans les
 * sections d'une boutique.
 *
 * Les TROIS points d'entrée sont couverts, parce qu'ils partagent la même
 * constante `ATTRIBUTS` : la réparer à un seul endroit ne prouverait pas
 * que les autres suivent.
 *
 * Le mock des modèles est un Proxy, et non la liste figée des autres
 * fichiers de tests : `_enrichir` passe par `VarianteService`, qui lit un
 * modèle de plus. Une liste close oblige à deviner d'avance tout ce que la
 * chaîne touchera, et casse dès qu'un service en ajoute un. Chaque modèle
 * reçoit en plus ses PROPRES fonctions : dans un mock construit par
 * `{ ...vide }`, les modèles se partagent les mêmes `jest.fn`, et régler
 * `Boutique.findOne` règle aussi `Produit.findOne`.
 */

jest.mock('../../src/models', () => {
  const modeles = {};
  const neuf = () => ({
    findAll: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findByPk: jest.fn().mockResolvedValue(null),
    count: jest.fn().mockResolvedValue(0),
    findAndCountAll: jest.fn().mockResolvedValue({ rows: [], count: 0 }),
  });
  return new Proxy({}, {
    get: (_, nom) => {
      if (typeof nom !== 'string') return undefined;
      modeles[nom] = modeles[nom] || neuf();
      return modeles[nom];
    },
  });
});
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(), define: jest.fn(() => ({})),
  fn: jest.fn(), col: jest.fn(), literal: jest.fn(),
}));

const { Produit, Boutique } = require('../../src/models');
const CatalogueService = require('../../src/services/catalogue/catalogue.service');

const UUID = '11111111-1111-1111-1111-111111111111';

/** Les attributs du dernier appel passé à `methode`. */
const attributsDemandes = (methode) => methode.mock.calls.at(-1)[0].attributes;

describe('la colonne de la vidéo est demandée partout où le catalogue formate un produit', () => {
  beforeEach(() => {
    Produit.findAndCountAll.mockClear().mockResolvedValue({ rows: [], count: 0 });
    Produit.findAll.mockClear().mockResolvedValue([]);
    Produit.findOne.mockClear().mockResolvedValue(null);
    Boutique.findOne.mockClear().mockResolvedValue(null);
  });

  test('la liste du catalogue', async () => {
    await CatalogueService.lister({});
    expect(attributsDemandes(Produit.findAndCountAll)).toContain('videoUrl');
  });

  test('la fiche d’un produit', async () => {
    // `findOne` répond `null` : la fiche lève « produit introuvable », mais
    // la requête a déjà été formée, et c'est elle qu'on inspecte.
    await expect(CatalogueService.detail(UUID)).rejects.toThrow();
    expect(attributsDemandes(Produit.findOne)).toContain('videoUrl');
  });

  test('les sections d’une boutique', async () => {
    const plain = {
      id: 'b1',
      vendeurId: 'v1',
      slug: 'ma-boutique',
      vitrineSectionsPerso: [
        { id: 's1', titre: 'Nos promos du moment', produitIds: [UUID] },
      ],
    };
    Boutique.findOne.mockResolvedValue({ ...plain, toJSON: () => plain });

    await CatalogueService.boutique('b1');
    expect(attributsDemandes(Produit.findAll)).toContain('videoUrl');
  });
});
