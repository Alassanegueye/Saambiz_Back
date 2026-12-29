/**
 * Le portefeuille vendeur : ce que la plateforme doit, et à qui.
 *
 * ── CE QUE CES TESTS DÉFENDENT ──
 *
 * De l'argent réel. Les trois façons de se tromper ici ne produisent pas un
 * écran de travers, elles produisent un virement faux :
 *
 *  1. **créditer une vente payée en espèces.** Le vendeur a déjà l'argent en
 *     main ; le créditer en plus, c'est le payer deux fois. C'est la condition
 *     qu'on oublie, parce qu'elle ne saute pas aux yeux ;
 *  2. **créditer deux fois la même commande.** Une requête rejouée, un statut
 *     repassé à « livrée », deux instances du serveur ;
 *  3. **débiter un virement sans le rendre quand il est refusé.** Le vendeur
 *     est amputé d'une somme qu'il n'a jamais reçue, et le solde reste
 *     cohérent avec lui-même — donc l'erreur ne se voit pas.
 */

const mockMouvement = {
  create: jest.fn(),
  sum: jest.fn(async () => 0),
  findAndCountAll: jest.fn(async () => ({ rows: [], count: 0 })),
};
const mockVersement = {
  create: jest.fn(),
  findOne: jest.fn(async () => null),
  findByPk: jest.fn(),
  findAndCountAll: jest.fn(async () => ({ rows: [], count: 0 })),
  count: jest.fn(async () => 0),
};
const mockCommande = { findAll: jest.fn(async () => []), sum: jest.fn(async () => 0) };
const mockUtilisateur = { findByPk: jest.fn(), update: jest.fn(async () => [1]) };
const mockDemandeRetour = { findAll: jest.fn(async () => []) };
const mockCommission = jest.fn(async () => 0);
const mockCreerNotification = jest.fn(async () => ({}));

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
  getCommissionPourcentage: (...a) => mockCommission(...a),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: (...a) => mockCreerNotification(...a),
}));
jest.mock('../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const PortefeuilleService = require('../../src/services/portefeuille/portefeuille.service');
const VersementService = require('../../src/services/portefeuille/versement.service');
// Le logger est déjà remplacé ci-dessus : on récupère ici le faux, pour lire
// ce que le service a écrit dans les journaux du serveur.
const logger = require('../../src/utils/logger');

const VENDEUR = 'vendeur-1';

/** Une commande livrée, payée en ligne : le cas qui doit créditer. */
const commande = (extra = {}) => ({
  id: 'cmd-1',
  // Le champ s'appelle `referenceCommande` — vérifié contre le modèle, parce
  // qu'un `reference` inexistant donnerait un historique rempli d'UUID.
  referenceCommande: 'SB-2026-0142',
  vendeurId: VENDEUR,
  montantProduits: 25000,
  fraisLivraison: 2000,
  montantTotal: 27000,
  modePaiement: 'en_ligne',
  statutPaiement: 'paye',
  statut: 'livree',
  ...extra,
});

/** Le compte du vendeur, tel que la base le rend sous verrou. */
const compte = (solde = 0) => ({
  id: VENDEUR,
  soldeDisponible: solde,
  save: jest.fn(async function sauver() { return this; }),
});

/**
 * Fait répondre le grand livre comme PostgreSQL le ferait.
 *
 * `sum` est appelé pour trois questions différentes sur la même table, et
 * elles ne se distinguent que par leur clause : le SOLDE entier (sans `type`),
 * le TOTAL VERSÉ (`type: 'versement'`), et la PART GELÉE par un arbitrage de
 * retour (`type: 'vente'` restreint à des commandes contestées). Un
 * `mockResolvedValue` unique rendrait la même somme aux trois — et ferait,
 * par exemple, geler l'intégralité du solde.
 */
function grandLivre(solde, { gele = 0, verse = 0 } = {}) {
  mockMouvement.sum.mockImplementation(async (champ, options) => {
    const where = options?.where || {};
    if (where.type === 'versement') return verse;
    if (where.type === 'vente' && where.commandeId) return gele;
    return solde;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockMouvement.sum.mockResolvedValue(0);
  mockMouvement.create.mockImplementation(async (valeurs) => ({ id: 'mvt-1', ...valeurs }));
  mockCommande.findAll.mockResolvedValue([]);
  mockCommande.sum.mockResolvedValue(0);
  mockVersement.findOne.mockResolvedValue(null);
  mockUtilisateur.findByPk.mockResolvedValue(compte(0));
  mockCommission.mockResolvedValue(0);
});

// ─────────────────────────────────────────────────────────────────────────────
//  Ce qui est dû
// ─────────────────────────────────────────────────────────────────────────────

describe('Ce que la plateforme doit', () => {
  test('une commande livrée et payée en ligne est due', () => {
    expect(PortefeuilleService.estDue(commande())).toBe(true);
  });

  test('une commande payée À LA LIVRAISON n’est jamais due', () => {
    // LE test de ce fichier. Le vendeur a encaissé lui-même : la plateforme
    // n'a jamais touché cet argent et ne lui doit rien. Créditer ici revient à
    // payer deux fois chaque vente en espèces.
    expect(PortefeuilleService.estDue(commande({ modePaiement: 'a_la_livraison' }))).toBe(false);
  });

  test('une commande pas encore livrée n’est pas due', () => {
    // Avant la livraison, la vente peut encore être annulée et remboursée.
    // Verser avant, c'est réclamer après.
    for (const statut of ['payee', 'confirmee', 'en_preparation', 'prete', 'en_livraison']) {
      expect(PortefeuilleService.estDue(commande({ statut }))).toBe(false);
    }
  });

  test('une commande non encaissée n’est pas due', () => {
    expect(PortefeuilleService.estDue(commande({ statutPaiement: 'non_paye' }))).toBe(false);
    expect(PortefeuilleService.estDue(commande({ statutPaiement: 'rembourse' }))).toBe(false);
  });

  test('une commande annulée ou rejetée n’est pas due', () => {
    expect(PortefeuilleService.estDue(commande({ statut: 'annulee' }))).toBe(false);
    expect(PortefeuilleService.estDue(commande({ statut: 'rejetee' }))).toBe(false);
  });
});

describe('Le montant dû', () => {
  test('rend les frais de livraison ENTIERS au vendeur', async () => {
    // C'est lui qui fixe son tarif et lui qui paie le livreur : les frais lui
    // reviennent, et la commission ne porte jamais dessus.
    mockCommission.mockResolvedValue(0);
    await expect(PortefeuilleService.montantDu(commande())).resolves.toBe(27000);
  });

  test('retient la commission sur les produits seulement', async () => {
    mockCommission.mockResolvedValue(10);
    // 25 000 de produits − 10 % = 22 500, plus 2 000 de livraison intacts.
    await expect(PortefeuilleService.montantDu(commande())).resolves.toBe(24500);
  });

  test('ne retient rien par défaut : SaamBiz vit de l’abonnement', async () => {
    mockCommission.mockResolvedValue(0);
    const du = await PortefeuilleService.montantDu(commande({ fraisLivraison: 0, montantTotal: 25000 }));
    expect(du).toBe(25000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Le grand livre
// ─────────────────────────────────────────────────────────────────────────────

describe('L’écriture au grand livre', () => {
  test('crédite une vente et met la copie de lecture à jour', async () => {
    const utilisateur = compte(0);
    mockUtilisateur.findByPk.mockResolvedValue(utilisateur);

    await PortefeuilleService.crediterVente(commande());

    const ecrit = mockMouvement.create.mock.calls[0][0];
    expect(ecrit).toMatchObject({
      vendeurId: VENDEUR, type: 'vente', montant: 27000, commandeId: 'cmd-1', soldeApres: 27000,
    });
    expect(ecrit.libelle).toContain('SB-2026-0142');
    // La copie de lecture suit dans la MÊME transaction.
    expect(utilisateur.soldeDisponible).toBe(27000);
    expect(utilisateur.save).toHaveBeenCalled();
  });

  test('le solde après un mouvement part du total du grand livre', async () => {
    mockMouvement.sum.mockResolvedValue(13000);
    const utilisateur = compte(13000);
    mockUtilisateur.findByPk.mockResolvedValue(utilisateur);

    await PortefeuilleService.crediterVente(commande());

    expect(mockMouvement.create.mock.calls[0][0].soldeApres).toBe(40000);
  });

  test('un second crédit de la même commande ne passe pas', async () => {
    // L'index unique du grand livre refuse la ligne. Ce n'est pas une panne,
    // c'est la garantie : l'appel rend `null` au lieu d'échouer, et un
    // rejeu reste sans effet.
    const erreur = new Error('duplicate key');
    erreur.name = 'SequelizeUniqueConstraintError';
    mockMouvement.create.mockRejectedValueOnce(erreur);
    const utilisateur = compte(0);
    mockUtilisateur.findByPk.mockResolvedValue(utilisateur);

    await expect(PortefeuilleService.crediterVente(commande())).resolves.toBeNull();
    // Et surtout : la copie de lecture n'a PAS bougé.
    expect(utilisateur.save).not.toHaveBeenCalled();
  });

  test('une vraie panne de base remonte, elle', async () => {
    mockMouvement.create.mockRejectedValueOnce(new Error('connexion perdue'));
    await expect(PortefeuilleService.crediterVente(commande())).rejects.toThrow('connexion perdue');
  });

  test('ne crédite pas une commande qui n’est pas due', async () => {
    await expect(
      PortefeuilleService.crediterVente(commande({ modePaiement: 'a_la_livraison' })),
    ).resolves.toBeNull();
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('ne crédite pas un montant nul', async () => {
    const vide = commande({ montantProduits: 0, fraisLivraison: 0, montantTotal: 0 });
    await expect(PortefeuilleService.crediterVente(vide)).resolves.toBeNull();
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('le verrou porte sur le compte, pour sérialiser les mouvements', async () => {
    await PortefeuilleService.crediterVente(commande());
    expect(mockUtilisateur.findByPk).toHaveBeenCalledWith(
      VENDEUR,
      expect.objectContaining({ lock: 'UPDATE' }),
    );
  });
});

describe('Le rattrapage', () => {
  test('crédite les commandes livrées qui ne l’avaient pas été', async () => {
    // Le filet : un serveur redémarré au mauvais moment, un statut changé par
    // un script, et la commande serait livrée sans que l'argent suive.
    mockCommande.findAll.mockResolvedValue([commande(), commande({ id: 'cmd-2' })]);
    mockUtilisateur.findByPk.mockResolvedValue(compte(0));

    await expect(PortefeuilleService.rattraper(VENDEUR)).resolves.toBe(2);
    expect(mockMouvement.create).toHaveBeenCalledTimes(2);
  });

  test('ne cherche QUE les commandes livrées, payées et en ligne', async () => {
    await PortefeuilleService.rattraper(VENDEUR);
    const { where } = mockCommande.findAll.mock.calls[0][0];
    expect(where.statut).toBe('livree');
    expect(where.statutPaiement).toBe('paye');
    expect(where.modePaiement).toBe('en_ligne');
    expect(where.vendeurId).toBe(VENDEUR);
  });

  test('est borné : une panne ne fait pas exploser la lecture', async () => {
    await PortefeuilleService.rattraper(VENDEUR);
    expect(mockCommande.findAll.mock.calls[0][0].limit).toBe(200);
  });

  test('ne trouve rien dans le cas courant, et n’écrit rien', async () => {
    await expect(PortefeuilleService.rattraper(VENDEUR)).resolves.toBe(0);
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });
});

describe('Le résumé', () => {
  test('sépare ce qui est versable de ce qui arrive', async () => {
    grandLivre(45000, { verse: -10000 });
    mockCommande.sum.mockResolvedValue(18000);

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.disponible).toBe(45000);
    // Encaissé mais pas encore livré : le vendeur le voit, sans pouvoir le
    // demander.
    expect(resume.enAttente).toBe(18000);
    // Les débits sont négatifs au grand livre ; le total versé est leur valeur
    // absolue — un « −10 000 FCFA versés » à l'écran serait absurde.
    expect(resume.totalVerse).toBe(10000);
    expect(resume.versementPossible).toBe(true);
  });

  test('« en attente » exclut les commandes terminées ou annulées', async () => {
    await PortefeuilleService.resume(VENDEUR);
    const { where } = mockCommande.sum.mock.calls[0][1];
    expect(where.statut[Object.getOwnPropertySymbols(where.statut)[0]])
      .toEqual(['livree', 'annulee', 'rejetee']);
  });

  test('un solde sous le minimum interdit la demande', async () => {
    grandLivre(500);
    const resume = await PortefeuilleService.resume(VENDEUR);
    expect(resume.disponible).toBe(500);
    expect(resume.versementPossible).toBe(false);
    // L'écran doit pouvoir DIRE pourquoi, pas seulement griser le bouton.
    expect(resume.montantMinimum).toBe(PortefeuilleService.MONTANT_MINIMUM);
  });

  test('une demande en cours interdit la suivante', async () => {
    grandLivre(90000);
    mockVersement.findOne.mockResolvedValue({
      id: 'v-1', montant: 50000, methode: 'wave', createdAt: new Date('2026-12-18'),
    });

    const resume = await PortefeuilleService.resume(VENDEUR);

    expect(resume.versementPossible).toBe(false);
    expect(resume.versementEnCours).toMatchObject({ id: 'v-1', montant: 50000 });
  });

  test('un portefeuille vide rend des zéros, pas des nuls', async () => {
    // `SUM()` de rien vaut NULL en SQL. Laissé tel quel, l'écran afficherait
    // « null FCFA ».
    mockMouvement.sum.mockResolvedValue(null);
    mockCommande.sum.mockResolvedValue(null);
    const resume = await PortefeuilleService.resume(VENDEUR);
    expect(resume).toMatchObject({ disponible: 0, enAttente: 0, totalVerse: 0 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Les demandes de versement
// ─────────────────────────────────────────────────────────────────────────────

describe('Demander un versement', () => {
  const demande = { montant: 25000, methode: 'wave', numero: '771234567' };

  beforeEach(() => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(45000));
    mockVersement.create.mockImplementation(async (v) => ({
      id: 'v-neuf', createdAt: new Date(), ...v,
    }));
  });

  test('réserve l’argent AUSSITÔT, par un débit au grand livre', async () => {
    // Sans cela, un vendeur à 45 000 pourrait demander trois fois 45 000 avant
    // que le premier virement ne parte.
    await VersementService.demander(VENDEUR, demande);

    const debit = mockMouvement.create.mock.calls[0][0];
    expect(debit.type).toBe('versement');
    expect(debit.montant).toBe(-25000);
    expect(debit.versementId).toBe('v-neuf');
  });

  test('refuse plus que le solde disponible', async () => {
    mockUtilisateur.findByPk.mockResolvedValue(compte(10000));
    await expect(
      VersementService.demander(VENDEUR, { ...demande, montant: 25000 }),
    ).rejects.toThrow(/solde disponible/i);
    expect(mockVersement.create).not.toHaveBeenCalled();
  });

  test('refuse sous le montant minimum', async () => {
    await expect(
      VersementService.demander(VENDEUR, { ...demande, montant: 100 }),
    ).rejects.toThrow(/minimum/i);
  });

  test('refuse une seconde demande tant que la première attend', async () => {
    mockVersement.findOne.mockResolvedValue({ id: 'v-1', statut: 'demande' });
    await expect(VersementService.demander(VENDEUR, demande)).rejects.toThrow(/déjà en cours/i);
  });

  test('vérifie le solde DANS la transaction qui écrit', async () => {
    // Vérifié avant, deux appuis à une seconde d'intervalle passeraient tous
    // les deux, et la plateforme devrait deux fois la même somme.
    await VersementService.demander(VENDEUR, demande);
    expect(mockUtilisateur.findByPk).toHaveBeenCalledWith(
      VENDEUR,
      expect.objectContaining({ lock: 'UPDATE', transaction: expect.anything() }),
    );
  });

  test('refuse un numéro invalide, et normalise un numéro valable', async () => {
    await expect(
      VersementService.demander(VENDEUR, { ...demande, numero: '123' }),
    ).rejects.toThrow();

    // Normalisé au format international, comme partout ailleurs dans le
    // projet : c'est ce numéro-là que l'administrateur recopiera dans Wave.
    await VersementService.demander(VENDEUR, { ...demande, numero: '77 123 45 67' });
    expect(mockVersement.create.mock.calls[0][0].numero).toBe('+221771234567');
  });

  test('refuse une méthode inconnue', async () => {
    await expect(
      VersementService.demander(VENDEUR, { ...demande, methode: 'virement_bancaire' }),
    ).rejects.toThrow(/Wave ou Orange Money/);
  });

  test('crédite d’abord ce qui aurait été oublié', async () => {
    // Un vendeur ne doit pas se voir refuser SON argent parce qu'une écriture
    // a manqué.
    mockCommande.findAll.mockResolvedValue([commande()]);
    await VersementService.demander(VENDEUR, demande);
    expect(mockCommande.findAll).toHaveBeenCalled();
  });
});

describe('Traiter une demande', () => {
  const ligne = (extra = {}) => ({
    id: 'v-1',
    vendeurId: VENDEUR,
    montant: 25000,
    methode: 'wave',
    numero: '771234567',
    statut: 'demande',
    createdAt: new Date(),
    save: jest.fn(async function sauver() { return this; }),
    ...extra,
  });

  test('marquée payée, rien ne revient au solde', async () => {
    const v = ligne();
    mockVersement.findByPk.mockResolvedValue(v);

    const resultat = await VersementService.traiter('v-1', 'admin-1', {
      statut: 'payee', reference: 'TX-99',
    });

    expect(resultat.statut).toBe('payee');
    expect(v.reference).toBe('TX-99');
    expect(v.traiteeParId).toBe('admin-1');
    expect(mockMouvement.create).not.toHaveBeenCalled();
  });

  test('REFUSÉE, l’argent revient au vendeur', async () => {
    // L'erreur la plus grave de cet écran, et la plus difficile à repérer :
    // le solde resterait cohérent avec lui-même, amputé d'une somme que le
    // vendeur n'a jamais reçue.
    const v = ligne();
    mockVersement.findByPk.mockResolvedValue(v);

    await VersementService.traiter('v-1', 'admin-1', {
      statut: 'rejetee', motifRejet: 'Numéro Wave inactif.',
    });

    const retour = mockMouvement.create.mock.calls[0][0];
    expect(retour.type).toBe('annulation_versement');
    expect(retour.montant).toBe(25000);
    expect(retour.versementId).toBe('v-1');
  });

  test('un refus sans motif est refusé', async () => {
    mockVersement.findByPk.mockResolvedValue(ligne());
    await expect(
      VersementService.traiter('v-1', 'admin-1', { statut: 'rejetee' }),
    ).rejects.toThrow(/motif/i);
  });

  test('une demande déjà traitée ne se retraite pas', async () => {
    // Deux administrateurs sur la même file, ou un double clic : sans ce
    // contrôle sous verrou, l'argent reviendrait deux fois.
    mockVersement.findByPk.mockResolvedValue(ligne({ statut: 'payee' }));
    await expect(
      VersementService.traiter('v-1', 'admin-1', { statut: 'rejetee', motifRejet: 'x' }),
    ).rejects.toThrow(/déjà été traitée/i);
  });

  test('un statut inattendu est refusé', async () => {
    await expect(
      VersementService.traiter('v-1', 'admin-1', { statut: 'demande' }),
    ).rejects.toThrow(/payee/);
  });

  test('le vendeur est prévenu dans les deux cas', async () => {
    mockVersement.findByPk.mockResolvedValue(ligne());
    await VersementService.traiter('v-1', 'admin-1', { statut: 'payee', reference: 'TX-1' });
    await new Promise((r) => setImmediate(r));

    const notif = mockCreerNotification.mock.calls[0][0];
    expect(notif.utilisateurId).toBe(VENDEUR);
    expect(notif.titre).toBe('Virement effectué');
    // Pour que toucher la notification ouvre le portefeuille.
    expect(notif.data.ecran).toBe('portefeuille');
  });

  test('une notification en panne n’annule pas un virement déjà fait', async () => {
    mockVersement.findByPk.mockResolvedValue(ligne());
    mockCreerNotification.mockRejectedValueOnce(new Error('FCM indisponible'));
    await expect(
      VersementService.traiter('v-1', 'admin-1', { statut: 'payee' }),
    ).resolves.toMatchObject({ statut: 'payee' });
  });

  // ─────────────────────────────────────────────────────────────────────
  //  LA TRACE DANS LES JOURNAUX DU SERVEUR
  //
  //  Décider d'envoyer de l'argent à un vendeur ne laissait, jusqu'ici, que
  //  la ligne HTTP « PATCH /versements/… → 200 » : ni montant, ni vendeur,
  //  ni administrateur, et pas même de quoi distinguer un paiement d'un
  //  refus. En cas de litige, il n'y avait rien à relire.
  //
  //  Ces trois tests gèlent ce qui doit rester lisible sur le serveur.
  // ─────────────────────────────────────────────────────────────────────

  test('un virement payé laisse sa trace, avec qui l’a validé et combien', async () => {
    mockVersement.findByPk.mockResolvedValue(ligne());

    await VersementService.traiter('v-1', 'admin-1', { statut: 'payee', reference: 'TX-99' });

    expect(logger.info).toHaveBeenCalledWith('action_sensible', expect.objectContaining({
      action: 'versement.paye',
      versementId: 'v-1',
      vendeurId: VENDEUR,
      adminId: 'admin-1',
      montant: 25000,
      methode: 'wave',
      // Le numéro du virement chez l'opérateur : la seule valeur qui relie
      // cette décision à un mouvement d'argent constatable hors de notre base.
      reference: 'TX-99',
    }));
  });

  test('un refus laisse sa trace, avec son motif', async () => {
    mockVersement.findByPk.mockResolvedValue(ligne());

    await VersementService.traiter('v-1', 'admin-1', {
      statut: 'rejetee', motifRejet: 'Numéro Wave inactif.',
    });

    expect(logger.info).toHaveBeenCalledWith('action_sensible', expect.objectContaining({
      action: 'versement.rejete',
      versementId: 'v-1',
      adminId: 'admin-1',
      motifRejet: 'Numéro Wave inactif.',
    }));
  });

  test('le numéro de téléphone du vendeur ne part pas dans les journaux', async () => {
    // Un journal de production se lit chez l'hébergeur et dans tout export
    // qui en sort. Il n'a pas à tenir l'annuaire des vendeurs : `vendeurId`
    // suffit à retrouver qui c'est, en base, quand on en a le droit.
    mockVersement.findByPk.mockResolvedValue(ligne());

    await VersementService.traiter('v-1', 'admin-1', { statut: 'payee' });

    const ecrit = JSON.stringify(logger.info.mock.calls);
    expect(ecrit).not.toContain('771234567');
  });
});

describe('La copie de lecture', () => {
  test('se recalcule depuis le grand livre, et rien d’autre', async () => {
    mockMouvement.sum.mockResolvedValue(32500.5);
    await expect(PortefeuilleService.recalculer(VENDEUR)).resolves.toBe(32500.5);
    expect(mockUtilisateur.update).toHaveBeenCalledWith(
      { soldeDisponible: 32500.5 },
      { where: { id: VENDEUR } },
    );
  });

  test('un grand livre vide donne zéro, pas null', async () => {
    mockMouvement.sum.mockResolvedValue(null);
    await expect(PortefeuilleService.recalculer(VENDEUR)).resolves.toBe(0);
  });
});
