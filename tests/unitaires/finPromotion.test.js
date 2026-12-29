/**
 * Le rappel « votre promotion se termine bientôt ».
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Une promotion s'éteint seule à minuit cinq : `promotion.job.js` la
 * désactive et retire le prix barré du produit. Personne ne prévient le
 * vendeur, qui voit donc une offre qui marchait s'arrêter sans avoir eu la
 * main. C'est le SILENCE que ce travail répare.
 *
 * Mais le défaut inverse serait pire. Une promotion qui expire demain expire
 * encore demain au passage suivant : sans la trace `rappelFinLe`, le vendeur
 * recevrait le même message chaque matin jusqu'à la fin de la promo — et
 * celui qui coupe les notifications pour cela coupe aussi « nouvelle
 * commande ». D'où la place prise ici par la trace, par le regroupement en
 * UN message par vendeur, et par la boutique en pause.
 *
 * Un dernier point, invisible côté serveur mais décisif : les données jointes
 * ne portent AUCUN `boutiqueId`. L'application lit `boutiqueId` avant `ecran`
 * (`destination_notification.dart`) ; en joindre un enverrait le vendeur sur
 * sa vitrine publique au lieu de ses promotions.
 */

const { Op } = require('sequelize');

const mockPromoFindAll = jest.fn(async () => []);
const mockPromoUpdate = jest.fn(async () => [0]);
const mockUtilisateurFindAll = jest.fn(async () => []);
const mockBoutiqueFindAll = jest.fn(async () => []);
const mockNotifier = jest.fn(async () => ({ destinataires: 1 }));

jest.mock('../../src/models', () => ({
  Promotion: {
    findAll: (...a) => mockPromoFindAll(...a),
    update: (...a) => mockPromoUpdate(...a),
  },
  Produit: {},
  Utilisateur: { findAll: (...a) => mockUtilisateurFindAll(...a) },
  Boutique: { findAll: (...a) => mockBoutiqueFindAll(...a) },
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  notifierUtilisateurs: (...a) => mockNotifier(...a),
}));

const rappeler = require('../../src/jobs/finPromotion.job');
const { composer, echeance, reglages } = rappeler;

const HEURE = 60 * 60 * 1000;
const VENDEUR = 'v-1';
const MATIN = new Date('2026-12-30T09:00:00Z');

/** Une promotion qui se termine dans `dansHeures`. */
const promo = ({
  id = 'promo-1', nom = 'Robe wax', vendeurId = VENDEUR, dansHeures = 20,
} = {}) => ({
  id,
  titre: 'Soldes de fin d’année',
  dateFin: new Date(MATIN.getTime() + dansHeures * HEURE),
  vendeurId,
  produitId: 'p-1',
  Produit: { id: 'p-1', nom, image: 'https://img/1.jpg' },
});

/** Un vendeur joignable, avec une boutique ouverte. */
function vendeurJoignable(vendeurId = VENDEUR, boutique = {}) {
  mockUtilisateurFindAll.mockResolvedValue([{ id: vendeurId }]);
  mockBoutiqueFindAll.mockResolvedValue([{
    vendeurId, statut: 'actif', enPause: false, logo: 'https://img/logo.jpg', ...boutique,
  }]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPromoFindAll.mockResolvedValue([]);
  mockPromoUpdate.mockResolvedValue([0]);
  mockUtilisateurFindAll.mockResolvedValue([]);
  mockBoutiqueFindAll.mockResolvedValue([]);
  mockNotifier.mockResolvedValue({ destinataires: 1 });
  delete process.env.RAPPELS_FIN_PROMOTION;
});

describe('Qui est retenu, et qui ne l’est pas', () => {
  test('la fenêtre va de maintenant au préavis, bornes comprises', async () => {
    await rappeler(MATIN);

    const { where } = mockPromoFindAll.mock.calls[0][0];
    expect(where.active).toBe(true);
    expect(where.rappelFinLe).toBeNull();
    // Strictement après maintenant : une promotion déjà expirée n'est plus
    // une alerte, c'est un constat.
    expect(where.dateFin[Op.gt]).toEqual(MATIN);
    expect(where.dateFin[Op.lte]).toEqual(
      new Date(MATIN.getTime() + reglages.PREAVIS_HEURES * HEURE),
    );
  });

  test('la plus pressée d’abord : c’est elle que le message nommera', async () => {
    await rappeler(MATIN);
    expect(mockPromoFindAll.mock.calls[0][0].order).toEqual([['dateFin', 'ASC']]);
  });

  test('le lot est borné, pour qu’une panne ne traverse pas toute la base', async () => {
    await rappeler(MATIN);
    expect(mockPromoFindAll.mock.calls[0][0].limit).toBe(reglages.MAX_PROMOTIONS);
  });

  test('aucune promotion : aucune requête de plus, aucun envoi', async () => {
    const bilan = await rappeler(MATIN);
    expect(mockNotifier).not.toHaveBeenCalled();
    expect(mockUtilisateurFindAll).not.toHaveBeenCalled();
    expect(bilan).toEqual({ examinees: 0, rappels: 0, promotions: 0 });
  });
});

