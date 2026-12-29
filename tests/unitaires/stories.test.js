/**
 * Les stories de boutique.
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Une seule promesse est faite à l'acheteur comme au vendeur : « ça disparaît
 * au bout de 24 heures ». Tout le reste en découle, et tout le reste peut
 * casser silencieusement.
 *
 * 1. L'EXPIRATION EST UNE PROPRIÉTÉ DE LA DONNÉE, pas un effet du cron. Si
 *    une lecture oublie la clause `expireLe > maintenant`, rien ne plante :
 *    des stories mortes réapparaissent simplement à l'écran, jusqu'au
 *    prochain passage du ménage. Chaque lecture est donc testée pour cette
 *    clause, une par une.
 *
 * 2. L'ÉCHÉANCE VIENT DU SERVEUR. Si elle venait du téléphone, un appareil
 *    mal réglé publierait une story éternelle.
 *
 * 3. UNE MODIFICATION NE REPOUSSE PAS L'ÉCHÉANCE. Sinon une story retouchée
 *    toutes les vingt-trois heures ne meurt jamais — la fuite la plus facile
 *    à introduire en ajoutant un champ à `modifier`.
 *
 * 4. REMPLACER LE MÉDIA REMET LE COMPTEUR À ZÉRO. Le vendeur décide de ses
 *    prix sur ce chiffre : garder les vues de l'image précédente lui ferait
 *    croire que la nouvelle a marché.
 *
 * 5. UNE BOUTIQUE EN PAUSE QUITTE LE BANDEAU SANS PERDRE SES STORIES. Le
 *    filtre est refait à la lecture, pas seulement à la publication.
 *
 * 6. LE CHEMIN « VUE » NE LÈVE JAMAIS. Il part au fil du doigt ; une erreur
 *    n'apprendrait rien à personne et couperait la lecture.
 */

const { Op } = require('sequelize');

const mockStoryCount = jest.fn(async () => 0);
const mockStoryCreate = jest.fn(async (d) => ({ id: 'story-1', createdAt: new Date(), vues: 0, ...d }));
const mockStoryFindAll = jest.fn(async () => []);
const mockStoryFindByPk = jest.fn(async () => null);
const mockStoryDestroy = jest.fn(async () => 1);
const mockStoryIncrement = jest.fn(async () => [[], 1]);
const mockVueFindAll = jest.fn(async () => []);
const mockVueFindOrCreate = jest.fn(async () => [{ id: 'vue-1' }, true]);
const mockVueDestroy = jest.fn(async () => 1);
const mockBoutiqueFindOne = jest.fn(async () => null);
const mockProduitFindOne = jest.fn(async () => null);
const mockUploadImage = jest.fn(async () => 'https://media/stories/img.jpg');
const mockUploadVideo = jest.fn(async () => 'https://media/stories/clip.mp4');
const mockDeleteImage = jest.fn(async () => true);

jest.mock('../../src/models', () => ({
  Story: {
    count: (...a) => mockStoryCount(...a),
    create: (...a) => mockStoryCreate(...a),
    findAll: (...a) => mockStoryFindAll(...a),
    findByPk: (...a) => mockStoryFindByPk(...a),
    destroy: (...a) => mockStoryDestroy(...a),
    increment: (...a) => mockStoryIncrement(...a),
  },
  StoryVue: {
    findAll: (...a) => mockVueFindAll(...a),
    findOrCreate: (...a) => mockVueFindOrCreate(...a),
    destroy: (...a) => mockVueDestroy(...a),
  },
  Boutique: { findOne: (...a) => mockBoutiqueFindOne(...a) },
  Produit: { findOne: (...a) => mockProduitFindOne(...a) },
}));

jest.mock('../../src/services/stockage/upload.service', () => ({
  uploadImage: (...a) => mockUploadImage(...a),
  uploadVideo: (...a) => mockUploadVideo(...a),
  deleteImage: (...a) => mockDeleteImage(...a),
}));

const StoryService = require('../../src/services/stories/story.service');
const logger = require('../../src/utils/logger');

const HEURE = 60 * 60 * 1000;
const VENDEUR = 'vendeur-1';
const BOUTIQUE = 'boutique-1';

/** Un fichier tel que multer le remet au contrôleur. */
const fichier = (mimetype = 'image/jpeg') => ({ buffer: Buffer.from('xx'), mimetype });

