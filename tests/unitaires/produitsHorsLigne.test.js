/**
 * Le rappel des produits laissés hors ligne.
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Deux échecs, et ils ne se valent pas.
 *
 * Le premier est le SILENCE : un produit que le serveur a coupé faute de stock
 * quitte la boutique sans que le vendeur l'apprenne, et il peut y rester des
 * semaines. C'est la raison d'être du travail.
 *
 * Le second est le HARCÈLEMENT, et il est pire, parce qu'il se retourne contre
 * ce qui compte : le vendeur qui coupe les notifications pour ne plus voir
 * « vos produits sont hors ligne » coupe du même geste « nouvelle commande ».
 * D'où la place prise ici par la trace (`rappel_indisponible_le`), par la
 * boutique en pause, et par le regroupement en UN message par vendeur — un
 * travail quotidien qui enverrait un message par produit et par matin tuerait
 * la fonctionnalité en une semaine.
 */

const { Op } = require('sequelize');

const mockProduitFindAll = jest.fn(async () => []);
const mockProduitUpdate = jest.fn(async () => [0]);
const mockUtilisateurFindAll = jest.fn(async () => []);
const mockBoutiqueFindAll = jest.fn(async () => []);
const mockNotifier = jest.fn(async () => ({ destinataires: 1 }));

jest.mock('../../src/models', () => ({
  Produit: {
    findAll: (...a) => mockProduitFindAll(...a),
    update: (...a) => mockProduitUpdate(...a),
  },
  Utilisateur: { findAll: (...a) => mockUtilisateurFindAll(...a) },
  Boutique: { findAll: (...a) => mockBoutiqueFindAll(...a) },
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  notifierUtilisateurs: (...a) => mockNotifier(...a),
}));

const rappeler = require('../../src/jobs/produitsHorsLigne.job');
const { composer, depuis, reglages } = rappeler;

const JOUR = 24 * 60 * 60 * 1000;
const VENDEUR = 'v-1';
const MATIN = new Date('2026-12-28T08:00:00Z');

/** Un produit hors ligne depuis `ilYA` jours. */
const produit = ({
  id = 'p-1', nom = 'Robe wax', quantite = 5, vendeurId = VENDEUR, ilYA = 3,
} = {}) => ({
  id,
  nom,
  image: 'https://img/1.jpg',
  quantite,
  vendeurId,
  indisponibleDepuis: new Date(MATIN.getTime() - ilYA * JOUR),
});