describe('Un seul message par vendeur', () => {
  test('trois promotions font une notification, pas trois', async () => {
    mockPromoFindAll.mockResolvedValue([
      promo({ id: 'a', nom: 'Robe wax', dansHeures: 5 }),
      promo({ id: 'b', nom: 'Boubou', dansHeures: 10 }),
      promo({ id: 'c', nom: 'Sac', dansHeures: 20 }),
    ]);
    vendeurJoignable();

    const bilan = await rappeler(MATIN);

    expect(mockNotifier).toHaveBeenCalledTimes(1);
    expect(bilan).toEqual({ examinees: 3, rappels: 1, promotions: 3 });
  });

  test('deux vendeurs reçoivent chacun le leur', async () => {
    mockPromoFindAll.mockResolvedValue([
      promo({ id: 'a', vendeurId: 'v-1' }),
      promo({ id: 'b', vendeurId: 'v-2' }),
    ]);
    mockUtilisateurFindAll.mockResolvedValue([{ id: 'v-1' }, { id: 'v-2' }]);
    mockBoutiqueFindAll.mockResolvedValue([
      { vendeurId: 'v-1', statut: 'actif', enPause: false },
      { vendeurId: 'v-2', statut: 'actif', enPause: false },
    ]);

    await rappeler(MATIN);

    expect(mockNotifier).toHaveBeenCalledTimes(2);
  });
});