/** Une boutique qui a le droit de publier. */
function boutiqueOuverte(extra = {}) {
  mockBoutiqueFindOne.mockResolvedValue({
    id: BOUTIQUE, nom: 'Chez Awa', logo: 'https://img/logo.jpg', slug: 'chez-awa',
    statut: 'actif', enPause: false, vendeurId: VENDEUR, ...extra,
  });
}

/** Une story en base, modifiable par son auteur. */
function storyEnBase({
  id = 'story-1', vendeurId = VENDEUR, dansHeures = 20, mediaUrl = 'https://media/old.jpg', ...reste
} = {}) {
  const ligne = {
    id,
    boutiqueId: BOUTIQUE,
    vendeurId,
    type: 'image',
    mediaUrl,
    texte: 'Promo du jour',
    textePosition: 80,
    produitId: null,
    vues: 142,
    expireLe: new Date(Date.now() + dansHeures * HEURE),
    createdAt: new Date(),
    ...reste,
  };
  ligne.update = jest.fn(async (champs) => Object.assign(ligne, champs));
  ligne.destroy = jest.fn(async () => true);
  mockStoryFindByPk.mockResolvedValue(ligne);
  return ligne;
}

/** Une story telle que `findAll` la rend, avec sa boutique jointe. */
const storyJointe = ({
  id, boutiqueId = BOUTIQUE, ilYAHeures = 1, nom = 'Chez Awa',
}) => ({
  id,
  boutiqueId,
  type: 'image',
  mediaUrl: `https://media/${id}.jpg`,
  texte: null,
  textePosition: 80,
  produitId: null,
  vues: 0,
  expireLe: new Date(Date.now() + 20 * HEURE),
  createdAt: new Date(Date.now() - ilYAHeures * HEURE),
  boutique: { id: boutiqueId, nom, logo: 'https://img/l.jpg', slug: 'chez-awa' },
});

/** La clause `where` du dernier appel à une lecture. */
const dernierWhere = (mock) => mock.mock.calls[mock.mock.calls.length - 1][0].where;

/** Vrai si la clause filtre bien sur une échéance encore à venir. */
function filtreLesVivantes(where) {
  const borne = where?.expireLe?.[Op.gt];
  return borne instanceof Date && borne.getTime() > Date.now() - 5000;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStoryCount.mockResolvedValue(0);
  mockStoryFindAll.mockResolvedValue([]);
  mockStoryFindByPk.mockResolvedValue(null);
  mockVueFindAll.mockResolvedValue([]);
  mockVueFindOrCreate.mockResolvedValue([{ id: 'vue-1' }, true]);
  mockBoutiqueFindOne.mockResolvedValue(null);
  mockProduitFindOne.mockResolvedValue(null);
  mockUploadImage.mockResolvedValue('https://media/stories/img.jpg');
  mockUploadVideo.mockResolvedValue('https://media/stories/clip.mp4');
  mockDeleteImage.mockResolvedValue(true);
});

// ════════════════════════════════════════════════════════════════════
//  PUBLIER
// ════════════════════════════════════════════════════════════════════

