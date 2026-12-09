/**
 * Le service de facturation : numérotation, instantané, autorisations.
 *
 * Trois propriétés tiennent la valeur d'une facture, et chacune a son bloc
 * ici :
 *
 *   1. **La suite des numéros n'a ni trou ni doublon.** C'est ce qu'un
 *      contrôle regarde en premier, et c'est la seule raison du compteur
 *      maison plutôt qu'une séquence PostgreSQL.
 *   2. **Le document est figé.** Il se reconstruit depuis son instantané, et
 *      de lui seul — renommer un produit ne réécrit pas une facture passée.
 *   3. **Il ne se lit pas sans y avoir droit.** La pièce porte le nom, le
 *      téléphone et l'adresse du client.
 */

const mockQuery = jest.fn();
const mockFactureFindOne = jest.fn();
const mockFactureCreate = jest.fn();
const mockCommandeFindByPk = jest.fn();
const mockBoutiqueFindOne = jest.fn();

jest.mock('../../src/config/db', () => ({
  query: (...a) => mockQuery(...a),
  define: jest.fn(() => ({})),
  transaction: jest.fn(),
}));
jest.mock('../../src/models', () => ({
  Facture: {
    findOne: (...a) => mockFactureFindOne(...a),
    create: (...a) => mockFactureCreate(...a),
  },
  Commande: { findByPk: (...a) => mockCommandeFindByPk(...a) },
  LigneCommande: {},
  Boutique: { findOne: (...a) => mockBoutiqueFindOne(...a) },
  Utilisateur: { findByPk: jest.fn(async () => null) },
}));
jest.mock('../../src/services/stockage/r2.service', () => ({
  priveConfigure: jest.fn(() => false),
  envoyer: jest.fn(async () => 'cle'),
}));
jest.mock('../../src/services/stockage/upload.service', () => ({
  urlLecture: jest.fn(async () => null),
}));

const FactureService = require('../../src/services/facture/facture.service');
const { trigramme, construireDonnees, allouerNumero } = FactureService;

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue([{ dernier: 42 }]);
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Le préfixe tiré du nom de la boutique', () => {
  test('garde deux mots, sans accent ni ponctuation', () => {
    expect(trigramme({ nom: 'Chez Awa Couture' })).toBe('CHEZ-AWA');
    expect(trigramme({ slug: 'mode-dakar-élégance' })).toBe('MODE-DAKAR');
    expect(trigramme({ nom: "L'Atelier & Co" })).toBe('L-ATELIER');
  });

  test('ne rend jamais une chaîne vide', () => {
    // Un numéro de facture sans partie boutique resterait valide pour la base
    // (l'unicité tient) mais illisible pour l'humain qui le recopie.
    expect(trigramme({})).toBe('BOUTIQUE');
    expect(trigramme({ nom: '   ' })).toBe('BOUTIQUE');
    expect(trigramme({ nom: '???' })).toBe('BOUTIQUE');
  });
});