/** Un vendeur joignable, avec une boutique ouverte. */
function vendeurJoignable(id = VENDEUR, boutique = {}) {
  mockUtilisateurFindAll.mockResolvedValue([{ id }]);
  mockBoutiqueFindAll.mockResolvedValue([
    { vendeurId: id, statut: 'actif', enPause: false, logo: null, ...boutique },
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.RAPPELS_PRODUITS_HORS_LIGNE;
  mockProduitFindAll.mockResolvedValue([]);
  mockProduitUpdate.mockResolvedValue([0]);
  mockUtilisateurFindAll.mockResolvedValue([]);
  mockBoutiqueFindAll.mockResolvedValue([]);
  mockNotifier.mockResolvedValue({ destinataires: 1 });
});

describe('Rappel des produits hors ligne — ce que la requête va chercher', () => {
  test('le délai de deux jours est posé en SQL, pas après coup', async () => {
    await rappeler(MATIN);

    const { where } = mockProduitFindAll.mock.calls[0][0];
    const seuil = where.indisponibleDepuis[Op.lte];
    expect(seuil).toEqual(new Date(MATIN.getTime() - reglages.DELAI_JOURS * JOUR));
    expect(reglages.DELAI_JOURS).toBe(2);
    // `<= seuil` écarte les NULL de lui-même : un produit en ligne n'a pas de
    // date, et ne peut donc pas entrer dans le lot.
    expect(where.disponible).toBe(false);
  });

  test('seuls les produits approuvés : un produit refusé n’est pas un oubli du vendeur', async () => {
    await rappeler(MATIN);

    expect(mockProduitFindAll.mock.calls[0][0].where.statut).toBe('approuve');
  });

  test('un produit déjà rappelé cette semaine est exclu par la requête', async () => {
    await rappeler(MATIN);

    const ou = mockProduitFindAll.mock.calls[0][0].where[Op.or];
    expect(ou).toEqual([
      { rappelIndisponibleLe: null },
      { rappelIndisponibleLe: { [Op.lte]: new Date(MATIN.getTime() - reglages.RAPPEL_JOURS * JOUR) } },
    ]);
  });

  test('le passage est plafonné : une panne d’envoi ne touche pas toute la base', async () => {
    await rappeler(MATIN);

    expect(mockProduitFindAll.mock.calls[0][0].limit).toBe(reglages.MAX_PRODUITS);
    // Le plus ancien en tête : c'est lui que la notification nommera.
    expect(mockProduitFindAll.mock.calls[0][0].order).toEqual([['indisponibleDepuis', 'ASC']]);
  });

  test('aucun produit : ni requête de comptes, ni notification', async () => {
    const rapport = await rappeler(MATIN);

    expect(mockUtilisateurFindAll).not.toHaveBeenCalled();
    expect(mockNotifier).not.toHaveBeenCalled();
    expect(rapport).toEqual({ examines: 0, rappels: 0, produits: 0 });
  });
});

describe('Qui est prévenu, et qui est laissé tranquille', () => {
  test('un produit hors ligne depuis trois jours vaut un rappel au vendeur', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();

    const rapport = await rappeler(MATIN);

    expect(mockNotifier).toHaveBeenCalledTimes(1);
    expect(mockNotifier.mock.calls[0][0]).toEqual([VENDEUR]);
    expect(mockNotifier.mock.calls[0][3]).toBe('produit');
    expect(rapport).toEqual({ examines: 1, rappels: 1, produits: 1 });
  });

  test('boutique en pause : pas un vendeur distrait, un vendeur qui a fermé exprès', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable(VENDEUR, { enPause: true });

    const rapport = await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
    expect(mockProduitUpdate).not.toHaveBeenCalled();
    expect(rapport.rappels).toBe(0);
  });

  test('boutique suspendue : rien à lui demander de remettre en vente', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable(VENDEUR, { statut: 'suspendu' });

    await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('compte fermé ou suspendu : plus personne à qui écrire', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    // La requête ne rend que les comptes `actif` et non supprimés : un compte
    // absent de la réponse est un compte à ignorer.
    mockUtilisateurFindAll.mockResolvedValue([]);
    mockBoutiqueFindAll.mockResolvedValue([
      { vendeurId: VENDEUR, statut: 'actif', enPause: false },
    ]);

    await rappeler(MATIN);

    expect(mockNotifier).not.toHaveBeenCalled();
    const { where } = mockUtilisateurFindAll.mock.calls[0][0];
    expect(where.statut).toBe('actif');
    expect(where.compteSupprime).toBe(false);
  });

  test('deux vendeurs, deux notifications — jamais un message pour l’autre', async () => {
    mockProduitFindAll.mockResolvedValue([
      produit({ id: 'p-1', vendeurId: 'v-1', nom: 'Robe wax' }),
      produit({ id: 'p-2', vendeurId: 'v-2', nom: 'Sandales' }),
    ]);
    mockUtilisateurFindAll.mockResolvedValue([{ id: 'v-1' }, { id: 'v-2' }]);
    mockBoutiqueFindAll.mockResolvedValue([
      { vendeurId: 'v-1', statut: 'actif', enPause: false },
      { vendeurId: 'v-2', statut: 'actif', enPause: false },
    ]);

    const rapport = await rappeler(MATIN);

    expect(mockNotifier).toHaveBeenCalledTimes(2);
    expect(mockNotifier.mock.calls[0][0]).toEqual(['v-1']);
    expect(mockNotifier.mock.calls[1][0]).toEqual(['v-2']);
    expect(rapport.rappels).toBe(2);
  });
});

