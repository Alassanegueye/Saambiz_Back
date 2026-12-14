/**
 * LES FRAIS DE LIVRAISON APPARTIENNENT AU VENDEUR — un tarif, un seul.
 *
 * Avant, toute commande livrée était facturée 1 000 FCFA, écrits en dur dans
 * `commande.service.js` (avec une clé de configuration globale par-dessus).
 * Le même montant pour la boutique qui livre dans sa rue et pour celle qui
 * expédie à l'autre bout du pays ; le vendeur, qui paie pourtant le livreur,
 * n'avait aucun moyen de le corriger.
 *
 * Ce que ces tests retiennent :
 *
 *  - UN SEUL TARIF PAR VENDEUR. Le contrôle du service ne suffit pas : deux
 *    appels simultanés (double tape sur « Ajouter », requête rejouée) le
 *    franchissent tous les deux. La contrainte UNIQUE de la base tranche, et
 *    le service doit traduire son refus en phrase lisible — pas en
 *    « SequelizeUniqueConstraintError ».
 *  - LE CLOISONNEMENT. Lecture et modification partent de `req.user.id` et
 *    passent toujours par une clause `where` contrainte par `vendeurId` :
 *    aucun vendeur ne lit ni ne refait le tarif d'un concurrent.
 *  - AUCUN MONTANT DEVINÉ. Un vendeur sans tarif ne facture rien. Si ce test
 *    tombe parce que quelqu'un a remis un repli à 1 000, c'est le défaut
 *    d'origine qui revient.
 */

const mockFindOne = jest.fn();
const mockFindAll = jest.fn();
const mockCreate = jest.fn();

jest.mock('../../src/models', () => ({
  FraisLivraison: {
    findOne: (...a) => mockFindOne(...a),
    findAll: (...a) => mockFindAll(...a),
    create: (...a) => mockCreate(...a),
  },
}));

const FraisLivraisonService = require('../../src/services/livraison/fraisLivraison.service');
const {
  creerFraisLivraisonSchema,
  MONTANT_MAX,
} = require('../../src/validations/fraisLivraison.validation');

const VENDEUR_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const VENDEUR_B = 'bbbbbbbb-0000-4000-8000-00000000000b';

/** La ligne telle que Sequelize la rend : le DECIMAL arrive en chaîne. */
function ligne(vendeurId, montant, extra = {}) {
  return {
    id: 'frais-1',
    vendeurId,
    montant: String(montant),
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    update: jest.fn(async function majSurPlace(data) { Object.assign(this, data); return this; }),
    ...extra,
  };
}

beforeEach(() => {
  for (const m of [mockFindOne, mockFindAll, mockCreate]) m.mockReset();
  mockFindAll.mockResolvedValue([]);
});

// ═══════════════════════════════════════════════════════════════════════════
//  Un tarif, un seul
// ═══════════════════════════════════════════════════════════════════════════