describe('publier une story', () => {
  test('l’échéance est calculée par le serveur, pas reçue du téléphone', async () => {
    boutiqueOuverte();
    const avant = Date.now();

    await StoryService.creer(VENDEUR, {
      type: 'image',
      fichier: fichier(),
      // Un client modifié tente d'imposer une story éternelle.
      expireLe: new Date(Date.now() + 365 * 24 * HEURE),
    });

    const { expireLe } = mockStoryCreate.mock.calls[0][0];
    const attendu = avant + 24 * HEURE;
    expect(expireLe.getTime()).toBeGreaterThanOrEqual(attendu - 5000);
    expect(expireLe.getTime()).toBeLessThanOrEqual(attendu + 5000);
  });

  test('une image part sur le tuyau image, une vidéo sur le tuyau vidéo', async () => {
    boutiqueOuverte();

    await StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() });
    expect(mockUploadImage).toHaveBeenCalledWith(expect.any(Buffer), 'stories');
    expect(mockUploadVideo).not.toHaveBeenCalled();

    jest.clearAllMocks();
    boutiqueOuverte();
    mockStoryCount.mockResolvedValue(0);
    await StoryService.creer(VENDEUR, { type: 'video', fichier: fichier('video/mp4') });
    expect(mockUploadVideo).toHaveBeenCalledWith(expect.any(Buffer), 'stories', 'video/mp4');
    expect(mockUploadImage).not.toHaveBeenCalled();
  });

  test('sans boutique, rien n’est déposé sur le stockage', async () => {
    mockBoutiqueFindOne.mockResolvedValue(null);
    await expect(StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() }))
      .rejects.toThrow(/boutique/i);
    expect(mockUploadImage).not.toHaveBeenCalled();
  });

  test('une boutique en pause ne publie pas', async () => {
    boutiqueOuverte({ enPause: true });
    await expect(StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() }))
      .rejects.toThrow(/pause/i);
    expect(mockStoryCreate).not.toHaveBeenCalled();
  });

  test('une boutique suspendue ne publie pas', async () => {
    boutiqueOuverte({ statut: 'suspendu' });
    await expect(StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() }))
      .rejects.toThrow(/active/i);
  });

  test('le plafond ne compte que les stories VIVANTES', async () => {
    boutiqueOuverte();
    mockStoryCount.mockResolvedValue(10);

    await expect(StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() }))
      .rejects.toThrow(/10 stories/);

    // Si le compte oubliait la clause, un vendeur ayant publié dix stories la
    // semaine dernière serait bloqué pour toujours.
    expect(filtreLesVivantes(dernierWhere(mockStoryCount))).toBe(true);
    expect(dernierWhere(mockStoryCount).boutiqueId).toBe(BOUTIQUE);
    expect(mockUploadImage).not.toHaveBeenCalled();
  });

  test('le produit mis en avant doit être celui du vendeur', async () => {
    boutiqueOuverte();
    mockProduitFindOne.mockResolvedValue(null); // produit d'un concurrent

    await expect(StoryService.creer(VENDEUR, {
      type: 'image', fichier: fichier(), produitId: 'produit-du-voisin',
    })).rejects.toThrow(/votre boutique/i);

    expect(mockProduitFindOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'produit-du-voisin', vendeurId: VENDEUR },
    }));
    expect(mockStoryCreate).not.toHaveBeenCalled();
  });

  test('un texte de plus de 120 caractères est refusé', async () => {
    boutiqueOuverte();
    await expect(StoryService.creer(VENDEUR, {
      type: 'image', fichier: fichier(), texte: 'a'.repeat(121),
    })).rejects.toThrow(/120/);
  });

  test('la position du texte reste entre 0 et 100', async () => {
    boutiqueOuverte();
    await expect(StoryService.creer(VENDEUR, {
      type: 'image', fichier: fichier(), textePosition: 420,
    })).rejects.toThrow(/0 à 100/);

    jest.clearAllMocks();
    boutiqueOuverte();
    mockStoryCount.mockResolvedValue(0);
    await StoryService.creer(VENDEUR, { type: 'image', fichier: fichier() });
    expect(mockStoryCreate.mock.calls[0][0].textePosition).toBe(80);
  });

  test('sans fichier, aucune ligne n’est créée', async () => {
    boutiqueOuverte();
    await expect(StoryService.creer(VENDEUR, { type: 'image', fichier: undefined }))
      .rejects.toThrow(/fichier/i);
    expect(mockStoryCreate).not.toHaveBeenCalled();
  });

  test('la publication laisse une trace dans le journal, sans le texte', async () => {
    boutiqueOuverte();
    const trace = jest.spyOn(logger, 'info').mockImplementation(() => {});

    await StoryService.creer(VENDEUR, {
      type: 'image', fichier: fichier(), texte: 'Le numéro du patron : 771234567',
    });

    const appel = trace.mock.calls.find(([, d]) => d?.action === 'story.publiee');
    expect(appel).toBeDefined();
    expect(appel[0]).toBe('action_sensible');
    expect(appel[1]).toMatchObject({ vendeurId: VENDEUR, boutiqueId: BOUTIQUE, type: 'image' });
    expect(JSON.stringify(appel[1])).not.toContain('771234567');
    trace.mockRestore();
  });
});

// ════════════════════════════════════════════════════════════════════
//  MODIFIER
// ════════════════════════════════════════════════════════════════════

