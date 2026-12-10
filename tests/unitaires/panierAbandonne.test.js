/**
 * La relance du panier abandonné.
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Une relance mal réglée ne dégrade pas un peu l'application : elle fait
 * couper les notifications. Et le client qui coupe les notifications
 * commerciales coupe du même geste « votre commande est prête ». La
 * fonctionnalité se retourne alors contre celle qui compte.
 *
 * Chaque garde-fou a donc son test, et chaque test nomme l'échec qu'il
 * empêche. Le plus important est la **signature** : sans elle, le travail
 * horaire renvoie le même message vingt-quatre fois par jour, puisqu'un panier
 * auquel on ne touche pas reste « abandonné » indéfiniment.
 */

const { Op } = require('sequelize');

const mockLigneFindAll = jest.fn(async () => []);
const mockRelanceFindAll = jest.fn(async () => []);
const mockRelanceUpsert = jest.fn(async () => [{}, true]);
const mockUtilisateurFindAll = jest.fn(async () => []);
const mockNotifier = jest.fn(async () => undefined);
const mockLire = jest.fn(async () => ({ items: [], indisponibles: [], nombreArticles: 0, total: 0 }));
const mockSignature = jest.fn(() => 'sig-par-defaut');

jest.mock('../../src/models', () => ({
  PanierLigne: {
    findAll: (...a) => mockLigneFindAll(...a),
    sequelize: {
      fn: (...a) => ({ fn: a }),
      col: (c) => ({ col: c }),
      where: (a, b) => ({ where: [a, b] }),
    },
  },
  PanierRelance: {
    findAll: (...a) => mockRelanceFindAll(...a),
    upsert: (...a) => mockRelanceUpsert(...a),
  },
  Utilisateur: { findAll: (...a) => mockUtilisateurFindAll(...a) },
}));
jest.mock('../../src/services/panier/panier.service', () => ({
  lire: (...a) => mockLire(...a),
  signature: (...a) => mockSignature(...a),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  notifierUtilisateurs: (...a) => mockNotifier(...a),
}));

const relancer = require('../../src/jobs/panierAbandonne.job');
const { heureConvenable, composer, reglages } = relancer;

const HEURE = 60 * 60 * 1000;
const ACHETEUR = 'a-1';

/** Une heure ouvrable, pour que les tests ne dépendent pas de l'horloge. */
const MIDI = new Date('2026-12-10T12:00:00Z');

