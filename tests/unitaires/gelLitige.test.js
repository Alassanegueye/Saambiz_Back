/**
 * Le gel : on ne retire pas l'argent d'une commande contestée.
 *
 * ── POURQUOI LE DÉBIT NE SUFFIT PAS ──
 *
 * `remboursementRetour.test.js` garantit que l'argent est repris quand
 * l'administration accepte un retour. Mais reprendre n'est pas recouvrer. Le
 * circuit, sans gel, est le suivant :
 *
 *   commande livrée → portefeuille crédité
 *   l'acheteur ouvre un retour → rien ne bloque
 *   le vendeur demande son virement → payé
 *   l'administration accepte le retour → débit sur un solde vide
 *
 * Le grand livre serait juste, et l'argent parti quand même. Le gel ferme
 * cette fenêtre : tant que l'arbitrage dure, la somme reste au vendeur mais il
 * ne peut pas la retirer.
 *
 * ── CE QUE LE GEL NE DOIT PAS FAIRE ──
 *
 * Bloquer le solde ENTIER. Un vendeur à 400 000 FCFA dont un client conteste
 * une commande à 5 000 ne doit pas se retrouver sans rien : ce serait une
 * sanction, et il n'y pourrait rien puisque l'arbitrage ne lui appartient pas.
 * Les deux derniers tests de ce fichier ne défendent que ça.
 */

const mockMouvement = { sum: jest.fn(async () => 0), create: jest.fn(), findOne: jest.fn(async () => null) };
const mockVersement = { findOne: jest.fn(async () => null), create: jest.fn() };
const mockCommande = { findAll: jest.fn(async () => []), sum: jest.fn(async () => 0) };
const mockUtilisateur = { findByPk: jest.fn(), update: jest.fn(async () => [1]) };
const mockDemandeRetour = { findAll: jest.fn(async () => []) };

