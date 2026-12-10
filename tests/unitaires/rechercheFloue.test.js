/**
 * La recherche tolérante aux fautes.
 *
 * Trois choses sont vérifiées ici, et ce sont les trois qui peuvent rendre la
 * fonctionnalité silencieusement fausse plutôt que simplement cassée :
 *
 *  1. **Le bon opérateur.** `%` (similarity) s'effondre sur les noms longs ;
 *     `<%` (word_similarity) cherche le meilleur passage. Avec le premier, la
 *     recherche ne trouve rien et personne ne sait pourquoi.
 *  2. **Le bon paramètre de seuil.** `set_limit()` règle celui de `%`. Posé là,
 *     le seuil a l'air réglé et ne l'est pas : PostgreSQL continue d'appliquer
 *     son défaut de 0,6 à `<%`, et les fautes de frappe ne passent plus.
 *  3. **L'échappement.** Le SQL est écrit à la main. Une apostrophe dans la
 *     saisie fermerait la chaîne.
 */

const { Op } = require('sequelize');

const mockQuery = jest.fn(async () => [[], {}]);
const mockEscape = jest.fn((v) => `'${String(v).replace(/'/g, "''")}'`);
jest.mock('../../src/config/db', () => ({
  query: (...a) => mockQuery(...a),
  escape: (...a) => mockEscape(...a),
  define: jest.fn(() => ({})),
}));

const floue = require('../../src/services/catalogue/rechercheFloue');

/** Le SQL rendu par un `literal()`. */
const sql = (lit) => (lit ? lit.val : null);

beforeEach(() => {
  jest.clearAllMocks();
  floue.oublier();
});

// ─────────────────────────────────────────────────────────────────────────────