/** Le panier d'un acheteur, laissé il y a `ilYA` heures. */
function scenario({
  ilYA = 8, items = 2, trace = null, actif = true, signature = 'sig-a',
} = {}) {
  mockLigneFindAll.mockImplementation(async (options) => {
    // Premier appel : l'agrégat des candidats. Second : les lignes de l'un.
    if (options && options.group) {
      return [{ acheteurId: ACHETEUR, derniere: new Date(MIDI.getTime() - ilYA * HEURE) }];
    }
    return Array.from({ length: items }, (_, i) => ({ cle: `c${i}`, quantite: 1 }));
  });
  mockRelanceFindAll.mockResolvedValue(trace ? [{ acheteurId: ACHETEUR, ...trace }] : []);
  mockUtilisateurFindAll.mockResolvedValue(actif ? [{ id: ACHETEUR }] : []);
  mockSignature.mockReturnValue(signature);
  mockLire.mockResolvedValue({
    items: Array.from({ length: items }, (_, i) => ({
      nom: i === 0 ? 'Sandales en cuir' : `Article ${i}`,
      image: i === 0 ? 'photo.jpg' : null,
    })),
    indisponibles: [],
    nombreArticles: items,
    total: 15000 * items,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLigneFindAll.mockReset();
  mockLigneFindAll.mockResolvedValue([]);
});

// ─────────────────────────────────────────────────────────────────────────────

describe('L\'heure convenable', () => {
  test('refuse la nuit', () => {
    // Le Sénégal est à UTC+0 : l'heure du serveur EST l'heure du client, sans
    // conversion. Une relance commerciale à trois heures du matin se paie en
    // désinstallations.
    expect(heureConvenable(new Date('2026-12-10T03:00:00Z'))).toBe(false);
    expect(heureConvenable(new Date('2026-12-10T00:30:00Z'))).toBe(false);
    expect(heureConvenable(new Date('2026-12-10T23:00:00Z'))).toBe(false);
  });

  test('accepte la journée', () => {
    expect(heureConvenable(new Date('2026-12-10T09:00:00Z'))).toBe(true);
    expect(heureConvenable(new Date('2026-12-10T14:00:00Z'))).toBe(true);
    expect(heureConvenable(new Date('2026-12-10T19:59:00Z'))).toBe(true);
  });

  test('ferme à 20 h pile, ouvre à 9 h pile', () => {
    expect(heureConvenable(new Date('2026-12-10T08:59:00Z'))).toBe(false);
    expect(heureConvenable(new Date('2026-12-10T20:00:00Z'))).toBe(false);
  });
});

describe('Le message', () => {
  test('nomme l\'article plutôt que de le compter', () => {
    // « Vos Sandales en cuir vous attendent » se reconnaît ; « Vous avez
    // 3 articles en attente » ressemble à toutes les publicités du monde.
    const m = composer({ items: [{ nom: 'Sandales en cuir', image: 'p.jpg' }] });
    expect(m.message).toBe('Sandales en cuir est toujours dans votre panier.');
    expect(m.titre).toBe('Votre panier vous attend');
    expect(m.image).toBe('p.jpg');
  });

  test('accorde chaque mot au pluriel', () => {
    // Un `${phrase}s` naïf donnait « 2 autre articles » : une faute dans une
    // notification lue par des milliers de personnes.
    const avec = (n) => composer({
      items: Array.from({ length: n }, (_, i) => ({ nom: i ? `A${i}` : 'Boubou' })),
    }).message;
    expect(avec(1)).toBe('Boubou est toujours dans votre panier.');
    expect(avec(2)).toBe('Boubou et 1 autre article sont toujours dans votre panier.');
    expect(avec(3)).toBe('Boubou et 2 autres articles sont toujours dans votre panier.');
    expect(avec(6)).toBe('Boubou et 5 autres articles sont toujours dans votre panier.');
  });

  test('borne la longueur du nom', () => {
    const m = composer({ items: [{ nom: 'x'.repeat(200) }] });
    expect(m.message.startsWith('x'.repeat(60))).toBe(true);
    expect(m.message).not.toContain('x'.repeat(61));
  });

  test('tient debout sans nom de produit', () => {
    const m = composer({ items: [{ nom: null, image: null }] });
    expect(m.message).toBe('Votre article est toujours dans votre panier.');
    expect(m.image).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Un passage', () => {
  test('ne fait rien hors de la plage horaire, et ne lit même pas la base', async () => {
    const bilan = await relancer(new Date('2026-12-10T03:00:00Z'));
    expect(bilan).toEqual({ examines: 0, relances: 0, raison: 'hors_plage_horaire' });
    expect(mockLigneFindAll).not.toHaveBeenCalled();
  });

  test('relance un panier laissé depuis huit heures', async () => {
    scenario({ ilYA: 8, items: 2 });
    const bilan = await relancer(MIDI);
    expect(bilan).toEqual({ examines: 1, relances: 1 });
    expect(mockNotifier).toHaveBeenCalledTimes(1);
    const [ids, titre, message, type, donnees] = mockNotifier.mock.calls[0];
    expect(ids).toEqual([ACHETEUR]);
    expect(titre).toBe('Votre panier vous attend');
    expect(message).toContain('Sandales en cuir');
    expect(type).toBe('panier');
    // L'application doit pouvoir ouvrir le panier d'un geste depuis la
    // notification, sans faire chercher le client.
    expect(donnees.ecran).toBe('panier');
    expect(donnees.nombreArticles).toBe(2);
  });

  test('cherche les paniers entre la fenêtre et le silence', async () => {
    scenario();
    await relancer(MIDI);
    const [options] = mockLigneFindAll.mock.calls[0];
    const [, borne] = options.having.where;
    const [debut, fin] = borne[Op.between];
    expect(fin.getTime()).toBe(MIDI.getTime() - reglages.SILENCE_MS);
    expect(debut.getTime()).toBe(MIDI.getTime() - reglages.FENETRE_MS);
  });

  test('plafonne le nombre de paniers traités par passage', async () => {
    // Une panne de notification ne doit pas se propager à toute la base en
    // une heure.
    scenario();
    await relancer(MIDI);
    expect(mockLigneFindAll.mock.calls[0][0].limit).toBe(reglages.MAX_PAR_PASSAGE);
    expect(reglages.MAX_PAR_PASSAGE).toBeLessThanOrEqual(500);
  });

  test('ne relance pas deux fois le MÊME panier', async () => {
    // LE garde-fou. Sans lui : vingt-quatre messages identiques par jour.
    scenario({ trace: { signature: 'sig-a', nombre: 1 } });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('relance de nouveau si le panier a CHANGÉ', async () => {
    // Un client qui ajoute un article a repris son achat : le rappeler a de
    // nouveau un sens.
    scenario({ trace: { signature: 'ancienne', nombre: 1 }, signature: 'nouvelle' });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(1);
    expect(mockRelanceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ acheteurId: ACHETEUR, signature: 'nouvelle', nombre: 2 }),
    );
  });

  test('cesse après cinq relances', async () => {
    // Il a compris, il n'achète pas.
    scenario({ trace: { signature: 'ancienne', nombre: reglages.MAX_RELANCES } });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('ignore un compte suspendu ou supprimé', async () => {
    scenario({ actif: false });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('ignore un panier dont il ne reste rien d\'achetable', async () => {
    // Rappeler un panier de produits retirés de la vente envoie le client
    // vers une page vide : pire qu'aucun message.
    scenario();
    mockLire.mockResolvedValue({ items: [], indisponibles: [{ motif: 'retire' }], nombreArticles: 0, total: 0 });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
    expect(mockNotifier).not.toHaveBeenCalled();
  });

  test('laisse le panier éligible si la notification échoue', async () => {
    // La trace est écrite APRÈS l'envoi. L'inverse perdrait la relance en
    // silence : marquée envoyée, jamais reçue.
    scenario();
    mockNotifier.mockRejectedValueOnce(new Error('firebase indisponible'));
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
    expect(mockRelanceUpsert).not.toHaveBeenCalled();
  });

  test('ne lève jamais : un travail planifié ne doit pas mourir sur un client', async () => {
    scenario();
    mockNotifier.mockRejectedValue(new Error('réseau'));
    await expect(relancer(MIDI)).resolves.toMatchObject({ relances: 0 });
  });

  test('ne va rien chercher quand aucun panier ne dort', async () => {
    mockLigneFindAll.mockResolvedValue([]);
    const bilan = await relancer(MIDI);
    expect(bilan).toEqual({ examines: 0, relances: 0 });
    expect(mockLire).not.toHaveBeenCalled();
  });

  test('ignore un acheteur dont le panier s\'est vidé entre-temps', async () => {
    scenario({ items: 0 });
    const bilan = await relancer(MIDI);
    expect(bilan.relances).toBe(0);
  });
});

describe('Les réglages', () => {
  test('attendent six heures de silence et abandonnent après trois jours', () => {
    // Six heures : relancer quelqu'un qui est en train de faire ses courses,
    // c'est l'interrompre pour lui montrer ce qu'il a sous les yeux.
    // Trois jours : passé ce délai, ce n'est plus un achat en suspens.
    expect(reglages.SILENCE_MS).toBe(6 * HEURE);
    expect(reglages.FENETRE_MS).toBe(72 * HEURE);
    expect(reglages.SILENCE_MS).toBeLessThan(reglages.FENETRE_MS);
  });

  test('tiennent la plage horaire dans les heures d\'un pays à UTC+0', () => {
    expect(reglages.HEURE_MIN).toBe(9);
    expect(reglages.HEURE_MAX).toBe(20);
  });
});