describe('Un vendeur n\'a qu\'un tarif', () => {
  it('le premier tarif s\'enregistre', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockResolvedValue(ligne(VENDEUR_A, 1500));

    const r = await FraisLivraisonService.creer(VENDEUR_A, { montant: 1500 });

    expect(r.success).toBe(true);
    expect(r.fraisLivraison.montant).toBe(1500);
    expect(mockCreate).toHaveBeenCalledWith({ vendeurId: VENDEUR_A, montant: 1500 });
  });

  it('le second est refusé, et rien n\'est écrit', async () => {
    mockFindOne.mockResolvedValue(ligne(VENDEUR_A, 1500));

    await expect(FraisLivraisonService.creer(VENDEUR_A, { montant: 3000 }))
      .rejects.toMatchObject({ status: 409 });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('le refus dit quoi faire, en français — pas « UniqueConstraintError »', async () => {
    mockFindOne.mockResolvedValue(ligne(VENDEUR_A, 1500));

    const erreur = await FraisLivraisonService.creer(VENDEUR_A, { montant: 3000 })
      .catch((e) => e);

    expect(erreur.message).toMatch(/déjà/i);
    expect(erreur.message).toMatch(/modifi/i);
    expect(erreur.message).not.toMatch(/Sequelize|constraint|SQL/i);
  });

  it('deux créations simultanées : celle que la base refuse reçoit le même message', async () => {
    // Les deux requêtes ont lu « aucun tarif » avant que l'une n'écrive —
    // c'est précisément ce que le `findOne` seul ne peut pas attraper.
    mockFindOne.mockResolvedValue(null);
    const conflitBase = Object.assign(new Error('duplicate key value violates unique constraint'), {
      name: 'SequelizeUniqueConstraintError',
    });
    mockCreate.mockRejectedValue(conflitBase);

    const erreur = await FraisLivraisonService.creer(VENDEUR_A, { montant: 3000 })
      .catch((e) => e);

    expect(erreur.status).toBe(409);
    expect(erreur.message).toBe(FraisLivraisonService.MESSAGE_DEJA_DEFINI);
  });

  it('modifier ne crée jamais une deuxième ligne', async () => {
    const existante = ligne(VENDEUR_A, 1500);
    mockFindOne.mockResolvedValue(existante);

    const r = await FraisLivraisonService.modifier(VENDEUR_A, { montant: 2500 });

    expect(r.success).toBe(true);
    expect(existante.update).toHaveBeenCalledWith({ montant: 2500 });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('modifier sans tarif existant est un 404, pas une création silencieuse', async () => {
    mockFindOne.mockResolvedValue(null);

    await expect(FraisLivraisonService.modifier(VENDEUR_A, { montant: 2500 }))
      .rejects.toMatchObject({ status: 404 });
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Cloisonnement entre vendeurs
// ═══════════════════════════════════════════════════════════════════════════

describe('Le tarif d\'un vendeur reste le sien', () => {
  it('la lecture est contrainte par vendeurId', async () => {
    mockFindOne.mockResolvedValue(ligne(VENDEUR_A, 1500));

    await FraisLivraisonService.mesFrais(VENDEUR_A);

    expect(mockFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { vendeurId: VENDEUR_A } }),
    );
  });

  it('la modification aussi : le vendeur B ne peut pas atteindre la ligne de A', async () => {
    // La base ne rend rien pour B, qui n'a pas de ligne à lui — et surtout
    // pas celle de A, puisque le `where` porte son propre identifiant.
    mockFindOne.mockResolvedValue(null);

    await expect(FraisLivraisonService.modifier(VENDEUR_B, { montant: 1 }))
      .rejects.toMatchObject({ status: 404 });
    expect(mockFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { vendeurId: VENDEUR_B } }),
    );
  });

  it('la création porte le vendeur connecté, jamais celui du corps de requête', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockResolvedValue(ligne(VENDEUR_A, 1500));

    await FraisLivraisonService.creer(VENDEUR_A, { montant: 1500, vendeurId: VENDEUR_B });

    expect(mockCreate).toHaveBeenCalledWith({ vendeurId: VENDEUR_A, montant: 1500 });
  });

  it('chaque vendeur a son montant, et le panier les lit en une requête', async () => {
    mockFindAll.mockResolvedValue([
      { vendeurId: VENDEUR_A, montant: '1500' },
      { vendeurId: VENDEUR_B, montant: '3000' },
    ]);

    const montants = await FraisLivraisonService.montantsPour([VENDEUR_A, VENDEUR_B, VENDEUR_A]);

    expect(mockFindAll).toHaveBeenCalledTimes(1);
    expect(montants.get(VENDEUR_A)).toBe(1500);
    expect(montants.get(VENDEUR_B)).toBe(3000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Pas de tarif : un comportement explicite, pas un montant inventé
// ═══════════════════════════════════════════════════════════════════════════

describe('Le vendeur qui n\'a pas fixé de tarif', () => {
  it('ne facture rien — surtout pas les 1 000 FCFA d\'avant', async () => {
    mockFindOne.mockResolvedValue(null);

    await expect(FraisLivraisonService.montantPour(VENDEUR_A)).resolves.toBe(0);
  });

  it('la lecture le dit au vendeur, avec une phrase écrite par le serveur', async () => {
    mockFindOne.mockResolvedValue(null);

    const r = await FraisLivraisonService.mesFrais(VENDEUR_A);

    expect(r.success).toBe(true);
    expect(r.fraisLivraison).toBeNull();
    expect(r.message).toMatch(/à convenir/i);
  });

  it('n\'apparaît pas dans la lecture groupée : l\'appelant lit 0, pas un repli', async () => {
    mockFindAll.mockResolvedValue([{ vendeurId: VENDEUR_A, montant: '1500' }]);

    const montants = await FraisLivraisonService.montantsPour([VENDEUR_A, VENDEUR_B]);

    expect(montants.has(VENDEUR_B)).toBe(false);
  });

  it('zéro enregistré n\'est pas « pas de tarif » : c\'est une livraison offerte', async () => {
    mockFindOne.mockResolvedValue(ligne(VENDEUR_A, 0));

    const r = await FraisLivraisonService.mesFrais(VENDEUR_A);

    expect(r.fraisLivraison).not.toBeNull();
    expect(r.fraisLivraison.montant).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Le montant accepté
// ═══════════════════════════════════════════════════════════════════════════

describe('Le montant saisi', () => {
  const valide = (montant) => creerFraisLivraisonSchema.validate({ montant });

  it('accepte un tarif courant', () => {
    expect(valide(1500).error).toBeUndefined();
  });

  it('accepte zéro : le vendeur qui offre la livraison doit pouvoir le dire', () => {
    expect(valide(0).error).toBeUndefined();
  });

  it('refuse un montant négatif', () => {
    expect(valide(-500).error).toBeDefined();
  });

  it('refuse le zéro de trop : un plafond, sinon la faute de frappe part en commande', () => {
    expect(valide(MONTANT_MAX + 1).error).toBeDefined();
  });

  it('refuse les centimes — le franc CFA n\'en a pas', () => {
    expect(valide(1500.75).error).toBeDefined();
  });

  it('refuse un montant absent', () => {
    expect(creerFraisLivraisonSchema.validate({}).error).toBeDefined();
  });

  it('les refus sont écrits en français, pour être affichés tels quels', () => {
    expect(valide(-500).error.message).toMatch(/négatif/i);
    expect(valide(MONTANT_MAX + 1).error.message).toMatch(/dépasser/i);
  });
});
