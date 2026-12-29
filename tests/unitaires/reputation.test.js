/**
 * Le score de fiabilité et le badge « Top Vendeur ».
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Un score affiché sur une fiche boutique est lu comme un jugement. Trois
 * façons de se tromper, et chacune abîme un commerçant réel :
 *
 *  1. COMPTER UN INCONNU COMME UN ZÉRO. Une boutique à qui personne n'a écrit
 *     n'a pas de délai de réponse. Lui donner zéro sur ce critère la
 *     punirait de n'avoir pas encore eu de clients ;
 *  2. PUBLIER UN TAUX SUR TROIS COMMANDES. Une annulation sur trois fait
 *     33 % : le chiffre est exact et le jugement faux ;
 *  3. COMPTER LES ANNULATIONS DES ACHETEURS. Un client qui change d'avis ne
 *     dit rien du vendeur ; les confondre reviendrait à noter les
 *     commerçants sur l'humeur de leur clientèle.
 *
 * S'y ajoute un piège propre à ce projet : `message` n'est PAS `underscored`.
 * Interroger ses colonnes en snake_case ne lève aucune erreur visible — la
 * mesure disparaît en silence pour toute la place. Un test lit donc le SQL.
 */

const mockQuery = jest.fn(async () => []);

const mockBoutique = { findAll: jest.fn(async () => []), findOne: jest.fn(async () => null) };
const mockReputation = {
  findAll: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
  bulkCreate: jest.fn(async () => []),
};
const mockAvis = { findAll: jest.fn(async () => []) };

jest.mock('../../src/models', () => ({
  Boutique: mockBoutique,
  ReputationBoutique: mockReputation,
  Utilisateur: {},
  Avis: mockAvis,
}));
jest.mock('../../src/config/db', () => ({
  query: (...args) => mockQuery(...args),
  fn: jest.fn((f, c) => ({ fn: f, col: c })),
  col: jest.fn((c) => ({ col: c })),
  define: jest.fn(() => ({})),
}));

const ReputationService = require('../../src/services/reputation/reputation.service');

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue([]);
  mockBoutique.findAll.mockResolvedValue([]);
  mockBoutique.findOne.mockResolvedValue(null);
  mockReputation.findOne.mockResolvedValue(null);
  mockReputation.findAll.mockResolvedValue([]);
  mockAvis.findAll.mockResolvedValue([]);
});

/** Une boutique telle que `recalculerTout` la lit. */
function boutique(extra = {}) {
  return {
    id: 'b-1',
    vendeurId: 'v-1',
    statut: 'actif',
    enPause: false,
    vendeur: { id: 'v-1', statutValidation: 'approuve' },
    ...extra,
  };
}

/** Branche les cinq mesures sur des valeurs choisies. */
function mesures({
  total = 20, livrees = 20, annulations = 0,
  preparation = 4, reponse = 1, note = 4.8, avis = 10,
} = {}) {
  mockBoutique.findAll.mockResolvedValue([boutique()]);
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes("statut IN ('livree'")) {
      return [{ vendeurId: 'v-1', total, livrees }];
    }
    if (sql.includes("h.operation IN ('annulation'")) {
      return annulations ? [{ vendeurId: 'v-1', annulations }] : [];
    }
    if (sql.includes('etapes')) {
      return preparation === null ? [] : [{ vendeurId: 'v-1', heures: preparation }];
    }
    if (sql.includes('salves')) {
      return reponse === null ? [] : [{ vendeurId: 'v-1', heures: reponse }];
    }
    return [];
  });
  mockAvis.findAll.mockResolvedValue(
    avis ? [{ boutiqueId: 'b-1', moyenne: String(note), total: String(avis) }] : [],
  );
}

/** La ligne que la passe a voulu écrire. */
function ligneEcrite() {
  return mockReputation.bulkCreate.mock.calls[0][0][0];
}

// ════════════════════════════════════════════════════════════════════
//  UN INCONNU N'EST PAS UN ZÉRO
// ════════════════════════════════════════════════════════════════════

