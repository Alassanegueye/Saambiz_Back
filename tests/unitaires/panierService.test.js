/**
 * Le panier conservé sur le compte.
 *
 * Ce qui est vérifié ici tient en une phrase : **rejouer une synchronisation
 * ne doit rien changer**. C'est la propriété qui décide si la fonctionnalité
 * aide le client ou le trahit.
 *
 * Un téléphone renvoie son panier à chaque geste, et une connexion se rejoue
 * — reconnexion automatique, jeton renouvelé, application relancée. Si le
 * rapprochement additionnait les quantités, un client qui se reconnecte trois
 * fois dans la journée trouverait six exemplaires de ce qu'il a ajouté une
 * fois. D'où le maximum, et d'où ces tests.
 */

jest.mock('../../src/config/db', () => ({
  define: jest.fn(() => ({})),
  transaction: jest.fn(async (fn) => fn({ LOCK: { UPDATE: 'UPDATE' } })),
  query: jest.fn(async () => [[], {}]),
  fn: jest.fn(), col: jest.fn(), where: jest.fn(),
}));
jest.mock('../../src/models', () => ({
  PanierLigne: {
    findAll: jest.fn(async () => []),
    destroy: jest.fn(async () => 0),
    bulkCreate: jest.fn(async () => []),
    sum: jest.fn(async () => 0),
  },
  Produit: { findAll: jest.fn(async () => []) },
  Boutique: { findAll: jest.fn(async () => []) },
  Utilisateur: { findAll: jest.fn(async () => []) },
  // Les frais de livraison du vendeur voyagent avec chaque ligne depuis que
  // chaque boutique fixe les siens.
  FraisLivraison: { findAll: jest.fn(async () => []) },
  // Stock par déclinaison : le panier interroge les variantes pour dire
  // « il n'en reste que 2 en XL » plutôt que le total du produit. Aucun
  // produit n'est décliné dans ces cas-là, d'où la liste vide.
  VarianteProduit: { findAll: jest.fn(async () => []) },
}));

const { Op } = require('sequelize');
const PanierService = require('../../src/services/panier/panier.service');
const { cleDe, normaliser, MAX_LIGNES } = PanierService;
const {
  PanierLigne, Produit, Boutique, Utilisateur, FraisLivraison,
} = require('../../src/models');

const UN = '11111111-1111-4111-8111-111111111111';
const DEUX = '22222222-2222-4222-8222-222222222222';

beforeEach(() => jest.clearAllMocks());

// ─────────────────────────────────────────────────────────────────────────────

describe('La clé d\'une ligne', () => {
  test('vaut le produit seul quand il n\'y a pas d\'options', () => {
    expect(cleDe(UN, {})).toBe(UN);
    expect(cleDe(UN, null)).toBe(UN);
  });

  test('range les options dans l\'ordre, toujours le même', () => {
    // Le téléphone et le serveur doivent produire la MÊME clé, sinon la
    // fusion voit deux lignes là où le client en voit une, et double sa
    // quantité à chaque connexion. L'ordre des options ne peut donc pas
    // dépendre de l'ordre d'insertion d'un objet JSON.
    const a = cleDe(UN, { Taille: 'XL', Parfum: 'Bissap' });
    const b = cleDe(UN, { Parfum: 'Bissap', Taille: 'XL' });
    expect(a).toBe(b);
    expect(a).toBe(`${UN}|Parfum=Bissap&Taille=XL`);
  });

  test('ignore une option vide, qui n\'est pas un choix', () => {
    expect(cleDe(UN, { Taille: '', Couleur: '   ' })).toBe(UN);
    expect(cleDe(UN, { Taille: null })).toBe(UN);
  });

  test('distingue deux variantes du même produit', () => {
    expect(cleDe(UN, { Taille: 'L' })).not.toBe(cleDe(UN, { Taille: 'XL' }));
  });
});