describe('Un seul message par vendeur', () => {
  test('dix produits coupés font UNE notification, pas dix', async () => {
    const lot = Array.from({ length: 10 }, (_, i) =>
      produit({ id: `p-${i}`, nom: `Produit ${i}`, ilYA: 10 - i }));
    mockProduitFindAll.mockResolvedValue(lot);
    vendeurJoignable();

    const rapport = await rappeler(MATIN);

    expect(mockNotifier).toHaveBeenCalledTimes(1);
    expect(mockNotifier.mock.calls[0][1]).toBe('10 produits sont hors ligne');
    expect(rapport.produits).toBe(10);
  });

  test('la trace couvre tous les produits du message, pas seulement celui qui est nommé', async () => {
    mockProduitFindAll.mockResolvedValue([
      produit({ id: 'p-1' }), produit({ id: 'p-2' }), produit({ id: 'p-3' }),
    ]);
    vendeurJoignable();

    await rappeler(MATIN);

    expect(mockProduitUpdate).toHaveBeenCalledWith(
      { rappelIndisponibleLe: MATIN },
      { where: { id: { [Op.in]: ['p-1', 'p-2', 'p-3'] } } },
    );
  });

  test('envoi en échec : aucune trace, le produit reste éligible demain', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();
    mockNotifier.mockRejectedValue(new Error('FCM injoignable'));

    const rapport = await rappeler(MATIN);

    // Écrire la trace avant l'envoi perdrait le rappel en silence : le produit
    // serait marqué « prévenu » sans que personne ne l'ait été.
    expect(mockProduitUpdate).not.toHaveBeenCalled();
    expect(rapport.rappels).toBe(0);
    expect(rapport.examines).toBe(1);
  });

  test('un vendeur en échec n’empêche pas le suivant d’être prévenu', async () => {
    mockProduitFindAll.mockResolvedValue([
      produit({ id: 'p-1', vendeurId: 'v-1' }),
      produit({ id: 'p-2', vendeurId: 'v-2' }),
    ]);
    mockUtilisateurFindAll.mockResolvedValue([{ id: 'v-1' }, { id: 'v-2' }]);
    mockBoutiqueFindAll.mockResolvedValue([
      { vendeurId: 'v-1', statut: 'actif', enPause: false },
      { vendeurId: 'v-2', statut: 'actif', enPause: false },
    ]);
    mockNotifier
      .mockRejectedValueOnce(new Error('FCM injoignable'))
      .mockResolvedValueOnce({ destinataires: 1 });

    const rapport = await rappeler(MATIN);

    expect(rapport.rappels).toBe(1);
    expect(mockProduitUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('Où mène la notification', () => {
  test('elle ouvre Mes produits sur l’onglet Hors ligne', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();

    await rappeler(MATIN);

    expect(mockNotifier.mock.calls[0][4]).toEqual({
      ecran: 'mes_produits',
      onglet: 'hors_ligne',
      pourVendeur: true,
      nombre: 1,
    });
  });

  test('elle ne porte NI commandeId NI boutiqueId, qui la détourneraient', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();

    await rappeler(MATIN);

    // `destination_notification.dart` lit `commandeId` puis `boutiqueId`
    // AVANT `ecran` : l'un ou l'autre enverrait le vendeur sur la fiche d'une
    // commande ou sur la vitrine publique de sa propre boutique.
    const donnees = mockNotifier.mock.calls[0][4];
    expect(donnees.commandeId).toBeUndefined();
    expect(donnees.boutiqueId).toBeUndefined();
  });
});

describe('Le message dit quoi faire — et ce n’est pas le même geste', () => {
  test('produit simplement coupé : « remettez-le en ligne »', () => {
    const { titre, message } = composer([produit({ quantite: 5 })], MATIN);

    expect(titre).toBe('« Robe wax » est hors ligne depuis 3 jours');
    expect(message).toContain('Remettez-le en ligne');
    expect(message).not.toContain('stock');
  });

  test('produit coupé faute de stock : « reconstituez-le », car le rallumer ne suffit pas', () => {
    // Le serveur coupe lui-même un produit dont une commande vide le stock.
    // Le rallumer sans réapprovisionner le remettrait en vitrine marqué
    // « Rupture de stock » : conseiller cela serait un mauvais conseil.
    const { message } = composer([produit({ quantite: 0 })], MATIN);

    expect(message).toContain('n’a plus de stock');
    expect(message).not.toContain('Remettez-le en ligne');
  });

  test('plusieurs produits : un nom, puis un compte accordé', () => {
    const { titre, message } = composer(
      [produit({ nom: 'Robe wax' }), produit({ id: 'p-2' }), produit({ id: 'p-3' })],
      MATIN,
    );

    expect(titre).toBe('3 produits sont hors ligne');
    expect(message).toContain('« Robe wax » et 2 autres produits');
  });

  test('un seul autre produit reste au singulier', () => {
    const { message } = composer([produit(), produit({ id: 'p-2' })], MATIN);

    expect(message).toContain('et 1 autre produit n’apparaissent');
  });

  test('le lot est mixte : on ne parle pas de stock, puisque tous n’en manquent pas', () => {
    const { message } = composer(
      [produit({ quantite: 0 }), produit({ id: 'p-2', quantite: 4 })],
      MATIN,
    );

    expect(message).toContain('Remettez-les en ligne');
  });

  test('la durée se lit : des jours, puis des mois', () => {
    expect(depuis(new Date(MATIN.getTime() - JOUR), MATIN)).toBe('depuis 1 jour');
    expect(depuis(new Date(MATIN.getTime() - 3 * JOUR), MATIN)).toBe('depuis 3 jours');
    // « depuis 94 jours » se recompte de tête ; « depuis 3 mois » se comprend.
    expect(depuis(new Date(MATIN.getTime() - 94 * JOUR), MATIN)).toBe('depuis 3 mois');
    // Et « mois » reste invariable — un pluriel naïf donnerait « 3 moiss ».
    expect(depuis(new Date(MATIN.getTime() - 60 * JOUR), MATIN)).toBe('depuis 2 mois');
  });

  test('un nom à rallonge est coupé : une notification n’est pas une fiche produit', () => {
    const { titre } = composer([produit({ nom: 'A'.repeat(120) })], MATIN);

    expect(titre.length).toBeLessThan(110);
  });
});

describe('L’interrupteur', () => {
  test('RAPPELS_PRODUITS_HORS_LIGNE=false coupe les envois sans rien lire en base', async () => {
    process.env.RAPPELS_PRODUITS_HORS_LIGNE = 'false';

    const rapport = await rappeler(MATIN);

    expect(mockProduitFindAll).not.toHaveBeenCalled();
    expect(rapport).toEqual({ examines: 0, rappels: 0, raison: 'desactive' });
  });

  test('une faute de frappe n’éteint rien : en cas de doute, on envoie', async () => {
    // Un interrupteur qui coupe parce que quelqu'un a écrit « fasle » laisserait
    // des boutiques à moitié fermées sans que personne ne s'en aperçoive.
    process.env.RAPPELS_PRODUITS_HORS_LIGNE = 'fasle';
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();

    const rapport = await rappeler(MATIN);

    expect(rapport.rappels).toBe(1);
  });

  test('absent : les rappels partent', async () => {
    mockProduitFindAll.mockResolvedValue([produit()]);
    vendeurJoignable();

    expect((await rappeler(MATIN)).rappels).toBe(1);
  });
});