describe('modifier une story', () => {
  test('modifier ne repousse jamais l’échéance', async () => {
    const story = storyEnBase({ dansHeures: 1 });
    const echeanceAvant = story.expireLe;

    await StoryService.modifier('story-1', VENDEUR, { texte: 'Nouveau texte' });

    expect(story.update).toHaveBeenCalledWith({ texte: 'Nouveau texte' });
    const champs = story.update.mock.calls[0][0];
    expect(champs).not.toHaveProperty('expireLe');
    expect(story.expireLe).toBe(echeanceAvant);
  });

  test('modifier ne touche pas au média ni au compteur', async () => {
    const story = storyEnBase();
    await StoryService.modifier('story-1', VENDEUR, { texte: 'Autre', textePosition: 10 });
    const champs = story.update.mock.calls[0][0];
    expect(champs).not.toHaveProperty('mediaUrl');
    expect(champs).not.toHaveProperty('vues');
    expect(mockVueDestroy).not.toHaveBeenCalled();
  });

  test('une story expirée n’est plus modifiable, même par son auteur', async () => {
    storyEnBase({ dansHeures: -1 });
    await expect(StoryService.modifier('story-1', VENDEUR, { texte: 'x' }))
      .rejects.toThrow(/expiré/i);
  });

  test('la story d’un autre vendeur est hors de portée', async () => {
    const story = storyEnBase({ vendeurId: 'un-autre' });
    await expect(StoryService.modifier('story-1', VENDEUR, { texte: 'x' }))
      .rejects.toThrow(/ne vous appartient pas/i);
    expect(story.update).not.toHaveBeenCalled();
  });

  test('détacher le produit lié est possible', async () => {
    const story = storyEnBase({ produitId: 'produit-1' });
    await StoryService.modifier('story-1', VENDEUR, { produitId: null });
    expect(story.update).toHaveBeenCalledWith({ produitId: null });
    expect(mockProduitFindOne).not.toHaveBeenCalled();
  });

  test('un champ absent de la requête n’est pas écrasé', async () => {
    const story = storyEnBase();
    await StoryService.modifier('story-1', VENDEUR, { textePosition: 20 });
    expect(story.update).toHaveBeenCalledWith({ textePosition: 20 });
  });
});

// ════════════════════════════════════════════════════════════════════
//  REMPLACER LE MÉDIA
// ════════════════════════════════════════════════════════════════════

