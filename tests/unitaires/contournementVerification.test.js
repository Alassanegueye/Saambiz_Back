/**
 * PEUT-ON OBTENIR UN COMPTE SANS AVOIR VALIDÉ SON CODE ?
 *
 * Six façons d'essayer, écrites comme un attaquant les essaierait, parce
 * qu'aucune n'était retenue par un test : le parcours d'inscription en deux
 * temps est bien construit, mais rien n'empêchait un remaniement de le
 * desserrer sans bruit.
 *
 *   1. ne pas présenter de jeton du tout ;
 *   2. présenter un jeton déjà consommé (rejeu) ;
 *   3. présenter le jeton d'une AUTRE adresse ;
 *   4. présenter un jeton expiré ;
 *   5. présenter un jeton inventé, de la bonne longueur ;
 *   6. deviner le code à six chiffres par la force.
 *
 * Toutes échouent, et ces tests le verrouillent. Le point d'appui du
 * parcours : le compte N'EXISTE PAS avant la validation du code, et
 * `register` réclame un jeton opaque remis à l'étape 2. Sans lui, entre le
 * moment où le propriétaire de l'adresse valide son code et celui où il
 * remplit le formulaire, n'importe qui connaissant cette adresse pourrait
 * s'inscrire à sa place.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const mockFindByPk = jest.fn();
const mockCreate = jest.fn();
const mockUtilisateurFindOne = jest.fn();

jest.mock('../../src/models', () => ({
  VerificationEmail: {
    findByPk: (...a) => mockFindByPk(...a),
    create: (...a) => mockCreate(...a),
    destroy: jest.fn(),
  },
  Utilisateur: { findOne: (...a) => mockUtilisateurFindOne(...a) },
}));
jest.mock('../../src/services/resend.service', () => ({
  sendVerificationEmail: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(),
}));

const InscriptionService = require('../../src/services/inscription.service');

const ADRESSE = 'victime@exemple.test';
const hacher = (v) => crypto.createHash('sha256').update(v).digest('hex');

/** Une vérification en cours, dans l'état qu'on lui donne. */
function verification(etat = {}) {
  return {
    email: ADRESSE,
    codeHash: '$2a$04$' + 'x'.repeat(53),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    tentatives: 0,
    jetonHash: null,
    jetonExpireLe: null,
    updatedAt: new Date(Date.now() - 60 * 1000),
    update: jest.fn().mockResolvedValue(true),
    increment: jest.fn().mockResolvedValue(true),
    destroy: jest.fn().mockResolvedValue(true),
    ...etat,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUtilisateurFindOne.mockResolvedValue(null);
});

// ═══════════════════════════════════════════════════════════════════════════
//  1. Aucun jeton
// ═══════════════════════════════════════════════════════════════════════════

