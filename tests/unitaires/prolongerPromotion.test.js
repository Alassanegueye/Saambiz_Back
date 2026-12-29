/**
 * Prolonger une promotion depuis l'application.
 *
 * Le rappel quotidien mène le vendeur à un bouton qui n'envoie QUE `dateFin`.
 * Ce chemin-là n'était contrôlé par rien :
 *
 *   - la comparaison des dates exigeait que les DEUX soient fournies, donc
 *     une `dateFin` seule passait sans vérification et pouvait se poser avant
 *     le début, ou dans le passé ;
 *   - la trace du rappel (`rappelFinLe`) serait restée écrite, et le vendeur
 *     n'aurait plus jamais été prévenu pour cette promotion, quelle que soit
 *     sa nouvelle durée ;
 *   - une promotion déjà éteinte par le travail de minuit cinq serait restée
 *     `active: false` avec un produit sans prix barré — le bouton
 *     « Prolonger » n'aurait visiblement rien fait.
 */

const mockPromotionFindOne = jest.fn();
const mockProduitFindOne = jest.fn();
const mockProduitUpdate = jest.fn(async () => [1]);
const mockPromotionFindAndCountAll = jest.fn(async () => ({ rows: [], count: 0 }));

jest.mock('../../src/models', () => ({
  Promotion: {
    findOne: (...a) => mockPromotionFindOne(...a),
    findAndCountAll: (...a) => mockPromotionFindAndCountAll(...a),
    create: jest.fn(),
    count: jest.fn(),
    findAll: jest.fn(),
  },
  Produit: {
    findOne: (...a) => mockProduitFindOne(...a),
    update: (...a) => mockProduitUpdate(...a),
    findAll: jest.fn(),
  },
  Boutique: { findOne: jest.fn() },
  Favori: { findAll: jest.fn() },
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  notifierAbonnesDuVendeur: jest.fn(),
  notifierUtilisateurs: jest.fn(),
}));

const { Op } = require('sequelize');
const PromotionService = require('../../src/services/promotions/promotion.service');

const VENDEUR = 'aaaaaaaa-0000-4000-8000-000000000001';
const JOUR = 24 * 60 * 60 * 1000;

/** Une promotion en cours, qui se termine demain. */
function promotionEnCours(extra = {}) {
  const promo = {
    id: 'promo-1',
    vendeurId: VENDEUR,
    produitId: 'produit-1',
    prixPromo: 9000,
    dateDebut: new Date(Date.now() - 3 * JOUR),
    dateFin: new Date(Date.now() + JOUR),
    active: true,
    rappelFinLe: new Date(Date.now() - 2 * 60 * 60 * 1000),
    ...extra,
  };
  promo.update = jest.fn(async (data) => Object.assign(promo, data));
  return promo;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockProduitUpdate.mockResolvedValue([1]);
});

describe('Les dates se comparent à ce qui est enregistré', () => {
  test('une fin seule, posée avant le début déjà en base, est refusée', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    const res = await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() - 10 * JOUR),
    });

    expect(res.success).toBe(false);
    expect(res.message).toMatch(/antérieure à la date de fin/);
    expect(promo.update).not.toHaveBeenCalled();
  });

  test('une fin seule dans le passé est refusée', async () => {
    // Elle ne serait montrée à personne, et le vendeur croirait l'avoir
    // sauvée.
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    const res = await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() - 60 * 1000),
    });

    expect(res.success).toBe(false);
    expect(res.message).toMatch(/futur/);
  });

  test('une fin seule, posée plus loin, est acceptée', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    const res = await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() + 8 * JOUR),
    });

    expect(res.success).toBe(true);
    expect(promo.update).toHaveBeenCalled();
  });

  test('une modification qui ne touche pas aux dates reste permise', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    const res = await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      titre: 'Nouveau titre',
    });

    expect(res.success).toBe(true);
    expect(promo.update).toHaveBeenCalledWith({ titre: 'Nouveau titre' });
  });
});