describe('La normalisation de ce que le téléphone envoie', () => {
  test('garde les lignes exploitables et jette les autres', () => {
    // Tolérante par choix : refuser le lot entier pour une ligne abîmée
    // ferait perdre au client TOUT son panier, pour une ligne.
    const lignes = normaliser([
      { produitId: UN, quantite: 2 },
      { produitId: 'pas-un-uuid', quantite: 1 },
      null,
      'texte',
      { quantite: 3 },
      { produitId: DEUX, quantite: 1 },
    ]);
    expect(lignes).toHaveLength(2);
    expect(lignes.map((l) => l.produitId)).toEqual([UN, DEUX]);
  });

  test('ramène une quantité absurde dans les clous', () => {
    const q = (v) => normaliser([{ produitId: UN, quantite: v }])[0].quantite;
    expect(q(0)).toBe(1);
    expect(q(-5)).toBe(1);
    expect(q(2.7)).toBe(2);
    expect(q('3')).toBe(3);
    expect(q('beaucoup')).toBe(1);
    expect(q(1e9)).toBe(999);
  });

  test('fond deux lignes de même clé en gardant la plus grande quantité', () => {
    // Et non la somme : un téléphone qui renvoie son panier deux fois dans le
    // même envoi ne doit pas doubler ce que le client a demandé.
    const lignes = normaliser([
      { produitId: UN, quantite: 2 },
      { produitId: UN, quantite: 3 },
    ]);
    expect(lignes).toHaveLength(1);
    expect(lignes[0].quantite).toBe(3);
  });

  test('plafonne le nombre de lignes', () => {
    const beaucoup = Array.from({ length: 300 }, (_, i) => ({
      produitId: UN, quantite: 1, options: { n: String(i) },
    }));
    expect(normaliser(beaucoup)).toHaveLength(MAX_LIGNES);
  });

  test('ne se laisse pas donner autre chose qu\'une liste', () => {
    expect(normaliser(null)).toEqual([]);
    expect(normaliser({ produitId: UN })).toEqual([]);
    expect(normaliser('items')).toEqual([]);
  });

  test('borne la longueur des options', () => {
    const [ligne] = normaliser([{
      produitId: UN, quantite: 1, options: { ['k'.repeat(200)]: 'v'.repeat(400) },
    }]);
    const [cle, valeur] = Object.entries(ligne.options)[0];
    expect(cle.length).toBe(60);
    expect(valeur.length).toBe(120);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('L\'empreinte d\'un panier', () => {
  const ligne = (cle, quantite) => ({ cle, quantite });

  test('ne dépend pas de l\'ordre des lignes', () => {
    const a = PanierService.signature([ligne('a', 1), ligne('b', 2)]);
    const b = PanierService.signature([ligne('b', 2), ligne('a', 1)]);
    expect(a).toBe(b);
  });

  test('change dès qu\'une quantité change', () => {
    const a = PanierService.signature([ligne('a', 1)]);
    const b = PanierService.signature([ligne('a', 2)]);
    expect(a).not.toBe(b);
  });

  test('change dès qu\'une ligne s\'ajoute', () => {
    const a = PanierService.signature([ligne('a', 1)]);
    const b = PanierService.signature([ligne('a', 1), ligne('b', 1)]);
    expect(a).not.toBe(b);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

/** Un produit en vente, tel que la base le rend. */
const produit = (extra = {}) => ({
  id: UN, nom: 'Sandales en cuir', prix: '15000.00', prix_promo: null,
  image: 'photo.jpg', quantite: 8, disponible: true, statut: 'approuve',
  vendeurId: 'v-1', ...extra,
});

describe('La lecture du panier', () => {
  const brancher = (lignes, produits, boutiques = [], vendeurs = [], frais = []) => {
    PanierLigne.findAll.mockResolvedValue(lignes);
    Produit.findAll.mockResolvedValue(produits);
    Boutique.findAll.mockResolvedValue(boutiques);
    Utilisateur.findAll.mockResolvedValue(vendeurs);
    FraisLivraison.findAll.mockResolvedValue(frais);
  };

  test('rend le prix ACTUEL du produit, pas celui de l\'ajout', async () => {
    // Un panier n'est pas une commande : le prix n'y est pas figé. Le figer
    // ferait découvrir l'écart à la caisse, ce qui est la pire façon de
    // l'apprendre.
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 2 }],
      [produit({ prix: '18000.00' })],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.items[0].prix).toBe(18000);
    expect(panier.total).toBe(36000);
  });

  test('applique la promotion quand il y en a une', async () => {
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
      [produit({ prix: '20000.00', prix_promo: '12000.00' })],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.items[0].prix).toBe(12000);
    expect(panier.items[0].prixBarre).toBe(20000);
  });

  test('rabote la quantité au stock, sans supprimer la ligne', async () => {
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 10 }],
      [produit({ quantite: 3 })],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.items[0].quantite).toBe(3);
    // La demande d'origine est conservée : l'écran peut dire « il n'en reste
    // que 3 » au lieu de changer le chiffre sans explication.
    expect(panier.items[0].quantiteDemandee).toBe(10);
  });

  test('sort les lignes inachetables, avec leur motif', async () => {
    const cas = [
      [[], 'retire'],
      [[produit({ statut: 'rejete' })], 'retire'],
      [[produit({ disponible: false })], 'indisponible'],
      [[produit({ quantite: 0 })], 'rupture'],
    ];
    for (const [produits, motif] of cas) {
      brancher(
        [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
        produits,
        [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
        [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
      );
      const panier = await PanierService.lire('a-1');
      expect(panier.items).toHaveLength(0);
      expect(panier.indisponibles[0].motif).toBe(motif);
    }
  });

  test('sort les lignes d\'une boutique fermée', async () => {
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
      [produit()],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'suspendu' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.indisponibles[0].motif).toBe('boutique_fermee');
  });

  test('sort les lignes d\'un vendeur dont le compte est parti', async () => {
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
      [produit()],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: true }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.indisponibles[0].motif).toBe('boutique_fermee');
  });

  test('porte les frais de livraison du vendeur, pour que le téléphone ne les devine pas', async () => {
    // Le panier affichait « hors frais de livraison » et le client
    // découvrait le supplément à la validation. Chaque boutique fixe
    // désormais le sien : l'application n'a aucun moyen de le calculer.
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
      [produit()],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
      [{ vendeurId: 'v-1', montant: '2500' }],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.items[0].fraisLivraison).toBe(2500);
  });

  test('rend `null` — et non 0 — quand le vendeur n\'a pas fixé de tarif', async () => {
    // La nuance compte à l'affichage : `0` est une livraison offerte,
    // l'absence de tarif est une livraison à convenir avec le vendeur.
    brancher(
      [{ cle: UN, produitId: UN, options: {}, quantite: 1 }],
      [produit()],
      [{ vendeurId: 'v-1', nom: 'Chez Awa', logo: null, statut: 'actif' }],
      [{ id: 'v-1', statut: 'actif', compteSupprime: false }],
      [],
    );
    const panier = await PanierService.lire('a-1');
    expect(panier.items[0].fraisLivraison).toBeNull();
  });

  test('ne va rien chercher pour un panier vide', async () => {
    PanierLigne.findAll.mockResolvedValue([]);
    const panier = await PanierService.lire('a-1');
    expect(panier).toEqual({ items: [], indisponibles: [], nombreArticles: 0, total: 0 });
    expect(Produit.findAll).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Le remplacement par le panier du téléphone', () => {
  test('efface d\'abord, écrit ensuite, dans une seule transaction', async () => {
    // L'écran du panier vit sur le téléphone : le client y supprime des
    // lignes. Une fusion les ferait revenir — d'où le remplacement.
    PanierLigne.findAll.mockResolvedValue([]);
    await PanierService.remplacer('a-1', [{ produitId: UN, quantite: 2 }]);
    expect(PanierLigne.destroy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { acheteurId: 'a-1' } }),
    );
    expect(PanierLigne.bulkCreate).toHaveBeenCalled();
    const [crees] = PanierLigne.bulkCreate.mock.calls[0];
    expect(crees[0]).toMatchObject({ acheteurId: 'a-1', produitId: UN, quantite: 2 });
  });

  test('un panier vidé sur le téléphone vide celui du compte', async () => {
    PanierLigne.findAll.mockResolvedValue([]);
    await PanierService.remplacer('a-1', []);
    expect(PanierLigne.destroy).toHaveBeenCalled();
    expect(PanierLigne.bulkCreate).not.toHaveBeenCalled();
  });
});