describe('Qui on ne dérange pas', () => {
  test('une boutique mise en pause volontairement', async () => {
    mockPromoFindAll.mockResolvedValue([promo()]);
    vendeurJoignable(VENDEUR, { enPause: true });

    await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
    expect(mockPromoUpdate).not.toHaveBeenCalled();
  });

  test('une boutique suspendue', async () => {
    mockPromoFindAll.mockResolvedValue([promo()]);
    vendeurJoignable(VENDEUR, { statut: 'suspendu' });

    await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('un compte fermé : plus personne à qui écrire', async () => {
    mockPromoFindAll.mockResolvedValue([promo()]);
    mockUtilisateurFindAll.mockResolvedValue([]);
    mockBoutiqueFindAll.mockResolvedValue([
      { vendeurId: VENDEUR, statut: 'actif', enPause: false },
    ]);

    await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
  });
});

describe('La trace, qui empêche le harcèlement', () => {
  test('elle est écrite APRÈS un envoi réussi', async () => {
    mockPromoFindAll.mockResolvedValue([promo({ id: 'a' }), promo({ id: 'b' })]);
    vendeurJoignable();

    await rappeler(MATIN);

    expect(mockPromoUpdate).toHaveBeenCalledWith(
      { rappelFinLe: MATIN },
      { where: { id: { [Op.in]: ['a', 'b'] } } },
    );
  });

  test('un envoi qui échoue ne marque rien : la promo reste signalable', async () => {
    // L'inverse perdrait le rappel en silence — la promotion serait réputée
    // signalée alors que le vendeur n'a rien reçu, et elle expirerait sans
    // qu'il l'apprenne jamais.
    mockPromoFindAll.mockResolvedValue([promo()]);
    vendeurJoignable();
    mockNotifier.mockRejectedValue(new Error('push indisponible'));

    const bilan = await rappeler(MATIN);

    expect(mockPromoUpdate).not.toHaveBeenCalled();
    expect(bilan.rappels).toBe(0);
  });
});

describe('Ce que la notification transporte', () => {
  test('elle ouvre « Mes promotions » sur le filtre « bientôt finies »', async () => {
    mockPromoFindAll.mockResolvedValue([promo()]);
    vendeurJoignable();

    await rappeler(MATIN);

    const [destinataires, , , type, donnees] = mockNotifier.mock.calls[0];
    expect(destinataires).toEqual([VENDEUR]);
    expect(type).toBe('promotion');
    expect(donnees.ecran).toBe('mes_promotions');
    expect(donnees.filtre).toBe('bientot_finies');
    expect(donnees.pourVendeur).toBe(true);
    expect(donnees.nombre).toBe(1);
  });

  test('AUCUN boutiqueId : il détournerait le push vers la vitrine', async () => {
    // `destination_notification.dart` lit `boutiqueId` AVANT `ecran`. Un
    // identifiant ici enverrait le vendeur sur sa boutique publique, où le
    // bouton « changer la date » n'existe pas.
    mockPromoFindAll.mockResolvedValue([promo()]);
    vendeurJoignable();

    await rappeler(MATIN);

    const donnees = mockNotifier.mock.calls[0][4];
    expect(donnees.boutiqueId).toBeUndefined();
    expect(donnees).not.toHaveProperty('boutiqueId');
  });

  test('l’image du produit porte la notification, le logo en repli', async () => {
    mockPromoFindAll.mockResolvedValue([
      { ...promo(), Produit: { id: 'p-1', nom: 'Robe', image: null } },
    ]);
    vendeurJoignable();

    await rappeler(MATIN);

    expect(mockNotifier.mock.calls[0][5]).toEqual({ image: 'https://img/logo.jpg' });
  });
});

describe('Le message', () => {
  test('une seule promotion : le produit est nommé', () => {
    const { titre, message } = composer(
      [{ produitNom: 'Robe wax', dateFin: new Date(MATIN.getTime() + 20 * HEURE) }],
      MATIN,
    );
    expect(titre).toContain('Robe wax');
    expect(titre).toContain('se termine demain');
    expect(message).toContain('date de fin');
  });

  test('plusieurs : une nommée, les autres comptées', () => {
    const { titre, message } = composer([
      { produitNom: 'Robe wax', dateFin: new Date(MATIN.getTime() + 5 * HEURE) },
      { produitNom: 'Boubou', dateFin: new Date(MATIN.getTime() + 6 * HEURE) },
      { produitNom: 'Sac', dateFin: new Date(MATIN.getTime() + 7 * HEURE) },
    ], MATIN);
    expect(titre).toBe('3 promotions se terminent bientôt');
    expect(message).toContain('Robe wax');
    expect(message).toContain('2 autres promotions');
  });

  test('sans produit joint, le titre de l’offre prend le relais', () => {
    // Le produit a pu être supprimé : le message doit rester lisible plutôt
    // que d'annoncer « undefined ».
    const { titre } = composer(
      [{ titre: 'Soldes', produitNom: null, dateFin: new Date(MATIN.getTime() + 3 * HEURE) }],
      MATIN,
    );
    expect(titre).toContain('Soldes');
    expect(titre).not.toContain('undefined');
  });
});

describe('L’échéance, telle qu’elle se lit', () => {
  const dans = (h) => echeance(new Date(MATIN.getTime() + h * HEURE), MATIN);

  test('les heures tant qu’il reste la journée pour agir', () => {
    expect(dans(5)).toBe('se termine dans 5 heures');
    expect(dans(2)).toBe('se termine dans 2 heures');
  });

  test('« une heure » reste au singulier', () => {
    expect(dans(1)).toBe('se termine dans moins d’une heure');
  });

  test('au-delà, « demain » : personne ne compte 23 heures de tête', () => {
    expect(dans(23)).toBe('se termine demain');
    expect(dans(20)).toBe('se termine demain');
  });
});

describe('L’interrupteur', () => {
  test('false coupe les rappels sans rien interroger', async () => {
    process.env.RAPPELS_FIN_PROMOTION = 'false';
    const bilan = await rappeler(MATIN);
    expect(mockPromoFindAll).not.toHaveBeenCalled();
    expect(bilan.raison).toBe('desactive');
  });

  test('une valeur illisible n’éteint rien en silence', async () => {
    // Couper les rappels sur une faute de frappe serait le pire des deux : la
    // panne ne se verrait nulle part.
    process.env.RAPPELS_FIN_PROMOTION = 'faux';
    await rappeler(MATIN);
    expect(mockPromoFindAll).toHaveBeenCalled();
  });

  test('absent, on envoie', async () => {
    await rappeler(MATIN);
    expect(mockPromoFindAll).toHaveBeenCalled();
  });
});