describe('L\'allocation d\'un numéro', () => {
  test('tient en un seul ordre SQL, incrément et lecture compris', async () => {
    // Deux ordres (lire puis écrire) laisseraient deux paiements simultanés
    // réclamer le même numéro ; l'unicité en ferait échouer un, c'est-à-dire
    // qu'elle ferait échouer un ENCAISSEMENT.
    await allouerNumero({ vendeurId: 'v-1', nom: 'Chez Awa' }, 'FAC', 'T');
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, options] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO compteur_facture/);
    expect(sql).toMatch(/ON CONFLICT \(vendeur_id, annee\)/);
    expect(sql).toMatch(/RETURNING dernier/);
    // Et dans la transaction du paiement : une transaction annulée rend son
    // numéro, donc la suite reste sans trou.
    expect(options.transaction).toBe('T');
  });

  test('compose un numéro lisible et classable', async () => {
    const annee = new Date().getUTCFullYear();
    const numero = await allouerNumero({ vendeurId: 'v-1', nom: 'Chez Awa' }, 'FAC', null);
    expect(numero).toBe(`FAC-CHEZ-AWA-${annee}-0042`);
  });

  test('porte le préfixe REC pour un reçu', async () => {
    const numero = await allouerNumero({ vendeurId: 'v-1', nom: 'Chez Awa' }, 'REC', null);
    expect(numero.startsWith('REC-')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

/** Une commande payée, telle que la base la rend. */
function commande(extra = {}) {
  return {
    id: 'cmd-1',
    referenceCommande: 'CMD-2026-CAXV47',
    createdAt: '2026-12-07T09:14:00.000Z',
    vendeurId: 'v-1',
    acheteurId: 'a-1',
    statut: 'payee',
    statutPaiement: 'paye',
    modePaiement: 'en_ligne',
    modeLivraison: 'livraison',
    montantProduits: '52000.00',
    fraisLivraison: '2000.00',
    montantTotal: '54000.00',
    adresseLivraison: 'Cité Keur Gorgui',
    numeroTelephone: '+221 70 987 65 43',
    clientNom: 'NDIAYE',
    clientPrenom: 'Moussa',
    clientEmail: null,
    lignes: [
      { nomProduit: 'Bazin riche', options: 'Taille L', quantite: 1, prixUnitaire: '45000.00', sousTotal: '45000.00' },
      { nomProduit: 'Foulard', options: null, quantite: 2, prixUnitaire: '3500.00', sousTotal: '7000.00' },
    ],
    ...extra,
  };
}

const boutique = (extra = {}) => ({
  vendeurId: 'v-1', nom: 'Chez Awa Couture', slug: 'chez-awa', localisation: 'Rue 10',
  ville: 'Dakar', telephone: '+221 77 123 45 67', logo: null, ninea: null,
  registreCommerce: null, ...extra,
});

describe('L\'instantané', () => {
  test('porte tout ce qu\'il faut pour refaire le PDF sans relire la base', () => {
    const d = construireDonnees({
      commande: commande(), boutique: boutique(), vendeur: { prenom: 'Awa', nom: 'DIOP', email: 'a@b.sn' },
      acheteur: null, numero: 'REC-CHEZ-AWA-2026-0042', type: 'recu',
    });
    expect(d.numero).toBe('REC-CHEZ-AWA-2026-0042');
    expect(d.commande.reference).toBe('CMD-2026-CAXV47');
    expect(d.vendeur.boutique).toBe('Chez Awa Couture');
    expect(d.vendeur.responsable).toBe('Awa DIOP');
    expect(d.client.nom).toBe('Moussa NDIAYE');
    expect(d.lignes).toHaveLength(2);
    expect(d.lignes[0]).toMatchObject({ nom: 'Bazin riche', qte: 1, pu: 45000, montant: 45000 });
    expect(d.total).toBe(54000);
    expect(d.sousTotal).toBe(52000);
    expect(d.fraisLivraison).toBe(2000);
  });

  test('convertit les montants DECIMAL en nombres, une bonne fois', () => {
    // Sequelize rend les DECIMAL en chaînes (« 54000.00 »). Les laisser
    // telles quelles ferait additionner « 52000.00 » et « 2000.00 » en
    // « 52000.002000.00 » le jour où quelqu'un y touche.
    const d = construireDonnees({
      commande: commande(), boutique: boutique(), vendeur: {}, acheteur: null,
      numero: 'N', type: 'recu',
    });
    expect(typeof d.total).toBe('number');
    expect(typeof d.lignes[0].pu).toBe('number');
  });

  test('ne met dans le QR qu\'une adresse publique et permanente', () => {
    // Pas un lien de suivi : c'est un jeton au porteur qui expire en quinze
    // jours. Imprimé dans un document définitif, il n'ouvrirait plus rien, et
    // entre-temps quiconque voit la facture verrait la commande.
    const d = construireDonnees({
      commande: commande(), boutique: boutique(), vendeur: {}, acheteur: null,
      numero: 'N', type: 'recu',
    });
    expect(d.qr.url).toMatch(/\/b\/chez-awa$/);
    expect(d.qr.url).not.toMatch(/suivi|token|jeton/i);
  });

  test('se passe de QR quand la boutique n\'a pas d\'adresse publique', () => {
    const d = construireDonnees({
      commande: commande(), boutique: boutique({ slug: null }), vendeur: {},
      acheteur: null, numero: 'N', type: 'recu',
    });
    expect(d.qr).toBeNull();
  });

  test('nomme le client d\'une commande sans compte par ses coordonnées', () => {
    const d = construireDonnees({
      commande: commande({ acheteurId: null }), boutique: boutique(), vendeur: {},
      acheteur: null, numero: 'N', type: 'recu',
    });
    expect(d.client.nom).toBe('Moussa NDIAYE');
    expect(d.client.telephone).toBe('+221 70 987 65 43');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('L\'émission', () => {
  test('rend la facture existante sans en créer une seconde', async () => {
    // Un webhook rejoué, ou deux confirmations simultanées, ne doivent pas
    // produire deux pièces pour la même vente — ni consommer deux numéros.
    const deja = { id: 'f-1', numero: 'REC-X-2026-0001' };
    mockFactureFindOne.mockResolvedValue(deja);
    const rendue = await FactureService.emettre('cmd-1', 'T');
    expect(rendue).toBe(deja);
    expect(mockFactureCreate).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('n\'émet rien pour une commande non payée', async () => {
    mockFactureFindOne.mockResolvedValue(null);
    mockCommandeFindByPk.mockResolvedValue(commande({ statutPaiement: 'non_paye' }));
    expect(await FactureService.emettre('cmd-1', 'T')).toBeNull();
    expect(mockFactureCreate).not.toHaveBeenCalled();
  });

  test('n\'émet rien pour un paiement arrivé sur une commande annulée', async () => {
    // Il sera remboursé : il n'y a pas de vente à facturer, et émettre
    // obligerait à produire aussitôt l'avoir qui l'annule.
    mockFactureFindOne.mockResolvedValue(null);
    mockCommandeFindByPk.mockResolvedValue(commande({ statut: 'annulee' }));
    expect(await FactureService.emettre('cmd-1', 'T')).toBeNull();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('intitule « reçu » sans NINEA et « facture » avec', async () => {
    mockFactureFindOne.mockResolvedValue(null);
    mockCommandeFindByPk.mockResolvedValue(commande());
    mockFactureCreate.mockImplementation(async (valeurs) => valeurs);

    mockBoutiqueFindOne.mockResolvedValue(boutique({ ninea: null }));
    const recu = await FactureService.emettre('cmd-1', 'T');
    expect(recu.donnees.type).toBe('recu');
    expect(recu.numero.startsWith('REC-')).toBe(true);

    mockBoutiqueFindOne.mockResolvedValue(boutique({ ninea: '0054789123' }));
    const facture = await FactureService.emettre('cmd-1', 'T');
    expect(facture.donnees.type).toBe('facture');
    expect(facture.numero.startsWith('FAC-')).toBe(true);
  });

  test('crée la ligne sans fichier : le PDF vient après le commit', async () => {
    // Rendre le PDF dans la transaction ferait annuler un encaissement réel
    // parce qu'une écriture de fichier a échoué.
    mockFactureFindOne.mockResolvedValue(null);
    mockCommandeFindByPk.mockResolvedValue(commande());
    mockBoutiqueFindOne.mockResolvedValue(boutique());
    mockFactureCreate.mockImplementation(async (valeurs) => valeurs);
    const f = await FactureService.emettre('cmd-1', 'T');
    expect(f.fichier).toBeNull();
    expect(f.empreinte).toBeNull();
    expect(f.commandeId).toBe('cmd-1');
    expect(f.montantTotal).toBe(54000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('L\'accès à une facture', () => {
  const facture = { commandeId: 'cmd-1', vendeurId: 'v-1', acheteurId: 'a-1' };
  const refuse = (demandeur) => expect(
    () => FactureService._verifierAcces(facture, demandeur),
  ).toThrow();

  test('est ouvert au vendeur émetteur, à l\'acheteur et à l\'administrateur', () => {
    expect(() => FactureService._verifierAcces(facture, { id: 'v-1' })).not.toThrow();
    expect(() => FactureService._verifierAcces(facture, { id: 'a-1' })).not.toThrow();
    expect(() => FactureService._verifierAcces(facture, { role: 'admin' })).not.toThrow();
  });

  test('est refusé à tout autre compte', () => {
    refuse({ id: 'autre' });
    refuse({ id: null });
    refuse({});
    refuse(undefined);
  });

  test('ne s\'ouvre pas sur un identifiant de commande seul', () => {
    // La vitrine passe `accesVitrine` APRÈS avoir vérifié référence ET
    // téléphone. Le porter sur une autre commande ne doit rien ouvrir.
    expect(() => FactureService._verifierAcces(facture, { accesVitrine: 'cmd-1' })).not.toThrow();
    refuse({ accesVitrine: 'cmd-2' });
  });

  test('ne confond pas un acheteur absent avec n\'importe qui', () => {
    // Commande sans compte : `acheteurId` est nul. Un demandeur sans id ne
    // doit pas « correspondre » à ce nul.
    const sansCompte = { commandeId: 'cmd-9', vendeurId: 'v-1', acheteurId: null };
    expect(() => FactureService._verifierAcces(sansCompte, { id: undefined })).toThrow();
    expect(() => FactureService._verifierAcces(sansCompte, { id: null })).toThrow();
  });
});
