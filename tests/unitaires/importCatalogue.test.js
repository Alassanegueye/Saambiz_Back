/**
 * L'import du catalogue par fichier CSV.
 *
 * ── CE QUE CES TESTS DÉFENDENT, ET POURQUOI ──
 *
 * L'import est la fonctionnalité la plus facile à écrire à moitié. Elle
 * marche sur le fichier que son auteur a sous la main, et échoue sur celui du
 * vendeur — qui n'est jamais le même, parce qu'il sort d'Excel en français.
 * Trois pièges, tous vérifiés ici :
 *
 *  1. LE POINT-VIRGULE. Excel en français écrit `nom;prix`. Un analyseur qui
 *     ne lit que la virgule rend une seule colonne, et le vendeur voit
 *     « colonne prix introuvable » sur un fichier où elle est bien là ;
 *  2. LE BOM. Trois octets invisibles en tête de fichier, et la première
 *     colonne s'appelle « \uFEFFnom » — introuvable, sur un fichier qui a
 *     l'air parfait ;
 *  3. LES NOMBRES ÉCRITS À LA MAIN. « 12 500 », « 12.500 FCFA », « 12,50 » :
 *     `Number()` rend `NaN` sur les trois.
 *
 * Et surtout le point qui décide de l'usage réel : RENVOYER LE MÊME FICHIER
 * DEUX FOIS NE DOIT PAS DOUBLER LE CATALOGUE. C'est ce que fera tout vendeur
 * qui corrige trois lignes sur deux cents.
 */

const mockProduit = {
  findAll: jest.fn(async () => []),
  bulkCreate: jest.fn(async (lignes) => lignes.map((l, i) => ({ id: `p${i}`, ...l }))),
};
const mockCategorie = { findAll: jest.fn(async () => []) };

jest.mock('../../src/models', () => ({
  Produit: mockProduit,
  Categorie: mockCategorie,
}));
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(async (fn) => fn({ id: 't' })),
  define: jest.fn(() => ({})),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const ImportCatalogueService = require('../../src/services/produits/importCatalogue.service');
const { nombreHumain } = ImportCatalogueService;
const { analyser, devinerSeparateur } = require('../../src/utils/csv');

const VENDEUR = 'vendeur-1';

beforeEach(() => {
  jest.clearAllMocks();
  mockProduit.findAll.mockResolvedValue([]);
  mockProduit.bulkCreate.mockImplementation(
    async (lignes) => lignes.map((l, i) => ({ id: `p${i}`, ...l })),
  );
  mockCategorie.findAll.mockResolvedValue([
    { id: 'cat-mode', nom: 'Mode' },
    { id: 'cat-alim', nom: 'Alimentation' },
  ]);
});

/** Les articles que l'import a voulu créer. */
function creees() {
  return mockProduit.bulkCreate.mock.calls[0]?.[0] || [];
}

// ════════════════════════════════════════════════════════════════════
//  LE FICHIER TEL QUE LE VENDEUR L'ENVOIE
// ════════════════════════════════════════════════════════════════════

