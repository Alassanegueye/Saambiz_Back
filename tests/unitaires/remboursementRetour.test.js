/**
 * Le retour accepté reprend l'argent au vendeur.
 *
 * ── LA FUITE QUE CES TESTS FERMENT ──
 *
 * Le portefeuille est crédité au passage de la commande à « livrée ». Une
 * demande de retour ne peut s'ouvrir QUE sur une commande livrée : tout retour
 * arrive donc après le crédit, sans exception possible.
 *
 * Et quand l'administration acceptait le retour, elle écrivait
 * `statutPaiement = 'rembourse'` sur la commande, prévenait l'acheteur… et
 * s'arrêtait là. Le vendeur gardait la somme. La plateforme remboursait
 * l'acheteur de sa poche, deux fois, sans qu'aucune ligne ne le signale — le
 * défaut ne se voyait qu'en rapprochant les comptes à la main.
 *
 * ── CE QUI EST VÉRIFIÉ ICI, ET POURQUOI CHAQUE POINT COMPTE ──
 *
 *  1. accepter débite, refuser ne débite pas. Le cas évident, et le seul que
 *     couvrirait un test écrit à la va-vite ;
 *  2. LE MONTANT EST CELUI QUI A ÉTÉ CRÉDITÉ, pas un recalcul. La commission
 *     vient de la configuration et peut avoir changé entre la vente et le
 *     retour : recalculer laisserait un résidu au vendeur, ou lui reprendrait
 *     plus qu'il n'a touché ;
 *  3. une commande payée à la livraison n'est PAS débitée. Le vendeur avait
 *     l'argent en main, la plateforme ne lui a rien versé ; la débiter
 *     prendrait l'argent de ses autres ventes ;
 *  4. tout se joue dans UNE transaction. Trois écritures successives
 *     laissaient un état « remboursé mais pas repris » — exactement celui
 *     qu'on corrige ;
 *  5. la notification part APRÈS le commit. Annoncer un remboursement que la
 *     base vient d'annuler est pire que de ne rien dire.
 */

const mockDemandeRetour = { findByPk: jest.fn(), findOne: jest.fn(async () => null), create: jest.fn() };
const mockCommande = { findByPk: jest.fn() };
const mockMouvement = { findOne: jest.fn(async () => null), create: jest.fn(), sum: jest.fn(async () => 0) };
const mockUtilisateur = { findByPk: jest.fn() };
const mockBoutique = { findOne: jest.fn(async () => null) };
const mockCreerNotification = jest.fn(async () => ({}));

/** Les transactions ouvertes, pour vérifier qu'il n'y en a qu'une. */
const transactions = [];