describe('La trace du rappel', () => {
  test('elle repart à zéro quand la fin bouge', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() + 8 * JOUR),
    });

    expect(promo.update.mock.calls[0][0].rappelFinLe).toBeNull();
  });

  test('elle est laissée telle quelle si la fin ne bouge pas', async () => {
    // Renvoyer la MÊME date — ce que fait une feuille rouverte puis validée
    // sans rien changer — ne doit pas réarmer un rappel déjà envoyé.
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(promo.dateFin.getTime()),
    });

    expect(promo.update.mock.calls[0][0]).not.toHaveProperty('rappelFinLe');
  });

  test('une modification sans date ne la touche pas', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    await PromotionService.modifierPromotion('promo-1', VENDEUR, { titre: 'X' });

    expect(promo.update.mock.calls[0][0]).not.toHaveProperty('rappelFinLe');
  });
});

describe('Réarmer une promotion déjà éteinte', () => {
  test('elle redevient active et le prix barré revient', async () => {
    const promo = promotionEnCours({
      active: false,
      dateFin: new Date(Date.now() - 2 * JOUR),
    });
    mockPromotionFindOne.mockResolvedValue(promo);

    const res = await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() + 5 * JOUR),
    });

    expect(res.success).toBe(true);
    expect(promo.update.mock.calls[0][0].active).toBe(true);
    expect(mockProduitUpdate).toHaveBeenCalledWith(
      { prix_promo: 9000 },
      { where: { id: 'produit-1' } },
    );
  });

  test('une promotion qui n’a pas encore commencé ne barre pas le prix', async () => {
    // Prolonger une campagne prévue pour la semaine prochaine ne doit pas
    // afficher sa remise aujourd'hui.
    const promo = promotionEnCours({
      dateDebut: new Date(Date.now() + 3 * JOUR),
      dateFin: new Date(Date.now() + 5 * JOUR),
    });
    mockPromotionFindOne.mockResolvedValue(promo);

    await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() + 9 * JOUR),
    });

    expect(mockProduitUpdate).not.toHaveBeenCalled();
  });

  test('une promotion déjà active n’est pas « réactivée » inutilement', async () => {
    const promo = promotionEnCours();
    mockPromotionFindOne.mockResolvedValue(promo);

    await PromotionService.modifierPromotion('promo-1', VENDEUR, {
      dateFin: new Date(Date.now() + 8 * JOUR),
    });

    expect(promo.update.mock.calls[0][0]).not.toHaveProperty('active');
  });
});

describe('La liste « bientôt finies »', () => {
  const { PREAVIS_HEURES } = require('../../src/jobs/finPromotion.job').reglages;

  test('elle borne la fenêtre comme le travail quotidien', async () => {
    await PromotionService.mesPromotions(VENDEUR, { fin: 'bientot' });

    const { where } = mockPromotionFindAndCountAll.mock.calls[0][0];
    expect(where.active).toBe(true);
    expect(where.dateFin[Op.gt]).toBeInstanceOf(Date);
    const fenetre = where.dateFin[Op.lte] - where.dateFin[Op.gt];
    expect(Math.round(fenetre / (60 * 60 * 1000))).toBe(PREAVIS_HEURES);
  });

  test('la plus pressée d’abord', async () => {
    await PromotionService.mesPromotions(VENDEUR, { fin: 'bientot' });
    expect(mockPromotionFindAndCountAll.mock.calls[0][0].order)
      .toEqual([['dateFin', 'ASC']]);
  });

  test('sans filtre, la liste entière garde son ordre d’origine', async () => {
    await PromotionService.mesPromotions(VENDEUR, {});

    const appel = mockPromotionFindAndCountAll.mock.calls[0][0];
    expect(appel.where).toEqual({ vendeurId: VENDEUR });
    expect(appel.order).toEqual([['createdAt', 'DESC']]);
  });

  test('une valeur inconnue rend la liste entière', async () => {
    // Une version plus ancienne de l'application n'envoie rien ; une plus
    // récente pourrait envoyer autre chose. Ni l'une ni l'autre ne doit
    // tomber sur un écran vide.
    await PromotionService.mesPromotions(VENDEUR, { fin: 'n’importe quoi' });

    expect(mockPromotionFindAndCountAll.mock.calls[0][0].where)
      .toEqual({ vendeurId: VENDEUR });
  });
});