describe('Le fichier d’Excel en français', () => {
  test('le point-virgule est reconnu comme séparateur', () => {
    expect(devinerSeparateur('nom;prix;stock')).toBe(';');
    expect(devinerSeparateur('nom,prix,stock')).toBe(',');
    // À égalité, la virgule : c'est le CSV de la norme.
    expect(devinerSeparateur('nom')).toBe(',');
  });

  test('une description contenant une virgule ne change pas le séparateur', () => {
    // Le séparateur se devine sur l'EN-TÊTE seulement : « rouge, taille L »
    // dans une description ferait sinon pencher vers la virgule.
    const lignes = analyser(
      'nom;prix;description\nRobe;15000;"Coupe droite, taille L"\n',
    );
    expect(lignes[1]).toEqual(['Robe', '15000', 'Coupe droite, taille L']);
  });

  test('un champ entre guillemets peut contenir un retour à la ligne', () => {
    const lignes = analyser('nom;prix\n"Robe\nwax";15000\n');
    expect(lignes[1]).toEqual(['Robe\nwax', '15000']);
  });

  test('deux guillemets de suite font un guillemet', () => {
    const lignes = analyser('nom;prix\n"Robe ""Awa""";15000\n');
    expect(lignes[1][0]).toBe('Robe "Awa"');
  });

  test('les lignes vides de fin sont ignorées', () => {
    // Tout export se termine par un retour à la ligne : sans ce filtre, le
    // vendeur lirait « ligne 3 : nom manquant » sur un fichier de deux lignes.
    expect(analyser('nom;prix\nRobe;15000\n\n\n')).toHaveLength(2);
  });

  test('le BOM d’Excel ne se retrouve pas dans l’en-tête', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, '\uFEFFnom;prix\nRobe wax;15000\n',
    );

    // Sans le retrait du BOM, la colonne s'appellerait « \uFEFFnom » et
    // l'import échouerait sur « colonne nom introuvable ».
    expect(rapport.erreurs).toHaveLength(0);
    expect(rapport.aCreer).toHaveLength(1);
  });

  test('les intitulés sont reconnus quelle que soit leur écriture', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR,
      'Nom du produit;PRIX DE VENTE (FCFA);Catégorie;Quantité en stock\n'
      + 'Robe wax;15000;Mode;12\n',
    );

    expect(rapport.erreurs).toHaveLength(0);
    expect(rapport.aCreer[0]).toMatchObject({
      nom: 'Robe wax', prix: 15000, categorieId: 'cat-mode', quantite: 12,
    });
  });

  test('un fichier Excel binaire est refusé avec la marche à suivre', async () => {
    // Pas par le middleware ici — c'est lui qui filtre l'extension — mais le
    // message doit rester actionnable quand le contenu n'a aucun en-tête.
    await expect(
      ImportCatalogueService.analyserFichier(VENDEUR, 'PK\u0003\u0004 binaire'),
    ).rejects.toThrow(/modèle/i);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LES NOMBRES ÉCRITS PAR UN HUMAIN
// ════════════════════════════════════════════════════════════════════

describe('La lecture d’un prix', () => {
  test.each([
    ['15000', 15000],
    ['15 000', 15000],
    ['15000 FCFA', 15000],
    ['12.500', 12500],   // point séparateur de milliers (Excel français)
    ['12,50', 12.5],     // virgule décimale
    ['1.234.567', 1234567],
    ['12.50', 12.5],     // deux décimales : un point décimal
    ['0', 0],
  ])('« %s » vaut %s', (brut, attendu) => {
    expect(nombreHumain(brut)).toBe(attendu);
  });

  test('une cellule vide ou illisible n’est pas un zéro', () => {
    // Zéro serait un prix valide ; `null` veut dire « rien n'a été écrit »,
    // et c'est ce que le rapport doit dire au vendeur.
    expect(nombreHumain('')).toBeNull();
    expect(nombreHumain('   ')).toBeNull();
    expect(nombreHumain('gratuit')).toBeNull();
    expect(nombreHumain(null)).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE RAPPORT
// ════════════════════════════════════════════════════════════════════

describe('Ce que le rapport dit au vendeur', () => {
  test('numérote les lignes comme le tableur, en-tête compris', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe;15000\n;8000\n',
    );

    // La ligne fautive est la TROISIÈME du fichier : l'en-tête est la 1,
    // et les humains comptent à partir de 1. Sans ce décalage, le vendeur
    // cherche l'erreur deux lignes plus haut.
    expect(rapport.erreurs[0].ligne).toBe(3);
  });

  test('nomme l’article dans le message d’erreur', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe wax;cadeau\n',
    );

    // « ligne 2 : prix illisible » oblige à rouvrir le fichier ; le nom
    // permet de corriger directement.
    expect(rapport.erreurs[0].message).toContain('Robe wax');
    expect(rapport.erreurs[0].message).toContain('cadeau');
  });

  test('une catégorie inconnue est refusée, pas devinée', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix;categorie\nRobe;15000;Vêtements\n',
    );

    expect(rapport.aCreer).toHaveLength(0);
    expect(rapport.erreurs[0].message).toContain('Vêtements');
  });

  test('une ligne sans catégorie passe, sans catégorie', async () => {
    // La catégorie n'est pas obligatoire : exiger qu'elle le soit ferait
    // échouer la moitié des imports pour rien.
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe;15000\n',
    );

    expect(rapport.aCreer[0].categorieId).toBeNull();
  });

  test('prévient que les articles arriveront sans photo', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe;15000\n',
    );

    // Un CSV ne transporte pas d'image, et le vendeur ne doit pas le
    // découvrir après coup en voyant des cartes vides dans sa boutique.
    expect(rapport.avertissement).toMatch(/photo/i);
  });

  test('un fichier trop long est refusé en disant quoi faire', async () => {
    const lignes = ['nom;prix'];
    for (let i = 0; i < 201; i += 1) lignes.push(`Article ${i};1000`);

    await expect(
      ImportCatalogueService.analyserFichier(VENDEUR, lignes.join('\n')),
    ).rejects.toThrow(/Découpez-le/);
  });

  test('un fichier sans colonne prix nomme la colonne manquante', async () => {
    await expect(
      ImportCatalogueService.analyserFichier(VENDEUR, 'nom;stock\nRobe;12\n'),
    ).rejects.toThrow(/prix/);
  });
});

