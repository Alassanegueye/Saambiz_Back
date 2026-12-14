/**
 * Prix d'affichage dans d'autres devises.
 *
 * Un vendeur peut annoncer son produit en euros ou en dollars à côté de son
 * prix en francs, pour ses clients de la diaspora. Deux choses comptent, et
 * ce fichier ne teste qu'elles :
 *
 *  1. CE QUI ENTRE. La colonne est un JSONB : sans contrôle à l'écriture,
 *     elle accepterait un code inventé, un montant négatif, ou deux prix
 *     pour la même devise — et c'est l'écran du client qui le découvrirait.
 *
 *  2. CE QUI SORT, DES DEUX CÔTÉS. L'application et le site public d'une
 *     boutique lisent deux services différents. S'ils ne renvoient pas la
 *     même chose, le même produit annonce deux prix selon l'endroit où on
 *     le regarde. Le test les compare donc l'un à l'autre.
 *
 * Ce que ces prix ne sont pas : un moyen de payer. Le franc CFA reste la
 * devise de la transaction, et rien ici ne touche au panier ni au paiement.
 */
jest.mock('../../src/services/stockage/upload.service', () => ({
  uploadImage: jest.fn(),
  deleteImage: jest.fn().mockResolvedValue(undefined),
  estImageMatricielle: jest.fn(),
}));

const {
  normaliserPrixDevises,
  prixDevisesPublics,
  MAX_PRIX_DEVISES,
} = require('../../src/utils/devises');
const CatalogueService = require('../../src/services/catalogue/catalogue.service');
const VitrineService = require('../../src/services/vitrine/vitrine.service');

const PRODUIT = {
  id: 'p1',
  nom: 'Bissap 1L',
  description: 'Jus de bissap',
  prix: '3000.00',
  prix_promo: null,
  prix_devises: [{ devise: 'EUR', prix: 4.5 }, { devise: 'USD', prix: 5 }],
  quantite: 10,
  disponible: true,
  attributs: null,
};

describe('Ce qui entre', () => {
  it('accepte une liste propre et range les montants en nombres', () => {
    const liste = normaliserPrixDevises([
      { devise: 'eur', prix: '4.5' },
      { devise: 'USD', prix: 5 },
    ]);
    expect(liste).toEqual([
      { devise: 'EUR', prix: 4.5 },
      { devise: 'USD', prix: 5 },
    ]);
  });

  it('lit la forme JSON, celle du formulaire multipart', () => {
    const liste = normaliserPrixDevises('[{"devise":"EUR","prix":12.5}]');
    expect(liste).toEqual([{ devise: 'EUR', prix: 12.5 }]);
  });

  it('arrondit à deux décimales, comme les devises qu’on accepte', () => {
    expect(normaliserPrixDevises([{ devise: 'EUR', prix: 4.567 }]))
      .toEqual([{ devise: 'EUR', prix: 4.57 }]);
  });

  it('refuse une devise inconnue plutôt que de l’afficher au client', () => {
    expect(() => normaliserPrixDevises([{ devise: 'XYZ', prix: 10 }]))
      .toThrow(/Devise inconnue/);
  });

  it('refuse XOF : le franc CFA, c’est déjà le prix du produit', () => {
    expect(() => normaliserPrixDevises([{ devise: 'XOF', prix: 3000 }]))
      .toThrow(/Devise inconnue/);
  });

  it('refuse deux prix pour la même devise', () => {
    expect(() => normaliserPrixDevises([
      { devise: 'EUR', prix: 4.5 },
      { devise: 'EUR', prix: 5 },
    ])).toThrow(/un seul prix par devise/);
  });

  it('refuse un montant nul, négatif ou illisible', () => {
    for (const prix of [0, -3, 'gratuit', null]) {
      expect(() => normaliserPrixDevises([{ devise: 'EUR', prix }]))
        .toThrow(/prix invalide/i);
    }
  });

  it('refuse au-delà du plafond, sans quoi la colonne est un champ libre', () => {
    const trop = Array.from({ length: MAX_PRIX_DEVISES + 1 }, (_, i) => ({
      devise: Object.keys(require('../../src/utils/devises').DEVISES)[i],
      prix: 10,
    }));
    expect(() => normaliserPrixDevises(trop)).toThrow(new RegExp(`${MAX_PRIX_DEVISES} au plus`));
  });

  it('refuse ce qui n’est même pas une liste', () => {
    expect(() => normaliserPrixDevises('{}')).toThrow(/liste attendue/);
    expect(() => normaliserPrixDevises('pas du json')).toThrow(/illisible/);
  });

  it('distingue « aucun » de « n’y touche pas »', () => {
    // Une liste vide, c'est le vendeur qui les retire.
    expect(normaliserPrixDevises([])).toBeNull();
    expect(normaliserPrixDevises(null)).toBeNull();
    expect(normaliserPrixDevises('')).toBeNull();
    // Un client qui n'en parle pas ne doit pas effacer ce qui est en place.
    expect(normaliserPrixDevises(undefined)).toBeUndefined();
  });
});

describe('Ce qui sort', () => {
  it('ajoute le symbole, pour que chaque client n’ait pas sa table', () => {
    expect(prixDevisesPublics([{ devise: 'EUR', prix: 4.5 }])).toEqual([
      { devise: 'EUR', prix: 4.5, symbole: '€', nom: 'Euro' },
    ]);
  });

  it('écarte en silence ce qu’une vieille ligne contiendrait d’illisible', () => {
    expect(prixDevisesPublics([
      { devise: 'EUR', prix: 4.5 },
      { devise: 'XYZ', prix: 9 },
      { devise: 'USD', prix: 'beaucoup' },
      null,
    ])).toEqual([{ devise: 'EUR', prix: 4.5, symbole: '€', nom: 'Euro' }]);
  });

  it('ne renvoie rien du tout quand le produit n’a que son prix en francs', () => {
    expect(prixDevisesPublics(null)).toEqual([]);
    expect(CatalogueService._formater({ ...PRODUIT, prix_devises: null }).prixDevises)
      .toEqual([]);
  });

  it('l’application et le site public annoncent les mêmes prix', () => {
    const app = CatalogueService._formater(PRODUIT);
    const site = VitrineService._exposerProduit(PRODUIT);

    expect(app.prixDevises).toEqual([
      { devise: 'EUR', prix: 4.5, symbole: '€', nom: 'Euro' },
      { devise: 'USD', prix: 5, symbole: '$', nom: 'Dollar américain' },
    ]);
    expect(site.prixDevises).toEqual(app.prixDevises);
  });

  it('le prix encaissé reste celui en francs, quoi qu’affichent les devises', () => {
    const app = CatalogueService._formater({
      ...PRODUIT,
      prix: '3000.00',
      prix_promo: '2000.00',
    });

    expect(app.prix).toBe(3000);
    expect(app.prixPromo).toBe(2000);
    // La remise porte sur les francs seuls : les montants en devises sont
    // ceux que le vendeur a écrits, pas des conversions à recalculer.
    expect(app.remise).toBe(33);
    expect(app.prixDevises.map((d) => d.prix)).toEqual([4.5, 5]);
  });
});