describe('Les critères sans mesure', () => {
  test('un critère absent vaut null, et non zéro', () => {
    expect(ReputationService._noter(null, { parfait: 2, nul: 48 })).toBeNull();
    expect(ReputationService._noter(undefined, { parfait: 2, nul: 48 })).toBeNull();
    // Zéro heure de délai, lui, est bien la perfection — et non une absence.
    expect(ReputationService._noter(0, { parfait: 2, nul: 48 })).toBe(1);
  });

  test('le poids d’un critère absent est redistribué, pas perdu', () => {
    // Sans message ni commande préparée, seul le taux d'annulation est connu.
    // Avec une division fixe par 100, cette boutique plafonnerait à 40 — elle
    // serait affichée « peu fiable » pour n'avoir rien fait de mal.
    const score = ReputationService._composer({
      annulation: 0, preparation: null, reponse: null,
    });
    expect(score).toBe(100);
  });

  test('tout inconnu donne null, et rien ne s’affiche', () => {
    expect(ReputationService._composer({
      annulation: null, preparation: null, reponse: null,
    })).toBeNull();
  });

  test('une boutique sans message n’est pas pénalisée face à une boutique rapide', () => {
    const sansMessage = ReputationService._composer({
      annulation: 0, preparation: 4, reponse: null,
    });
    const rapide = ReputationService._composer({
      annulation: 0, preparation: 4, reponse: 1,
    });
    expect(sansMessage).toBe(rapide);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE SEUIL DE VOLUME
// ════════════════════════════════════════════════════════════════════

describe('Le seuil de volume', () => {
  test('sous cinq commandes, aucun score n’est publié', async () => {
    mesures({ total: 3, livrees: 2, annulations: 1 });

    await ReputationService.recalculerTout();
    const ligne = ligneEcrite();

    // 1 sur 3 ferait 33 % : exact, et faux comme jugement.
    expect(ligne.tauxAnnulation).toBeNull();
    expect(ligne.scoreFiabilite).toBeNull();
    // Les comptes bruts, eux, sont conservés : ils serviront dès le seuil
    // atteint, et un administrateur peut les lire.
    expect(ligne.commandesTotal).toBe(3);
    expect(ligne.annulationsVendeur).toBe(1);
  });

  test('à cinq commandes, le score apparaît', async () => {
    mesures({ total: 5, livrees: 5, annulations: 0 });

    await ReputationService.recalculerTout();

    expect(ligneEcrite().scoreFiabilite).toBe(100);
  });

  test('une boutique sans aucune commande n’est pas notée', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const ligne = ligneEcrite();

    expect(ligne.commandesTotal).toBe(0);
    expect(ligne.scoreFiabilite).toBeNull();
    expect(ligne.topVendeur).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE BADGE : UN PLANCHER, PUIS DES TAUX
// ════════════════════════════════════════════════════════════════════

describe('Le badge Top Vendeur', () => {
  const merite = {
    commandesLivrees: 12,
    scoreFiabilite: 90,
    noteMoyenne: 4.6,
    nombreAvis: 7,
    tauxAnnulation: 2,
    statutValidation: 'approuve',
    boutiqueActive: true,
  };

  test('s’obtient avec dix commandes bien faites', () => {
    expect(ReputationService._meriteBadge(merite)).toBe(true);
  });

  test('n’est pas un palmarès : une petite boutique irréprochable l’obtient', () => {
    // Exactement le plancher, et rien de plus. Un classement au volume
    // l'aurait écartée au profit des plus gros ; ici elle passe.
    expect(ReputationService._meriteBadge({
      ...merite, commandesLivrees: 10,
    })).toBe(true);
  });

  test('se perd quand le taux d’annulation dépasse le plafond', () => {
    // Une grosse boutique qui se relâche le perd : c'est l'inverse d'un
    // privilège d'ancienneté.
    expect(ReputationService._meriteBadge({
      ...merite, commandesLivrees: 500, tauxAnnulation: 11,
    })).toBe(false);
  });

  test('exige un compte validé par la plateforme', () => {
    // Le badge engage la plateforme devant l'acheteur : elle ne peut
    // l'accorder qu'à un commerçant dont elle a vu les papiers.
    expect(ReputationService._meriteBadge({
      ...merite, statutValidation: 'en_attente',
    })).toBe(false);
  });

  test('exige assez d’avis pour que la note veuille dire quelque chose', () => {
    expect(ReputationService._meriteBadge({
      ...merite, nombreAvis: 2, noteMoyenne: 5,
    })).toBe(false);
  });

  test('un score inconnu ne vaut pas un bon score', () => {
    expect(ReputationService._meriteBadge({
      ...merite, scoreFiabilite: null,
    })).toBe(false);
  });

  test('une boutique en pause ne porte pas de badge', () => {
    expect(ReputationService._meriteBadge({
      ...merite, boutiqueActive: false,
    })).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════
//  CE QUE LES REQUÊTES DOIVENT DIRE
// ════════════════════════════════════════════════════════════════════

describe('Les requêtes de mesure', () => {
  /** Le SQL de la n-ième requête lancée. */
  function sqlContenant(fragment) {
    const appel = mockQuery.mock.calls.find(([sql]) => sql.includes(fragment));
    return appel ? appel[0] : null;
  }

  test('les annulations ne comptent que celles du vendeur', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const sql = sqlContenant("h.operation IN ('annulation'");

    // Sans ce filtre, un vendeur serait noté sur les hésitations de ses
    // clients.
    expect(sql).toContain("h.auteur_role = 'vendeur'");
    // Une commande re-journalisée ne doit compter qu'une fois.
    expect(sql).toContain('COUNT(DISTINCT c.id)');
  });

  test('les commandes en cours sont exclues du total', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const sql = sqlContenant("statut IN ('livree'");

    // Une boutique qui a du travail en cours ne doit pas voir son score
    // baisser pour autant.
    expect(sql).toContain("statut IN ('livree', 'annulee', 'rejetee')");
  });

  test('le délai de réponse lit `message` en camelCase, entre guillemets', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const sql = sqlContenant('salves');

    // `message` n'est pas `underscored`. En snake_case, la requête échouerait
    // et le délai de réponse manquerait pour toute la place, sans erreur
    // visible nulle part.
    expect(sql).toContain('m."expediteurId"');
    expect(sql).toContain('m."destinataireId"');
    expect(sql).toContain('m."createdAt"');
    expect(sql).not.toMatch(/m\.expediteur_id/);
  });

  test('seul le premier message d’une salve compte comme une attente', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const sql = sqlContenant('salves');

    // Trois messages d'affilée du même acheteur sont UNE attente. Les
    // compter trois fois triplerait le délai affiché.
    expect(sql).toContain("role_precedent IS NULL OR role_precedent <> 'Acheteur'");
  });

  test('un délai de préparation négatif est écarté', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const sql = sqlContenant('etapes');

    expect(sql).toContain('fin > debut');
    // `livree` dans la borne d'arrivée : beaucoup de vendeurs sautent
    // `prete` et remettent la commande en main propre.
    expect(sql).toContain("'prete', 'en_livraison', 'livree'");
  });

  test('la fenêtre de 90 jours est passée en paramètre, pas interpolée', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();
    const [, options] = mockQuery.mock.calls[0];

    expect(options.replacements.depuis).toBeInstanceOf(Date);
    const jours = (Date.now() - options.replacements.depuis.getTime())
      / (24 * 60 * 60 * 1000);
    expect(Math.round(jours)).toBe(90);
  });

  test('les avis de produit ne comptent pas dans la note de la boutique', async () => {
    mockBoutique.findAll.mockResolvedValue([boutique()]);

    await ReputationService.recalculerTout();

    // Un article raté ne doit pas faire tomber le badge d'un commerçant qui
    // livre bien : ce sont deux jugements différents.
    expect(mockAvis.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { produitId: null } }),
    );
  });
});

// ════════════════════════════════════════════════════════════════════
//  LA PASSE
// ════════════════════════════════════════════════════════════════════

describe('La passe nocturne', () => {
  test('met à jour au lieu de vider la table', async () => {
    mesures();

    await ReputationService.recalculerTout();
    const [, options] = mockReputation.bulkCreate.mock.calls[0];

    // La table est lue par les fiches boutique pendant le recalcul : un
    // TRUNCATE ferait disparaître tous les badges de la place.
    expect(options.updateOnDuplicate).toContain('topVendeur');
    expect(options.updateOnDuplicate).toContain('scoreFiabilite');
  });

  test('ne lance rien quand il n’y a aucune boutique', async () => {
    const resultat = await ReputationService.recalculerTout();

    expect(resultat).toEqual({ boutiques: 0, badges: 0 });
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockReputation.bulkCreate).not.toHaveBeenCalled();
  });

  test('compte les badges accordés', async () => {
    mesures({ total: 20, livrees: 20, annulations: 0, note: 4.9, avis: 12 });

    const resultat = await ReputationService.recalculerTout();

    expect(resultat).toEqual({ boutiques: 1, badges: 1 });
    expect(ligneEcrite().topVendeur).toBe(true);
  });

  test('prend les mesures en une fois pour toute la place', async () => {
    mockBoutique.findAll.mockResolvedValue([
      boutique(), boutique({ id: 'b-2', vendeurId: 'v-2' }),
    ]);

    await ReputationService.recalculerTout();

    // Quatre requêtes groupées, quel que soit le nombre de boutiques : une
    // requête par boutique ferait des milliers d'allers-retours chaque nuit.
    expect(mockQuery).toHaveBeenCalledTimes(4);
    expect(mockAvis.findAll).toHaveBeenCalledTimes(1);
    expect(mockReputation.bulkCreate.mock.calls[0][0]).toHaveLength(2);
  });
});

// ════════════════════════════════════════════════════════════════════
//  CE QUE LE VENDEUR LIT
// ════════════════════════════════════════════════════════════════════

describe('La réputation vue du vendeur', () => {
  test('dit ce qui manque pour le badge, et non seulement « refusé »', async () => {
    mockBoutique.findOne.mockResolvedValue({ id: 'b-1' });
    mockReputation.findOne.mockResolvedValue({
      commandesLivrees: 6, nombreAvis: 1, noteMoyenne: '3.2',
      scoreFiabilite: 60, tauxAnnulation: '15.00', topVendeur: false,
      commandesTotal: 8, annulationsVendeur: 1,
      delaiPreparationHeures: '5.00', delaiReponseHeures: '30.00',
      calculeLe: new Date(),
    });

    const r = await ReputationService.pourVendeur('v-1');

    // Un refus sans explication se vit comme une sanction arbitraire.
    expect(r.pourObtenirLeBadge).toEqual(expect.arrayContaining([
      '4 commande(s) livrée(s) de plus',
      '2 avis de plus',
      expect.stringContaining('note'),
      expect.stringContaining('fiabilité'),
      expect.stringContaining('annulation'),
    ]));
  });

  test('ne liste rien quand le badge est acquis', async () => {
    mockBoutique.findOne.mockResolvedValue({ id: 'b-1' });
    mockReputation.findOne.mockResolvedValue({
      commandesLivrees: 40, nombreAvis: 20, noteMoyenne: '4.9',
      scoreFiabilite: 95, tauxAnnulation: '1.00', topVendeur: true,
      commandesTotal: 42, annulationsVendeur: 1,
      delaiPreparationHeures: '2.00', delaiReponseHeures: '0.50',
      calculeLe: new Date(),
    });

    const r = await ReputationService.pourVendeur('v-1');

    expect(r.pourObtenirLeBadge).toEqual([]);
    expect(r.topVendeur).toBe(true);
  });

  test('une boutique jamais évaluée reçoit une phrase, pas des zéros', async () => {
    mockBoutique.findOne.mockResolvedValue({ id: 'b-1' });

    const r = await ReputationService.pourVendeur('v-1');

    expect(r.evalue).toBe(false);
    expect(r.scoreFiabilite).toBeUndefined();
    // Les seuils sont donnés : le vendeur sait vers quoi travailler avant
    // même d'avoir une mesure.
    expect(r.seuils.commandesLivrees).toBe(10);
  });

  test('un vendeur sans boutique ne casse rien', async () => {
    expect(await ReputationService.pourVendeur('v-inconnu')).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════
//  LA MISE EN FORME
// ════════════════════════════════════════════════════════════════════

describe('Les durées affichées', () => {
  test.each([
    [0.4, "moins d'une heure"],
    [1, '1 h'],
    [3.4, '3 h'],
    [23.9, '24 h'],
    [30, '1 jour'],
    [50, '2 jours'],
  ])('%s heures → « %s »', (heures, attendu) => {
    expect(ReputationService.formaterDuree(heures)).toBe(attendu);
  });

  test('une durée inconnue reste nulle', () => {
    expect(ReputationService.formaterDuree(null)).toBeNull();
    expect(ReputationService.formaterDuree(undefined)).toBeNull();
  });

  test('une boutique non évaluée se présente comme null', () => {
    // L'application teste cette valeur pour n'afficher aucune section.
    expect(ReputationService.presenter(null)).toBeNull();
  });

  test('les décimales de la base deviennent des nombres', () => {
    // Sequelize rend les DECIMAL en chaînes : laissées telles quelles,
    // l'application comparerait « 85 » à 75 comme du texte.
    const vu = ReputationService.presenter({
      scoreFiabilite: 85, topVendeur: true, tauxAnnulation: '3.50',
      delaiPreparationHeures: '4.00', delaiReponseHeures: '0.75',
      commandesLivrees: 20, calculeLe: new Date(),
    });

    expect(vu.tauxAnnulation).toBe(3.5);
    expect(vu.delaiPreparationHeures).toBe(4);
    expect(vu.delaiPreparationTexte).toBe('4 h');
    expect(vu.delaiReponseTexte).toBe("moins d'une heure");
  });
});