// ════════════════════════════════════════════════════════════════════
//  RENVOYER LE MÊME FICHIER
// ════════════════════════════════════════════════════════════════════

describe('L’anti-doublon', () => {
  test('un article déjà au catalogue n’est pas recréé', async () => {
    mockProduit.findAll.mockResolvedValue([{ nom: 'Robe wax' }]);

    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe wax;15000\nHuile;2500\n',
    );

    expect(rapport.aCreer.map((p) => p.nom)).toEqual(['Huile']);
    // Compté « déjà présent », pas « en erreur » : le vendeur n'a rien à
    // corriger.
    expect(rapport.doublons).toHaveLength(1);
    expect(rapport.erreurs).toHaveLength(0);
  });

  test('la comparaison ignore la casse et les accents', async () => {
    mockProduit.findAll.mockResolvedValue([{ nom: 'Robe Wax' }]);

    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nROBE WAX;15000\n',
    );

    expect(rapport.doublons).toHaveLength(1);
  });

  test('un article répété DANS le fichier n’est créé qu’une fois', async () => {
    // `dejaLa` est lu au départ : sans mémoire de la passe en cours, un
    // export mal filtré créerait le doublon qu'il contient.
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix\nRobe;15000\nRobe;15000\n',
    );

    expect(rapport.aCreer).toHaveLength(1);
    expect(rapport.doublons).toHaveLength(1);
  });

  test('un article en corbeille garde son nom pris', async () => {
    // `paranoid: false` à la lecture : sinon l'import recrée un article que
    // le vendeur a supprimé, et il réapparaît sans qu'il comprenne pourquoi.
    await ImportCatalogueService.analyserFichier(VENDEUR, 'nom;prix\nRobe;15000\n');

    expect(mockProduit.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ paranoid: false }),
    );
  });
});

// ════════════════════════════════════════════════════════════════════
//  L'ÉCRITURE
// ════════════════════════════════════════════════════════════════════