describe('La détection de pg_trgm', () => {
  test('dit oui quand l\'extension est là', async () => {
    mockQuery.mockResolvedValueOnce([[{ '?column?': 1 }], {}]);
    await expect(floue.disponible()).resolves.toBe(true);
  });

  test('dit non quand elle n\'y est pas', async () => {
    mockQuery.mockResolvedValueOnce([[], {}]);
    await expect(floue.disponible()).resolves.toBe(false);
  });

  test('ne pose la question qu\'une fois', async () => {
    // Une extension ne s'installe pas en cours de route. Redemander à chaque
    // recherche coûterait un aller-retour par requête du catalogue.
    mockQuery.mockResolvedValue([[{ x: 1 }], {}]);
    await floue.disponible();
    await floue.disponible();
    await floue.disponible();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('répond non si la base est injoignable, et retentera', async () => {
    // Une recherche stricte vaut mieux qu'une recherche en panne : la
    // réponse n'est PAS retenue, pour que la tolérance revienne d'elle-même
    // quand la base répond à nouveau.
    mockQuery.mockRejectedValueOnce(new Error('connexion refusée'));
    await expect(floue.disponible()).resolves.toBe(false);
    mockQuery.mockResolvedValueOnce([[{ x: 1 }], {}]);
    await expect(floue.disponible()).resolves.toBe(true);
  });
});

describe('Le motif ILIKE', () => {
  test('encadre la saisie de jokers', () => {
    expect(floue.motifLike('sandale')).toBe('%sandale%');
  });

  test('traite les jokers du client comme du texte', () => {
    // Sans échappement, une saisie « 100% » retournerait tout le catalogue, et
    // « _ » n'importe quel caractère.
    expect(floue.motifLike('100%')).toBe('%100\\%%');
    expect(floue.motifLike('a_b')).toBe('%a\\_b%');
    expect(floue.motifLike('a\\b')).toBe('%a\\\\b%');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Les conditions de recherche', () => {
  test('restent littérales quand pg_trgm est absent', () => {
    const c = floue.conditions('chaussre', false);
    expect(c.motif).toBe('%chaussre%');
    expect(c.ressemblance).toBeNull();
    expect(c.pertinence).toBeNull();
  });

  test('restent littérales sur une saisie trop courte', () => {
    // Sur trois lettres, tout ressemble à tout : « riz » attraperait
    // « Chemise », « Épices », « Prix cassé »… Mieux vaut l'exact.
    expect(floue.conditions('riz', true).ressemblance).toBeNull();
    expect(floue.conditions('abc', true).ressemblance).toBeNull();
    expect(floue.conditions('abcd', true).ressemblance).not.toBeNull();
    expect(floue.LONGUEUR_MINIMALE).toBe(4);
  });

  test('utilisent `<%`, et jamais `%` seul', () => {
    // Le cœur de la fonctionnalité. Mesuré sur la base :
    //   similarity('chaussre', 'Chaussure de sport homme')      = 0,259
    //   word_similarity('chaussre', 'Chaussure de sport homme') = 0,667
    // Avec `%`, aucun seuil raisonnable n'attrape la faute.
    const { ressemblance } = floue.conditions('chaussre', true);
    expect(sql(ressemblance)).toContain('<%');
    expect(sql(ressemblance)).not.toMatch(/[^<]% "Produit"/);
  });

  test('cherchent dans le nom et dans la marque', () => {
    const { ressemblance } = floue.conditions('samsng', true);
    expect(sql(ressemblance)).toBe(
      '(\'samsng\' <% "Produit"."nom" OR \'samsng\' <% "Produit"."marque")',
    );
  });

  test('mettent la saisie à GAUCHE de l\'opérateur', () => {
    // `<%` n'est pas symétrique : à gauche l'aiguille, à droite la botte de
    // foin. Inversé, il cherche le nom du produit dans la saisie du client,
    // ce qui ne trouve jamais rien.
    const { ressemblance } = floue.conditions('chaussre', true);
    expect(sql(ressemblance).indexOf("'chaussre'")).toBeLessThan(
      sql(ressemblance).indexOf('<%'),
    );
  });

  test('classent par le meilleur des deux scores', () => {
    // Un produit dont la MARQUE colle doit remonter autant qu'un produit dont
    // le nom colle. Et `word_similarity` sur une marque nulle rend NULL, qui
    // trierait avant tout le reste : d'où le COALESCE.
    const { pertinence } = floue.conditions('nike', true);
    expect(sql(pertinence)).toContain('GREATEST(');
    expect(sql(pertinence)).toContain('word_similarity(');
    expect(sql(pertinence)).toContain('COALESCE(');
  });

  test('échappent une apostrophe dans la saisie', () => {
    // « l'été » ou « d'or » : sans cela la chaîne SQL se referme au milieu.
    const { ressemblance, pertinence } = floue.conditions("robe d'été", true);
    expect(sql(ressemblance)).toContain("'robe d''été'");
    expect(sql(pertinence)).toContain("'robe d''été'");
    expect(mockEscape).toHaveBeenCalledWith("robe d'été");
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Le seuil de ressemblance', () => {
  test('pose `pg_trgm.word_similarity_threshold`, et non `set_limit`', async () => {
    // Le piège : `set_limit()` règle le seuil de `%`. Appelé ici, le seuil
    // aurait l'air posé, PostgreSQL appliquerait son défaut de 0,6 à `<%`, et
    // « chaussre » (0,667) passerait de justesse là où « telefone » (0,571)
    // ne passerait plus.
    await expect(floue.appliquerSeuil()).resolves.toBe(true);
    const [texte, options] = mockQuery.mock.calls[0];
    expect(texte).toContain('pg_trgm.word_similarity_threshold');
    expect(texte).not.toContain('set_limit');
    expect(options.replacements.seuil).toBe(String(floue.SEUIL));
  });

  test('passe la saisie par un paramètre, pas par concaténation', async () => {
    await floue.appliquerSeuil();
    const [texte, options] = mockQuery.mock.calls[0];
    expect(texte).toContain(':seuil');
    expect(options.replacements).toBeDefined();
  });

  test('vise un seuil au milieu du vide entre vrais et faux positifs', () => {
    // Relevé sur la base : bonnes correspondances 0,571–1,000 ; fausses 0,286.
    expect(floue.SEUIL).toBeGreaterThan(0.286);
    expect(floue.SEUIL).toBeLessThan(0.571);
  });

  test('ne fait pas échouer la recherche si le réglage est refusé', async () => {
    // Un hébergeur peut interdire `set_config`. La recherche doit alors
    // rendre des résultats stricts, pas une erreur 500.
    mockQuery.mockRejectedValueOnce(new Error('permission denied'));
    await expect(floue.appliquerSeuil()).resolves.toBe(false);
  });

  test('se pose dans la transaction quand on lui en donne une', async () => {
    // Le réglage vaut pour la CONNEXION : posé hors transaction, il
    // s'appliquerait à une autre connexion du pool que celle qui fait la
    // requête.
    const t = { id: 'tx' };
    await floue.appliquerSeuil(t);
    expect(mockQuery.mock.calls[0][1].transaction).toBe(t);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Le branchement dans le catalogue', () => {
  // Ce que le catalogue construit vraiment, reproduit ici : la recherche floue
  // s'AJOUTE aux conditions littérales, elle ne les remplace pas. Un nom exact
  // doit rester trouvable même si sa ressemblance est sous le seuil.
  test('la ressemblance s\'ajoute au Op.or, sans remplacer le ILIKE', () => {
    const { motif, ressemblance } = floue.conditions('chaussre', true);
    const ou = [
      { nom: { [Op.iLike]: motif } },
      { description: { [Op.iLike]: motif } },
      { marque: { [Op.iLike]: motif } },
      { '$categorie.nom$': { [Op.iLike]: motif } },
    ];
    if (ressemblance) ou.push(ressemblance);
    expect(ou).toHaveLength(5);
    expect(ou[0].nom[Op.iLike]).toBe('%chaussre%');
    expect(sql(ou[4])).toContain('<%');
  });
});