describe('Le rapprochement à la connexion', () => {
  test('garde la plus grande quantité, jamais la somme', async () => {
    // 2 sur le téléphone, 3 sur le compte → 3. La somme donnerait 5, un
    // chiffre que le client n'a jamais demandé, et qui grossirait encore à
    // chaque reconnexion.
    const existante = { cle: UN, quantite: 3, save: jest.fn() };
    PanierLigne.findAll
      .mockResolvedValueOnce([existante])   // dans la transaction
      .mockResolvedValue([]);               // la relecture finale
    await PanierService.fusionner('a-1', [{ produitId: UN, quantite: 2 }]);
    expect(existante.quantite).toBe(3);
    expect(existante.save).not.toHaveBeenCalled();
  });

  test('relève la quantité du compte quand le téléphone en a plus', async () => {
    const existante = { cle: UN, quantite: 1, save: jest.fn() };
    PanierLigne.findAll.mockResolvedValueOnce([existante]).mockResolvedValue([]);
    await PanierService.fusionner('a-1', [{ produitId: UN, quantite: 4 }]);
    expect(existante.quantite).toBe(4);
    expect(existante.save).toHaveBeenCalled();
  });

  test('ajoute les lignes que le compte n\'avait pas', async () => {
    PanierLigne.findAll.mockResolvedValueOnce([]).mockResolvedValue([]);
    await PanierService.fusionner('a-1', [{ produitId: DEUX, quantite: 1 }]);
    const [crees, options] = PanierLigne.bulkCreate.mock.calls[0];
    expect(crees[0]).toMatchObject({ produitId: DEUX, acheteurId: 'a-1' });
    // Deux appareils qui se connectent en même temps viseraient la même clé :
    // le second serait refusé par l'index unique, et la connexion échouerait.
    expect(options.ignoreDuplicates).toBe(true);
  });

  test('ne touche à rien quand le téléphone n\'a pas de panier', async () => {
    PanierLigne.findAll.mockResolvedValue([]);
    await PanierService.fusionner('a-1', []);
    expect(PanierLigne.bulkCreate).not.toHaveBeenCalled();
    expect(PanierLigne.destroy).not.toHaveBeenCalled();
  });
});

describe('Le nettoyage après une commande', () => {
  test('ne retire que ce qui vient d\'être commandé', async () => {
    // Le panier peut contenir d'autres boutiques, et des lignes non cochées :
    // elles restent.
    await PanierService.retirerProduits('a-1', [{ produitId: UN, quantite: 1 }]);
    const [appel] = PanierLigne.destroy.mock.calls[0];
    expect(appel.where.acheteurId).toBe('a-1');
    expect(appel.where.cle[Op.in]).toEqual([UN]);
  });

  test('ne lève jamais : une commande réussie ne se perd pas sur un panier', async () => {
    PanierLigne.destroy.mockRejectedValueOnce(new Error('base indisponible'));
    await expect(
      PanierService.retirerProduits('a-1', [{ produitId: UN, quantite: 1 }]),
    ).resolves.toBeUndefined();
  });

  test('ne fait rien pour une commande sans compte', async () => {
    await PanierService.retirerProduits(null, [{ produitId: UN, quantite: 1 }]);
    expect(PanierLigne.destroy).not.toHaveBeenCalled();
  });
});