describe('L’import proprement dit', () => {
  test('crée les lignes valides et rapporte les autres', async () => {
    const rapport = await ImportCatalogueService.importer(
      VENDEUR, 'nom;prix\nRobe;15000\n;8000\nHuile;2500\n',
    );

    expect(rapport.crees).toBe(2);
    expect(rapport.erreurs).toHaveLength(1);
    expect(creees().map((p) => p.nom)).toEqual(['Robe', 'Huile']);
  });

  test('les hooks du modèle sont appliqués', async () => {
    await ImportCatalogueService.importer(VENDEUR, 'nom;prix\nrobe wax;15000\n');

    // `individualHooks` : la majuscule initiale du nom vient d'un hook du
    // modèle. Sans ce drapeau, l'import écrirait « robe wax » à côté des
    // « Robe wax » saisies à la main.
    const [, options] = mockProduit.bulkCreate.mock.calls[0];
    expect(options.individualHooks).toBe(true);
    expect(options.validate).toBe(true);
  });

  test('tout part dans une seule transaction', async () => {
    const sequelize = require('../../src/config/db');
    await ImportCatalogueService.importer(VENDEUR, 'nom;prix\nRobe;15000\n');

    expect(sequelize.transaction).toHaveBeenCalledTimes(1);
  });

  test('un article sans stock arrive indisponible', async () => {
    await ImportCatalogueService.importer(
      VENDEUR, 'nom;prix;stock\nRobe;15000;0\nHuile;2500;40\n',
    );

    // Le publier avec zéro en stock le montrerait en boutique comme une
    // carte sur laquelle il n'y a rien à acheter.
    expect(creees()[0]).toMatchObject({ nom: 'Robe', disponible: false });
    expect(creees()[1]).toMatchObject({ nom: 'Huile', disponible: true });
  });

  test('n’écrit rien quand aucune ligne n’est valide', async () => {
    const rapport = await ImportCatalogueService.importer(
      VENDEUR, 'nom;prix\n;8000\nRobe;gratuit\n',
    );

    expect(rapport.crees).toBe(0);
    expect(mockProduit.bulkCreate).not.toHaveBeenCalled();
  });

  test('laisse une trace dans le journal', async () => {
    const logger = require('../../src/utils/logger');
    await ImportCatalogueService.importer(VENDEUR, 'nom;prix\nRobe;15000\n');

    const trace = logger.info.mock.calls.find(
      ([, d]) => d?.action === 'catalogue.importe',
    );
    expect(trace).toBeDefined();
    expect(trace[1]).toMatchObject({ crees: 1, lignes: 1 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE CODE-BARRES ET LE PRIX BARRÉ
// ════════════════════════════════════════════════════════════════════

describe('Les colonnes facultatives', () => {
  test('le code-barres est réduit à ses chiffres', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix;ean\nHuile;2500;618-110 0100231\n',
    );

    // Un scan rend parfois des espaces ou des tirets ; sans ce nettoyage,
    // « 618-110 0100231 » ne retrouverait jamais « 6181100100231 ».
    expect(rapport.aCreer[0].code_barres).toBe('6181100100231');
  });

  test('une cellule de code-barres vide reste nulle', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix;ean\nRobe;15000;\n',
    );

    expect(rapport.aCreer[0].code_barres).toBeNull();
  });

  test('un prix barré plus haut que le prix est lu comme tel', async () => {
    // Le vendeur écrit le prix BARRÉ dans « prix_promo » ; en base,
    // `prix_promo` porte le prix À PAYER. Sans cette lecture, l'article
    // s'afficherait plus cher que son prix normal.
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix;prix_promo\nRobe;12000;15000\n',
    );

    expect(rapport.aCreer[0]).toMatchObject({ prix: 12000, prix_promo: null });
  });

  test('un vrai prix promotionnel est conservé', async () => {
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, 'nom;prix;prix_promo\nRobe;15000;12000\n',
    );

    expect(rapport.aCreer[0]).toMatchObject({ prix: 15000, prix_promo: 12000 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE MODÈLE
// ════════════════════════════════════════════════════════════════════

describe('Le fichier modèle', () => {
  test('porte le BOM et le point-virgule attendus par Excel', () => {
    const csv = ImportCatalogueService.modeleCsv();

    // Sans le BOM, Excel affiche « CatÃ©gorie » ; avec des virgules, il met
    // tout dans une seule colonne.
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.split('\r\n')[0]).toContain(';');
  });

  test('se relit par l’import qui l’a produit', async () => {
    // Le piège serait un modèle dont les intitulés ne correspondent pas à ce
    // que l'analyseur attend : le premier essai du vendeur échouerait sur le
    // fichier que nous lui avons donné.
    const rapport = await ImportCatalogueService.analyserFichier(
      VENDEUR, ImportCatalogueService.modeleCsv(),
    );

    expect(rapport.erreurs).toHaveLength(0);
    expect(rapport.aCreer).toHaveLength(2);
    expect(rapport.aCreer[0]).toMatchObject({
      nom: 'Robe wax', prix: 15000, quantite: 12, categorieId: 'cat-mode',
    });
    expect(rapport.aCreer[1].code_barres).toBe('6181100100231');
  });
});