jest.mock('../../src/models', () => ({
  DemandeRetour: mockDemandeRetour,
  Commande: mockCommande,
  MouvementPortefeuille: mockMouvement,
  Utilisateur: mockUtilisateur,
  Boutique: mockBoutique,
  Versement: { findOne: jest.fn(async () => null) },
}));
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(async (fn) => {
    const t = { id: `t-${transactions.length}`, LOCK: { UPDATE: 'UPDATE' } };
    transactions.push(t);
    return fn(t);
  }),
  literal: jest.fn((sql) => ({ val: sql })),
  define: jest.fn(() => ({})),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: (...a) => mockCreerNotification(...a),
}));
jest.mock('../../src/services/config/config.service', () => ({
  // Volontairement DIFFÉRENTE du taux qui avait servi à la vente : si le
  // service recalculait le montant au lieu de relire la ligne de crédit, le
  // débit ne correspondrait plus et les tests le diraient.
  getCommissionPourcentage: jest.fn(async () => 50),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const DemandeRetourService = require('../../src/services/commandes/demandeRetour.service');
const PortefeuilleService = require('../../src/services/portefeuille/portefeuille.service');

const VENDEUR = 'vendeur-1';
const COMMANDE = 'commande-1';

/** Une demande de retour en attente d'arbitrage. */
function demandeEnAttente(extra = {}) {
  const demande = {
    id: 'retour-1',
    commandeId: COMMANDE,
    acheteurId: 'acheteur-1',
    raison: 'Produit abîmé',
    statut: 'en_attente',
    reponseAdmin: null,
    ...extra,
  };
  demande.save = jest.fn(async function sauver() { return this; });
  mockDemandeRetour.findByPk.mockResolvedValue(demande);
  return demande;
}

/** La commande livrée, payée en ligne, derrière cette demande. */
function commandeLivree(extra = {}) {
  const commande = {
    id: COMMANDE,
    referenceCommande: 'SB-2026-0142',
    vendeurId: VENDEUR,
    acheteurId: 'acheteur-1',
    montantProduits: 30000,
    fraisLivraison: 2000,
    montantTotal: 32000,
    modePaiement: 'en_ligne',
    statutPaiement: 'paye',
    statut: 'livree',
    ...extra,
  };
  commande.save = jest.fn(async function sauver() { return this; });
  mockCommande.findByPk.mockResolvedValue(commande);
  return commande;
}

/** La ligne de crédit écrite à la livraison : ce que le vendeur a reçu. */
function venteCreditee(montant = 29000) {
  mockMouvement.findOne.mockImplementation(async (options) => {
    if (options?.where?.type === 'vente') {
      return { id: 'mvt-vente', montant, type: 'vente', commandeId: COMMANDE };
    }
    return null;
  });
}

/** Le mouvement de remboursement écrit, s'il y en a un. */
const debitEcrit = () => mockMouvement.create.mock.calls
  .map(([valeurs]) => valeurs)
  .find((v) => v.type === 'remboursement');

beforeEach(() => {
  jest.clearAllMocks();
  transactions.length = 0;
  mockMouvement.findOne.mockResolvedValue(null);
  mockMouvement.sum.mockResolvedValue(0);
  mockMouvement.create.mockImplementation(async (v) => ({ id: 'mvt-1', ...v }));
  mockUtilisateur.findByPk.mockResolvedValue({
    id: VENDEUR,
    soldeDisponible: 29000,
    save: jest.fn(async function sauver() { return this; }),
  });
  mockBoutique.findOne.mockResolvedValue({ logo: 'https://img/logo.jpg' });
});

// ════════════════════════════════════════════════════════════════════
//  ACCEPTER : L'ARGENT REVIENT
// ════════════════════════════════════════════════════════════════════

describe('Accepter un retour', () => {
  test('débite le portefeuille du vendeur', async () => {
    demandeEnAttente();
    commandeLivree();
    venteCreditee(29000);

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    const debit = debitEcrit();
    expect(debit).toBeDefined();
    expect(debit.vendeurId).toBe(VENDEUR);
    expect(debit.commandeId).toBe(COMMANDE);
    // NÉGATIF : le grand livre est signé, un débit s'y écrit en moins. Un
    // montant positif gonflerait le solde au lieu de le reprendre — et
    // l'erreur passerait tous les contrôles de cohérence, puisque le solde
    // resterait égal à la somme de ses lignes.
    expect(Number(debit.montant)).toBe(-29000);
  });

  test('reprend EXACTEMENT ce qui avait été crédité, sans recalculer', async () => {
    demandeEnAttente();
    // La commande vaudrait 31 000 au taux d'aujourd'hui (50 % dans ce test) ;
    // elle en avait rapporté 29 000 au taux d'alors.
    commandeLivree();
    venteCreditee(29000);

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    expect(Number(debitEcrit().montant)).toBe(-29000);
  });

  test('marque la commande remboursée et la demande acceptée', async () => {
    const demande = demandeEnAttente();
    const commande = commandeLivree();
    venteCreditee();

    await DemandeRetourService.traiterDemande('retour-1', {
      action: 'accepter', reponseAdmin: 'Produit reçu abîmé, retour justifié.',
    });

    expect(demande.statut).toBe('acceptee');
    expect(demande.reponseAdmin).toBe('Produit reçu abîmé, retour justifié.');
    expect(commande.statutPaiement).toBe('rembourse');
  });

  test('les trois écritures tiennent dans UNE seule transaction', async () => {
    const demande = demandeEnAttente();
    const commande = commandeLivree();
    venteCreditee();

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    expect(transactions).toHaveLength(1);
    const t = transactions[0];
    expect(demande.save).toHaveBeenCalledWith({ transaction: t });
    expect(commande.save).toHaveBeenCalledWith({ transaction: t });
    expect(mockMouvement.create.mock.calls[0][1]).toEqual({ transaction: t });
  });

  test('la demande est relue sous verrou', async () => {
    demandeEnAttente();
    commandeLivree();
    venteCreditee();

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    // Deux administrateurs qui tranchent la même demande en même temps
    // passeraient sinon tous deux le contrôle « déjà traitée ».
    expect(mockDemandeRetour.findByPk).toHaveBeenCalledWith(
      'retour-1',
      expect.objectContaining({ lock: 'UPDATE' }),
    );
  });

  test('la notification à l’acheteur part après le commit', async () => {
    demandeEnAttente();
    commandeLivree();
    venteCreditee();
    let notifieePendantLaTransaction = false;
    mockCreerNotification.mockImplementation(async () => {
      // À ce moment, la transaction est refermée : rien n'est plus en cours.
      notifieePendantLaTransaction = mockMouvement.create.mock.calls.length === 0;
      return {};
    });

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    expect(mockCreerNotification).toHaveBeenCalled();
    expect(notifieePendantLaTransaction).toBe(false);
  });

  test('laisse une trace dans le journal du serveur', async () => {
    demandeEnAttente();
    commandeLivree();
    venteCreditee();
    const logger = require('../../src/utils/logger');

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    const trace = logger.info.mock.calls.find(([, d]) => d?.action === 'retour.accepte');
    expect(trace).toBeDefined();
    expect(trace[1]).toMatchObject({ commandeId: COMMANDE, vendeurId: VENDEUR });
  });

  test('le journal distingue le total payé de la somme reprise', async () => {
    // C'est `montantRepris` qu'un administrateur cite au vendeur : le total
    // de la commande inclut la commission, que le vendeur n'a jamais touchée.
    demandeEnAttente();
    commandeLivree();        // montantTotal : 32 000
    venteCreditee(29000);    // ce que le vendeur avait réellement reçu
    const logger = require('../../src/utils/logger');

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    const trace = logger.info.mock.calls.find(([, d]) => d?.action === 'retour.accepte');
    expect(trace[1]).toMatchObject({ montant: 32000, montantRepris: 29000 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  CE QUI NE DOIT PAS ÊTRE DÉBITÉ
// ════════════════════════════════════════════════════════════════════

describe('Ce qui ne se débite pas', () => {
  test('refuser un retour ne touche pas au portefeuille', async () => {
    const demande = demandeEnAttente();
    const commande = commandeLivree();
    venteCreditee();

    await DemandeRetourService.traiterDemande('retour-1', {
      action: 'refuser', reponseAdmin: 'Produit conforme.',
    });

    expect(demande.statut).toBe('refusee');
    expect(commande.statutPaiement).toBe('paye');
    expect(debitEcrit()).toBeUndefined();
  });

  test('une commande payée à la livraison n’est pas débitée', async () => {
    demandeEnAttente();
    commandeLivree({ modePaiement: 'a_la_livraison' });
    // Aucune ligne `vente` : la plateforme n'a jamais rien versé.
    mockMouvement.findOne.mockResolvedValue(null);

    await DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' });

    // Le retour est bien tranché — mais sans reprendre un argent que le
    // vendeur a encaissé lui-même, en main propre.
    expect(debitEcrit()).toBeUndefined();

    // Et le journal le dit, pour qu'on ne cherche pas un débit absent.
    const logger = require('../../src/utils/logger');
    const trace = logger.info.mock.calls.find(([, d]) => d?.action === 'retour.accepte');
    expect(trace[1]).toMatchObject({ montantRepris: 0 });
  });

  test('un second arbitrage de la même demande est refusé', async () => {
    demandeEnAttente({ statut: 'acceptee' });
    commandeLivree();

    await expect(
      DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' }),
    ).rejects.toThrow(/déjà été traitée/i);

    expect(debitEcrit()).toBeUndefined();
  });

  test('un remboursement déjà écrit ne se répète pas', async () => {
    // L'index unique `(commande_id, type)` refuse la seconde ligne ; le
    // service traduit ce refus en « déjà fait » plutôt qu'en panne.
    demandeEnAttente();
    commandeLivree();
    venteCreditee();
    mockMouvement.create.mockRejectedValue(
      Object.assign(new Error('doublon'), { name: 'SequelizeUniqueConstraintError' }),
    );

    await expect(
      DemandeRetourService.traiterDemande('retour-1', { action: 'accepter' }),
    ).resolves.toMatchObject({ statut: 'acceptee' });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE DÉBIT, VU DE PLUS PRÈS
// ════════════════════════════════════════════════════════════════════

describe('debiterRemboursement', () => {
  test('rend null sans ligne de vente, et n’écrit rien', async () => {
    mockMouvement.findOne.mockResolvedValue(null);
    const commande = { id: COMMANDE, vendeurId: VENDEUR, referenceCommande: 'SB-1' };

    await expect(PortefeuilleService.debiterRemboursement(commande)).resolves.toBeNull();
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('rend null sur une vente créditée à zéro', async () => {
    venteCreditee(0);
    const commande = { id: COMMANDE, vendeurId: VENDEUR, referenceCommande: 'SB-1' };

    await expect(PortefeuilleService.debiterRemboursement(commande)).resolves.toBeNull();
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('le libellé nomme la commande, pas son identifiant technique', async () => {
    venteCreditee(29000);
    const commande = { id: COMMANDE, vendeurId: VENDEUR, referenceCommande: 'SB-2026-0142' };

    await PortefeuilleService.debiterRemboursement(commande);

    expect(mockMouvement.create.mock.calls[0][0].libelle)
      .toBe('Retour accepté — commande SB-2026-0142');
  });

  test('le solde peut devenir négatif : la dette suit le vendeur', async () => {
    // Le vendeur a retiré son argent avant l'arbitrage. Le débit s'écrit quand
    // même, et son solde passe en dessous de zéro — il s'éteindra sur ses
    // ventes suivantes. L'effacer reviendrait à offrir le remboursement.
    venteCreditee(29000);
    mockMouvement.sum.mockResolvedValue(0);
    const commande = { id: COMMANDE, vendeurId: VENDEUR, referenceCommande: 'SB-1' };

    await PortefeuilleService.debiterRemboursement(commande);

    expect(mockMouvement.create.mock.calls[0][0].soldeApres).toBe(-29000);
  });
});