jest.mock('../../src/models', () => ({
  MouvementPortefeuille: mockMouvement,
  Versement: mockVersement,
  Commande: mockCommande,
  Utilisateur: mockUtilisateur,
  DemandeRetour: mockDemandeRetour,
}));
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(async (fn) => fn({ LOCK: { UPDATE: 'UPDATE' } })),
  literal: jest.fn((sql) => ({ val: sql })),
  define: jest.fn(() => ({})),
}));
jest.mock('../../src/services/config/config.service', () => ({
  getCommissionPourcentage: jest.fn(async () => 0),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: jest.fn(async () => ({})),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const PortefeuilleService = require('../../src/services/portefeuille/portefeuille.service');
const VersementService = require('../../src/services/portefeuille/versement.service');

const VENDEUR = 'vendeur-1';

/** Voir l'en-tête de `portefeuilleVendeur.test.js` : trois questions, une table. */
function grandLivre(solde, { gele = 0, verse = 0 } = {}) {
  mockMouvement.sum.mockImplementation(async (champ, options) => {
    const where = options?.where || {};
    if (where.type === 'versement') return verse;
    if (where.type === 'vente' && where.commandeId) return gele;
    return solde;
  });
}

const compte = (solde) => ({
  id: VENDEUR,
  soldeDisponible: solde,
  save: jest.fn(async function sauver() { return this; }),
});

const demandeValide = { montant: 20000, methode: 'wave', numero: '771234567' };

beforeEach(() => {
  jest.clearAllMocks();
  grandLivre(0);
  mockCommande.findAll.mockResolvedValue([]);
  mockCommande.sum.mockResolvedValue(0);
  mockVersement.findOne.mockResolvedValue(null);
  mockVersement.create.mockImplementation(async (v) => ({ id: 'vers-1', ...v }));
  mockMouvement.create.mockImplementation(async (v) => ({ id: 'mvt-1', ...v }));
  mockUtilisateur.findByPk.mockResolvedValue(compte(0));
});

// ════════════════════════════════════════════════════════════════════
//  CE QUE LE GEL COMPTE
// ════════════════════════════════════════════════════════════════════

describe('montantGele', () => {
  /**
   * Le SQL des deux bornes de la clause, à plat.
   *
   * Sequelize range les opérateurs sous des clés Symbol : `JSON.stringify` en
   * rend `{}`, et une assertion écrite dessus passerait sur n'importe quoi. Il
   * faut donc lire les symboles.
   */
  function sqlDesBornes(clause) {
    const [et] = Object.getOwnPropertySymbols(clause);
    const bornes = clause[et];
    return bornes
      .map((b) => Object.getOwnPropertySymbols(b).map((s) => b[s]?.val || '').join(' '))
      .join(' | ');
  }

  test('ne regarde que les ventes des commandes contestées', async () => {
    await PortefeuilleService.montantGele(VENDEUR);

    const { where } = mockMouvement.sum.mock.calls[0][1];
    expect(where.vendeurId).toBe(VENDEUR);
    expect(where.type).toBe('vente');

    const sql = sqlDesBornes(where.commandeId);
    expect(sql).toContain('demande_retour');
    expect(sql).toContain("'en_attente'");
  });

  test('exclut les commandes déjà remboursées', async () => {
    // Sinon la somme serait comptée deux fois : une fois gelée, une fois
    // débitée — et le vendeur se verrait retirer le double.
    await PortefeuilleService.montantGele(VENDEUR);

    const { where } = mockMouvement.sum.mock.calls[0][1];
    expect(sqlDesBornes(where.commandeId)).toContain("'remboursement'");
  });

  test('un grand livre vide rend zéro, pas null', async () => {
    mockMouvement.sum.mockResolvedValue(null);
    await expect(PortefeuilleService.montantGele(VENDEUR)).resolves.toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE RÉSUMÉ À L'ÉCRAN
// ════════════════════════════════════════════════════════════════════

describe('Le résumé, pendant un litige', () => {
  test('« disponible » retire la part gelée, et la nomme', async () => {
    grandLivre(50000, { gele: 12000 });

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.solde).toBe(50000);
    expect(resume.gele).toBe(12000);
    // Le vendeur doit lire le montant qu'il peut RÉELLEMENT demander. Afficher
    // 50 000 puis refuser 50 000 serait la pire façon de l'apprendre.
    expect(resume.disponible).toBe(38000);
  });

  test('un litige plus gros que le solde ne rend pas un disponible négatif', async () => {
    // Possible après un virement obtenu avant l'ouverture du litige.
    grandLivre(5000, { gele: 29000 });

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.disponible).toBe(0);
    expect(resume.versementPossible).toBe(false);
    // Le solde réel, lui, reste visible : le masquer empêcherait le vendeur de
    // comprendre son relevé.
    expect(resume.solde).toBe(5000);
  });

  test('sans litige, le disponible est le solde entier', async () => {
    grandLivre(50000);

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.disponible).toBe(50000);
    expect(resume.gele).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LA DEMANDE DE VERSEMENT
// ════════════════════════════════════════════════════════════════════

describe('Demander un virement pendant un litige', () => {
  test('la part gelée ne peut pas être retirée', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(25000));
    grandLivre(25000, { gele: 20000 });

    await expect(
      VersementService.demander(VENDEUR, demandeValide),
    ).rejects.toThrow(/bloqués/i);

    expect(mockVersement.create).not.toHaveBeenCalled();
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('le message dit combien est bloqué, et pourquoi', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(25000));
    grandLivre(25000, { gele: 20000 });

    // « Votre solde disponible est de 0 FCFA » tout court laisserait le
    // vendeur croire à une panne : il a vendu, il a livré, et son écran lui
    // annonce zéro sans raison.
    await expect(VersementService.demander(VENDEUR, demandeValide))
      .rejects.toThrow(/20000 FCFA sont bloqués le temps qu’une demande de retour soit tranchée/);
  });

  test('ce qui dépasse le litige reste retirable', async () => {
    // LE POINT CENTRAL : le gel porte sur la commande contestée, pas sur le
    // portefeuille. Un vendeur à 400 000 FCFA dont un client conteste 5 000
    // doit pouvoir retirer les 395 000 autres.
    mockUtilisateur.findByPk.mockResolvedValue(compte(400000));
    grandLivre(400000, { gele: 5000 });

    await expect(
      VersementService.demander(VENDEUR, { ...demandeValide, montant: 395000 }),
    ).resolves.toMatchObject({ montant: 395000 });
  });

  test('un franc de trop est refusé', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(400000));
    grandLivre(400000, { gele: 5000 });

    await expect(
      VersementService.demander(VENDEUR, { ...demandeValide, montant: 395001 }),
    ).rejects.toThrow(/bloqués/i);
  });

  test('le gel est relu DANS la transaction, pas avant', async () => {
    // L'écran peut avoir été chargé avant l'ouverture du litige : c'est ce
    // contrôle-ci, le dernier avant l'argent, qui doit trancher.
    mockUtilisateur.findByPk.mockResolvedValue(compte(25000));
    grandLivre(25000, { gele: 20000 });

    await expect(VersementService.demander(VENDEUR, demandeValide)).rejects.toThrow();

    const appelGel = mockMouvement.sum.mock.calls.find(
      ([, options]) => options?.where?.type === 'vente' && options?.where?.commandeId,
    );
    expect(appelGel).toBeDefined();
    expect(appelGel[1].transaction).toBeDefined();
  });

  test('sans litige, la demande passe comme avant', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(25000));
    grandLivre(25000);

    await expect(
      VersementService.demander(VENDEUR, demandeValide),
    ).resolves.toMatchObject({ montant: 20000 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE DÉTAIL DU GEL
// ════════════════════════════════════════════════════════════════════
//
// Un montant bloqué sans rien d'autre laisse le vendeur devant un chiffre
// qu'il ne peut ni vérifier ni faire avancer. Avec la référence, il sait quel
// client rappeler et quoi répondre à l'administration qui doit trancher.

describe('Quelles commandes sont gelées', () => {
  /** Une demande de retour en attente sur une commande de ce vendeur. */
  function demandeEnAttente(commandeId, reference) {
    return {
      id: `d-${commandeId}`,
      commandeId,
      raison: 'Article abîmé',
      createdAt: new Date('2026-12-20T10:00:00Z'),
      commande: { id: commandeId, referenceCommande: reference },
    };
  }

  test('rend la référence et le montant réellement en jeu', async () => {
    mockDemandeRetour.findAll.mockResolvedValue([
      demandeEnAttente('cmd-1', 'SB-0001'),
    ]);
    mockMouvement.findAll = jest.fn(async () => [
      { commandeId: 'cmd-1', type: 'vente', montant: 29000 },
    ]);

    const gelees = await PortefeuilleService.commandesGelees(VENDEUR);

    // 29 000 et non le total payé par l'acheteur : la commission n'a jamais
    // été au vendeur, il ne la perdrait pas.
    expect(gelees).toEqual([{
      commandeId: 'cmd-1',
      reference: 'SB-0001',
      montant: 29000,
      demandeeLe: new Date('2026-12-20T10:00:00Z'),
    }]);
  });

  test('ne regarde que les demandes en attente, et que ce vendeur', async () => {
    mockDemandeRetour.findAll.mockResolvedValue([]);

    await PortefeuilleService.commandesGelees(VENDEUR);

    const [options] = mockDemandeRetour.findAll.mock.calls[0];
    expect(options.where).toEqual({ statut: 'en_attente' });
    // `required: true` : une jointure externe ramènerait les litiges de
    // toute la place.
    expect(options.include[0]).toMatchObject({
      required: true, where: { vendeurId: VENDEUR },
    });
  });

  test('une commande déjà remboursée n’est plus gelée', async () => {
    // La demande peut traîner en « en_attente » après un remboursement passé
    // par un autre chemin. L'argent, lui, est parti : le geler une seconde
    // fois le bloquerait deux fois.
    mockDemandeRetour.findAll.mockResolvedValue([
      demandeEnAttente('cmd-1', 'SB-0001'),
      demandeEnAttente('cmd-2', 'SB-0002'),
    ]);
    mockMouvement.findAll = jest.fn(async () => [
      { commandeId: 'cmd-1', type: 'vente', montant: 29000 },
      { commandeId: 'cmd-1', type: 'remboursement', montant: -29000 },
      { commandeId: 'cmd-2', type: 'vente', montant: 12000 },
    ]);

    const gelees = await PortefeuilleService.commandesGelees(VENDEUR);

    expect(gelees.map((g) => g.commandeId)).toEqual(['cmd-2']);
  });

  test('une commande payée en main propre n’est pas gelée', async () => {
    // Aucune ligne `vente` : la plateforme n'a jamais rien versé, il n'y a
    // rien à bloquer.
    mockDemandeRetour.findAll.mockResolvedValue([
      demandeEnAttente('cmd-1', 'SB-0001'),
    ]);
    mockMouvement.findAll = jest.fn(async () => []);

    expect(await PortefeuilleService.commandesGelees(VENDEUR)).toEqual([]);
  });

  test('sans litige, aucune requête sur le grand livre', async () => {
    mockDemandeRetour.findAll.mockResolvedValue([]);
    mockMouvement.findAll = jest.fn(async () => []);

    expect(await PortefeuilleService.commandesGelees(VENDEUR)).toEqual([]);
    expect(mockMouvement.findAll).not.toHaveBeenCalled();
  });

  test('le résumé du portefeuille porte le détail', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(400000));
    grandLivre(400000, { gele: 5000 });
    mockDemandeRetour.findAll.mockResolvedValue([
      demandeEnAttente('cmd-1', 'SB-0001'),
    ]);
    mockMouvement.findAll = jest.fn(async () => [
      { commandeId: 'cmd-1', type: 'vente', montant: 5000 },
    ]);

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.gele).toBe(5000);
    expect(resume.commandesGelees).toHaveLength(1);
    expect(resume.commandesGelees[0].reference).toBe('SB-0001');
  });
});