describe('1 — sans jeton de vérification', () => {
  test("l'inscription est refusée", async () => {
    await expect(InscriptionService.consommerJeton(ADRESSE, null))
      .rejects.toThrow(/vérifiez votre adresse/i);
  });

  test('une chaîne vide ne passe pas non plus', async () => {
    await expect(InscriptionService.consommerJeton(ADRESSE, '   '))
      .rejects.toThrow(/vérifiez votre adresse/i);
  });

  test("le schéma de /auth/register exige le jeton avant même le service", () => {
    // Deuxième barrière, et la première rencontrée : Joi refuse le corps
    // sans `jetonEmail`, donc la requête n'atteint jamais la base.
    // Joi exige un domaine de premier niveau connu : `.test` ne passe pas
    // son contrôle d'adresse, et on vérifie ici le jeton, pas l'adresse.
    const { registerSchema } = require('../../src/validators/auth.validator');
    const { error } = registerSchema.validate({
      nom: 'Diop', prenom: 'Awa', email: 'awa@exemple.com',
      mot_de_passe: 'MotDePasse1!', role: 'Acheteur',
    });
    expect(error).toBeTruthy();
    expect(error.message).toMatch(/vérifiez votre adresse/i);
  });

  test('un jeton mal formé est refusé par le schéma', async () => {
    const { registerSchema } = require('../../src/validators/auth.validator');
    for (const jeton of ['court', 'z'.repeat(64), '0'.repeat(63)]) {
      const { error } = registerSchema.validate({
        nom: 'Diop', prenom: 'Awa', email: 'awa@exemple.com',
        mot_de_passe: 'MotDePasse1!', role: 'Acheteur', jetonEmail: jeton,
      });
      expect(error).toBeTruthy();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  2. Rejeu d'un jeton déjà consommé
// ═══════════════════════════════════════════════════════════════════════════

describe('2 — rejeu d\'un jeton déjà consommé', () => {
  test('le premier usage détruit la ligne, le second ne trouve plus rien', async () => {
    const jeton = crypto.randomBytes(32).toString('hex');
    const ligne = verification({
      jetonHash: hacher(jeton),
      jetonExpireLe: new Date(Date.now() + 10 * 60 * 1000),
    });

    mockFindByPk.mockResolvedValueOnce(ligne);
    await InscriptionService.consommerJeton(ADRESSE, jeton);
    expect(ligne.destroy).toHaveBeenCalled();

    // Deuxième présentation : la ligne a disparu avec le premier usage.
    mockFindByPk.mockResolvedValueOnce(null);
    await expect(InscriptionService.consommerJeton(ADRESSE, jeton))
      .rejects.toThrow(/vérification a expiré/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  3. Le jeton d'une autre adresse
// ═══════════════════════════════════════════════════════════════════════════

describe('3 — le jeton d\'une AUTRE adresse', () => {
  test("ne vaut rien pour l'adresse qu'on veut usurper", async () => {
    // L'attaquant a validé SON adresse et détient un jeton valide. Il essaie
    // de créer un compte sur l'adresse de quelqu'un d'autre avec.
    const jetonDeLAttaquant = crypto.randomBytes(32).toString('hex');

    // La recherche se fait par l'adresse VISÉE : la ligne de l'attaquant
    // n'est jamais consultée.
    mockFindByPk.mockResolvedValue(null);

    await expect(InscriptionService.consommerJeton(ADRESSE, jetonDeLAttaquant))
      .rejects.toThrow(/vérification a expiré/i);
    expect(mockFindByPk).toHaveBeenCalledWith(ADRESSE, expect.anything());
  });

  test("le jeton d'une adresse ne déverrouille pas la ligne d'une autre", async () => {
    // Même si la ligne de la victime existe (elle a demandé un code), le
    // jeton de l'attaquant n'a pas la bonne empreinte.
    const jetonDeLAttaquant = crypto.randomBytes(32).toString('hex');
    const jetonDeLaVictime = crypto.randomBytes(32).toString('hex');

    mockFindByPk.mockResolvedValue(verification({
      jetonHash: hacher(jetonDeLaVictime),
      jetonExpireLe: new Date(Date.now() + 10 * 60 * 1000),
    }));

    await expect(InscriptionService.consommerJeton(ADRESSE, jetonDeLAttaquant))
      .rejects.toThrow(/vérification a expiré/i);
  });

  test('le code lui-même est lié à son adresse', async () => {
    // La table a l'adresse pour clé primaire : un code validé pour A ne peut
    // pas valider B, il n'y a tout simplement pas de ligne à trouver.
    mockFindByPk.mockResolvedValue(null);
    await expect(InscriptionService.verifierCode('autre@exemple.test', '123456'))
      .rejects.toThrow(/expiré ou inconnu/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  4. Expiration
// ═══════════════════════════════════════════════════════════════════════════

describe('4 — ce que le temps a fermé', () => {
  test('un code expiré est refusé', async () => {
    mockFindByPk.mockResolvedValue(verification({
      expiresAt: new Date(Date.now() - 1000),
    }));

    await expect(InscriptionService.verifierCode(ADRESSE, '123456'))
      .rejects.toThrow(/expiré ou inconnu/i);
  });

  test('un code expiré et une adresse inconnue donnent le même message', async () => {
    // Distinguer les deux dirait à un tiers quelles adresses ont demandé un
    // code.
    mockFindByPk.mockResolvedValueOnce(verification({ expiresAt: new Date(Date.now() - 1000) }));
    const expire = await InscriptionService.verifierCode(ADRESSE, '123456').catch((e) => e.message);

    mockFindByPk.mockResolvedValueOnce(null);
    const inconnue = await InscriptionService.verifierCode(ADRESSE, '123456').catch((e) => e.message);

    expect(expire).toBe(inconnue);
  });

  test('un jeton expiré est refusé', async () => {
    const jeton = crypto.randomBytes(32).toString('hex');
    mockFindByPk.mockResolvedValue(verification({
      jetonHash: hacher(jeton),
      jetonExpireLe: new Date(Date.now() - 1000),
    }));

    await expect(InscriptionService.consommerJeton(ADRESSE, jeton))
      .rejects.toThrow(/vérification a expiré/i);
  });

  test('un nouveau code annule le jeton déjà remis', async () => {
    // Sinon deux chemins restent ouverts en parallèle : l'ancien jeton ET le
    // nouveau code.
    const ligne = verification({
      jetonHash: hacher('un-jeton-deja-remis'),
      jetonExpireLe: new Date(Date.now() + 10 * 60 * 1000),
      updatedAt: new Date(Date.now() - 60 * 1000),
    });
    mockFindByPk.mockResolvedValue(ligne);

    await InscriptionService.envoyerCode(ADRESSE, { prenom: 'Awa' });

    expect(ligne.update).toHaveBeenCalledWith(
      expect.objectContaining({ jetonHash: null, jetonExpireLe: null, tentatives: 0 }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  5. Un jeton inventé
// ═══════════════════════════════════════════════════════════════════════════

describe('5 — un jeton inventé de la bonne longueur', () => {
  test('est refusé, et la comparaison est à temps constant', async () => {
    const vrai = crypto.randomBytes(32).toString('hex');
    mockFindByPk.mockResolvedValue(verification({
      jetonHash: hacher(vrai),
      jetonExpireLe: new Date(Date.now() + 10 * 60 * 1000),
    }));

    // Un préfixe correct ne doit pas se trahir par la durée : le service
    // compare les empreintes avec `crypto.timingSafeEqual`.
    const presqueBon = vrai.slice(0, 60) + 'abcd';
    await expect(InscriptionService.consommerJeton(ADRESSE, presqueBon))
      .rejects.toThrow(/vérification a expiré/i);

    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'src', 'services', 'inscription.service.js'),
      'utf8',
    );
    expect(source).toMatch(/timingSafeEqual/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  6. Force brute sur le code à six chiffres
// ═══════════════════════════════════════════════════════════════════════════

describe('6 — deviner le code', () => {
  test('cinq essais, puis il faut redemander un code', async () => {
    mockFindByPk.mockResolvedValue(verification({ tentatives: 5 }));

    await expect(InscriptionService.verifierCode(ADRESSE, '000000'))
      .rejects.toThrow(/trop d'essais/i);
  });

  test('chaque essai raté est compté', async () => {
    const ligne = verification({
      tentatives: 1,
      codeHash: await bcrypt.hash('654321', 4),
    });
    mockFindByPk.mockResolvedValue(ligne);

    await expect(InscriptionService.verifierCode(ADRESSE, '000000')).rejects.toThrow();

    // Sans ce compteur, un million d'essais suffisent — et une machine les
    // fait vite.
    expect(ligne.increment).toHaveBeenCalledWith('tentatives');
  });

  test('un code juste remet le compteur à zéro et remet un jeton', async () => {
    const ligne = verification({
      tentatives: 3,
      codeHash: await bcrypt.hash('654321', 4),
    });
    mockFindByPk.mockResolvedValue(ligne);

    const r = await InscriptionService.verifierCode(ADRESSE, '654321');

    expect(r.jetonEmail).toHaveLength(64);
    expect(ligne.update).toHaveBeenCalledWith(
      expect.objectContaining({ tentatives: 0, jetonHash: expect.any(String) }),
    );
    // Le jeton remis n'est pas stocké en clair : une lecture de la base ne
    // permet pas de s'inscrire.
    const ecrit = ligne.update.mock.calls[0][0];
    expect(ecrit.jetonHash).not.toBe(r.jetonEmail);
    expect(ecrit.jetonHash).toBe(hacher(r.jetonEmail));
  });

  test('un code ne peut pas être redemandé toutes les secondes', async () => {
    // Sinon la route devient un moyen d'inonder une boîte mail qu'on ne
    // possède pas — et de remettre le compteur d'essais à zéro à volonté.
    mockFindByPk.mockResolvedValue(verification({ updatedAt: new Date() }));

    await expect(InscriptionService.envoyerCode(ADRESSE))
      .rejects.toThrow(/patientez/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Et le métier, qui doit rester intact
// ═══════════════════════════════════════════════════════════════════════════

describe('le parcours légitime n\'est pas gêné', () => {
  test("l'inscription dit clairement qu'une adresse est déjà prise", async () => {
    // Volontaire, et c'est la ligne de partage avec M-01 : ici la personne
    // agit sur SA propre adresse et doit être renvoyée vers la connexion.
    // Le masquer casserait le parcours.
    mockUtilisateurFindOne.mockResolvedValue({ email: ADRESSE, compteSupprime: false });

    await expect(InscriptionService.envoyerCode(ADRESSE))
      .rejects.toThrow(/déjà associée à un compte/i);
  });

  test('et qu\'une adresse appartient à un compte supprimé', async () => {
    mockUtilisateurFindOne.mockResolvedValue({ email: ADRESSE, compteSupprime: true });

    await expect(InscriptionService.envoyerCode(ADRESSE))
      .rejects.toThrow(/compte supprimé/i);
  });

  test('un jeton valide ouvre bien la création du compte', async () => {
    const jeton = crypto.randomBytes(32).toString('hex');
    const ligne = verification({
      jetonHash: hacher(jeton),
      jetonExpireLe: new Date(Date.now() + 10 * 60 * 1000),
    });
    mockFindByPk.mockResolvedValue(ligne);

    await expect(InscriptionService.consommerJeton(ADRESSE, jeton)).resolves.toBeUndefined();
    expect(ligne.destroy).toHaveBeenCalled();
  });
});