describe('remplacer le média', () => {
  test('le compteur repart de zéro et les vues sont effacées', async () => {
    const story = storyEnBase({ mediaUrl: 'https://media/ancienne.jpg' });

    await StoryService.remplacerMedia('story-1', VENDEUR, {
      type: 'image', fichier: fichier(),
    });

    expect(story.update).toHaveBeenCalledWith(expect.objectContaining({ vues: 0 }));
    expect(mockVueDestroy).toHaveBeenCalledWith({ where: { storyId: 'story-1' } });
  });

  test('l’ancien fichier est retiré du stockage', async () => {
    storyEnBase({ mediaUrl: 'https://media/ancienne.jpg' });
    await StoryService.remplacerMedia('story-1', VENDEUR, { type: 'image', fichier: fichier() });
    expect(mockDeleteImage).toHaveBeenCalledWith('https://media/ancienne.jpg');
  });

  test('un stockage qui refuse la suppression ne casse pas le remplacement', async () => {
    storyEnBase();
    mockDeleteImage.mockRejectedValue(new Error('stockage indisponible'));
    await expect(StoryService.remplacerMedia('story-1', VENDEUR, {
      type: 'image', fichier: fichier(),
    })).resolves.toMatchObject({ vues: 0 });
  });

  test('une image peut devenir une vidéo', async () => {
    const story = storyEnBase();
    await StoryService.remplacerMedia('story-1', VENDEUR, {
      type: 'video', fichier: fichier('video/mp4'),
    });
    expect(story.update).toHaveBeenCalledWith(expect.objectContaining({
      type: 'video', mediaUrl: 'https://media/stories/clip.mp4',
    }));
  });

  test('si le dépôt échoue, l’ancien média reste en place', async () => {
    const story = storyEnBase({ mediaUrl: 'https://media/ancienne.jpg' });
    mockUploadImage.mockRejectedValue(new Error('stockage plein'));

    await expect(StoryService.remplacerMedia('story-1', VENDEUR, {
      type: 'image', fichier: fichier(),
    })).rejects.toThrow(/stockage plein/);

    expect(story.update).not.toHaveBeenCalled();
    expect(mockVueDestroy).not.toHaveBeenCalled();
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  test('la perte des vues est écrite dans le journal', async () => {
    storyEnBase();
    const trace = jest.spyOn(logger, 'info').mockImplementation(() => {});
    await StoryService.remplacerMedia('story-1', VENDEUR, { type: 'image', fichier: fichier() });
    const appel = trace.mock.calls.find(([, d]) => d?.action === 'story.media_remplace');
    expect(appel[1]).toMatchObject({ storyId: 'story-1', vuesPerdues: true });
    trace.mockRestore();
  });
});

// ════════════════════════════════════════════════════════════════════
//  SUPPRIMER
// ════════════════════════════════════════════════════════════════════

describe('supprimer une story', () => {
  test('la ligne part, puis le fichier', async () => {
    const story = storyEnBase({ mediaUrl: 'https://media/x.jpg' });
    const res = await StoryService.supprimer('story-1', VENDEUR);
    expect(story.destroy).toHaveBeenCalled();
    expect(mockDeleteImage).toHaveBeenCalledWith('https://media/x.jpg');
    expect(res.success).toBe(true);
  });

  test('on ne supprime pas la story d’un autre', async () => {
    const story = storyEnBase({ vendeurId: 'un-autre' });
    await expect(StoryService.supprimer('story-1', VENDEUR)).rejects.toThrow(/appartient/i);
    expect(story.destroy).not.toHaveBeenCalled();
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  test('une story déjà expirée reste supprimable : c’est du ménage', async () => {
    const story = storyEnBase({ dansHeures: -3 });
    await expect(StoryService.supprimer('story-1', VENDEUR)).resolves.toMatchObject({ success: true });
    expect(story.destroy).toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════
//  MES STORIES
// ════════════════════════════════════════════════════════════════════

describe('mes stories (vendeur)', () => {
  test('seulement les vivantes, de la plus récente à la plus ancienne', async () => {
    mockStoryFindAll.mockResolvedValue([]);
    await StoryService.mesStories(VENDEUR);

    const appel = mockStoryFindAll.mock.calls[0][0];
    expect(filtreLesVivantes(appel.where)).toBe(true);
    expect(appel.where.vendeurId).toBe(VENDEUR);
    expect(appel.order).toEqual([['createdAt', 'DESC']]);
  });

  test('le produit lié est joint quand il existe', async () => {
    mockStoryFindAll.mockResolvedValue([{
      ...storyJointe({ id: 's1' }),
      produit: { id: 'p-1', nom: 'Robe wax', image: 'https://img/p1.jpg' },
    }]);
    const [story] = await StoryService.mesStories(VENDEUR);
    expect(story.produit).toEqual({ id: 'p-1', nom: 'Robe wax', image: 'https://img/p1.jpg' });
  });

  test('sans produit lié, le champ vaut null et non undefined', async () => {
    mockStoryFindAll.mockResolvedValue([storyJointe({ id: 's1' })]);
    const [story] = await StoryService.mesStories(VENDEUR);
    expect(story.produit).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE BANDEAU
// ════════════════════════════════════════════════════════════════════

describe('le bandeau de l’accueil', () => {
  test('ne lit que les stories vivantes, des boutiques ouvertes', async () => {
    await StoryService.bandeau('acheteur-1');

    const appel = mockStoryFindAll.mock.calls[0][0];
    expect(filtreLesVivantes(appel.where)).toBe(true);
    // Le filtre boutique est refait ICI : une boutique mise en pause après
    // coup doit quitter le bandeau sans qu'on touche à ses stories.
    expect(appel.include[0]).toMatchObject({
      as: 'boutique',
      where: { statut: 'actif', enPause: false },
      required: true,
    });
  });

  test('une boutique par entrée, ses stories de la plus ancienne à la plus récente', async () => {
    mockStoryFindAll.mockResolvedValue([
      storyJointe({ id: 's1', ilYAHeures: 5 }),
      storyJointe({ id: 's2', ilYAHeures: 2 }),
    ]);

    const bandeau = await StoryService.bandeau('acheteur-1');

    expect(bandeau).toHaveLength(1);
    expect(bandeau[0].boutiqueId).toBe(BOUTIQUE);
    expect(bandeau[0].stories.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  test('les boutiques dont il reste quelque chose à voir passent devant', async () => {
    mockStoryFindAll.mockResolvedValue([
      // La boutique B a la story la plus fraîche, mais elle est déjà vue.
      storyJointe({ id: 'b1', boutiqueId: 'boutique-B', nom: 'Chez Ba', ilYAHeures: 1 }),
      storyJointe({ id: 'a1', boutiqueId: 'boutique-A', nom: 'Chez Awa', ilYAHeures: 6 }),
    ]);
    mockVueFindAll.mockResolvedValue([{ storyId: 'b1' }]);

    const bandeau = await StoryService.bandeau('acheteur-1');

    expect(bandeau.map((e) => e.boutiqueId)).toEqual(['boutique-A', 'boutique-B']);
    expect(bandeau[0].toutesVues).toBe(false);
    expect(bandeau[1].toutesVues).toBe(true);
  });

  test('à égalité, la boutique à la story la plus fraîche passe devant', async () => {
    mockStoryFindAll.mockResolvedValue([
      storyJointe({ id: 'a1', boutiqueId: 'boutique-A', ilYAHeures: 8 }),
      storyJointe({ id: 'b1', boutiqueId: 'boutique-B', ilYAHeures: 2 }),
    ]);
    const bandeau = await StoryService.bandeau('acheteur-1');
    expect(bandeau.map((e) => e.boutiqueId)).toEqual(['boutique-B', 'boutique-A']);
  });

  test('un invité voit le bandeau, tout lui est non vu', async () => {
    mockStoryFindAll.mockResolvedValue([storyJointe({ id: 's1' })]);

    const bandeau = await StoryService.bandeau(null);

    expect(bandeau).toHaveLength(1);
    expect(bandeau[0].toutesVues).toBe(false);
    expect(bandeau[0].stories[0].vue).toBe(false);
    // Rien à chercher : il n'y a personne à qui attribuer une vue.
    expect(mockVueFindAll).not.toHaveBeenCalled();
  });

  test('aucune story vivante : un tableau vide, et aucune requête de vues', async () => {
    mockStoryFindAll.mockResolvedValue([]);
    await expect(StoryService.bandeau('acheteur-1')).resolves.toEqual([]);
    expect(mockVueFindAll).not.toHaveBeenCalled();
  });

  test('le bandeau est plafonné à 30 boutiques', async () => {
    mockStoryFindAll.mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => storyJointe({
        id: `s${i}`, boutiqueId: `boutique-${i}`, ilYAHeures: i + 1,
      })),
    );
    const bandeau = await StoryService.bandeau('acheteur-1');
    expect(bandeau).toHaveLength(30);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LIRE ET MARQUER
// ════════════════════════════════════════════════════════════════════

describe('lire les stories d’une boutique', () => {
  test('seulement les vivantes, dans l’ordre de lecture', async () => {
    await StoryService.parBoutique(BOUTIQUE, 'acheteur-1');
    const appel = mockStoryFindAll.mock.calls[0][0];
    expect(filtreLesVivantes(appel.where)).toBe(true);
    expect(appel.where.boutiqueId).toBe(BOUTIQUE);
    expect(appel.order).toEqual([['createdAt', 'ASC']]);
  });

  test('chaque story dit si cette personne l’a déjà vue', async () => {
    mockStoryFindAll.mockResolvedValue([
      storyJointe({ id: 's1' }), storyJointe({ id: 's2' }),
    ]);
    mockVueFindAll.mockResolvedValue([{ storyId: 's1' }]);

    const stories = await StoryService.parBoutique(BOUTIQUE, 'acheteur-1');

    expect(stories.map((s) => [s.id, s.vue])).toEqual([['s1', true], ['s2', false]]);
  });
});

describe('marquer une story comme vue', () => {
  test('le compteur ne monte qu’à la première vue', async () => {
    mockVueFindOrCreate.mockResolvedValue([{ id: 'vue-1' }, true]);
    await StoryService.marquerVue('story-1', 'acheteur-1');
    expect(mockStoryIncrement).toHaveBeenCalledWith('vues', { by: 1, where: { id: 'story-1' } });

    jest.clearAllMocks();
    mockVueFindOrCreate.mockResolvedValue([{ id: 'vue-1' }, false]); // déjà vue
    await StoryService.marquerVue('story-1', 'acheteur-1');
    expect(mockStoryIncrement).not.toHaveBeenCalled();
  });

  test('un invité ne compte pour personne, et rien n’est écrit', async () => {
    await expect(StoryService.marquerVue('story-1', null)).resolves.toEqual({ success: true });
    expect(mockVueFindOrCreate).not.toHaveBeenCalled();
    expect(mockStoryIncrement).not.toHaveBeenCalled();
  });

  test('ce chemin ne lève jamais, même si la base refuse', async () => {
    mockVueFindOrCreate.mockRejectedValue(new Error('clé étrangère violée'));
    await expect(StoryService.marquerVue('story-disparue', 'acheteur-1'))
      .resolves.toEqual({ success: true });
  });

  test('un incrément qui échoue ne casse pas la lecture', async () => {
    mockStoryIncrement.mockRejectedValue(new Error('verrou'));
    await expect(StoryService.marquerVue('story-1', 'acheteur-1'))
      .resolves.toEqual({ success: true });
  });
});

// ════════════════════════════════════════════════════════════════════
//  LE MÉNAGE
// ════════════════════════════════════════════════════════════════════

describe('le ménage des stories expirées', () => {
  test('ne ramasse que ce qui est déjà expiré', async () => {
    mockStoryFindAll.mockResolvedValue([]);
    await StoryService.nettoyerExpirees();

    const appel = mockStoryFindAll.mock.calls[0][0];
    const borne = appel.where.expireLe[Op.lte];
    expect(borne).toBeInstanceOf(Date);
    expect(borne.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(appel.limit).toBe(500);
  });

  test('les lignes partent, puis les fichiers', async () => {
    mockStoryFindAll.mockResolvedValue([
      { id: 's1', mediaUrl: 'https://media/1.jpg' },
      { id: 's2', mediaUrl: 'https://media/2.mp4' },
    ]);

    const res = await StoryService.nettoyerExpirees();

    expect(res).toEqual({ supprimees: 2 });
    expect(mockStoryDestroy).toHaveBeenCalledWith({ where: { id: { [Op.in]: ['s1', 's2'] } } });
    expect(mockDeleteImage).toHaveBeenCalledWith('https://media/1.jpg');
    expect(mockDeleteImage).toHaveBeenCalledWith('https://media/2.mp4');
  });

  test('un fichier qu’on ne peut pas supprimer n’arrête pas le lot', async () => {
    mockStoryFindAll.mockResolvedValue([
      { id: 's1', mediaUrl: 'https://media/1.jpg' },
      { id: 's2', mediaUrl: 'https://media/2.jpg' },
    ]);
    mockDeleteImage.mockRejectedValueOnce(new Error('404'));

    await expect(StoryService.nettoyerExpirees()).resolves.toEqual({ supprimees: 2 });
    expect(mockDeleteImage).toHaveBeenCalledTimes(2);
  });

  test('rien à faire : aucune suppression lancée', async () => {
    mockStoryFindAll.mockResolvedValue([]);
    await expect(StoryService.nettoyerExpirees()).resolves.toEqual({ supprimees: 0 });
    expect(mockStoryDestroy).not.toHaveBeenCalled();
    expect(mockDeleteImage).not.toHaveBeenCalled();
  });

  test('le lot est réglable, pour rattraper une longue panne par paliers', async () => {
    mockStoryFindAll.mockResolvedValue([]);
    await StoryService.nettoyerExpirees(50);
    expect(mockStoryFindAll.mock.calls[0][0].limit).toBe(50);
  });
});

// ════════════════════════════════════════════════════════════════════
//  LES RÉGLAGES
// ════════════════════════════════════════════════════════════════════

test('les réglages par défaut sont ceux annoncés aux vendeurs', () => {
  expect(StoryService.reglages()).toEqual({
    DUREE_HEURES: 24,
    PLAFOND_PAR_BOUTIQUE: 10,
    PLAFOND_BANDEAU: 30,
  });
});
