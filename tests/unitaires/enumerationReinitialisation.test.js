/**
 * A-04 / A-10 — « MOT DE PASSE OUBLIÉ » NE DIT PAS QUI EST INSCRIT.
 *
 * `forgotPassword` était déjà prudent : « Si cet email existe, un code OTP a
 * été envoyé », la même phrase pour tout le monde. Mais `resetPassword`
 * répondait « Email introuvable » pour une adresse inconnue et « Code OTP
 * invalide ou expiré » pour une adresse inscrite. Le même oracle que M-01 à
 * la connexion, en une requête, et sans même avoir besoin d'un code.
 *
 * A-10, trouvé au même endroit : les adresses sont stockées en minuscules et
 * ces deux méthodes interrogeaient `where: { email }` sans normaliser.
 * « Foo@Bar.com » ne trouvait personne, répondait « Si cet email existe… » et
 * n'envoyait rien. La personne attendait un message qui ne partirait jamais.
 * Partout ailleurs le projet fait `.trim().toLowerCase()`.
 */

const bcrypt = require('bcryptjs');

const mockUtilisateurFindOne = jest.fn();
const mockOtpFindOne = jest.fn();
const mockOtpCreate = jest.fn();
const mockEnvoiOtp = jest.fn();

jest.mock('../../src/models', () => ({
  Utilisateur: { findOne: (...a) => mockUtilisateurFindOne(...a), findByPk: jest.fn() },
  UserOtp: {
    findOne: (...a) => mockOtpFindOne(...a),
    create: (...a) => mockOtpCreate(...a),
    destroy: jest.fn(),
  },
  Boutique: { update: jest.fn() },
  Commande: { findOne: jest.fn() },
  TokenBlacklist: { create: jest.fn() },
  RefreshToken: { destroy: jest.fn() },
}));
jest.mock('../../src/services/refreshToken.service', () => ({
  revoquerTout: jest.fn().mockResolvedValue(1),
  revoquerAutres: jest.fn().mockResolvedValue(0),
}));
jest.mock('../../src/services/socket.service', () => ({
  couperSocketsUtilisateur: jest.fn(),
}));
jest.mock('../../src/services/resend.service', () => ({
  sendOtpEmail: (...a) => mockEnvoiOtp(...a),
}));
jest.mock('../../src/services/stockage/upload.service', () => ({ uploadImage: jest.fn() }));
jest.mock('../../src/services/audit.service', () => ({ enregistrer: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../src/config/db', () => ({ transaction: jest.fn() }));

const AccountService = require('../../src/services/account.service');

const UID = '55555555-0000-4000-8000-000000000005';
const CODE = '654321';

beforeEach(() => {
  jest.clearAllMocks();
  mockEnvoiOtp.mockResolvedValue(true);
});

// ═══════════════════════════════════════════════════════════════════════════
//  Les deux réponses ne se distinguent pas
// ═══════════════════════════════════════════════════════════════════════════

describe('resetPassword — énumération', () => {
  test('une adresse inconnue reçoit le message du code invalide', async () => {
    mockUtilisateurFindOne.mockResolvedValue(null);

    const r = await AccountService.resetPassword('inconnu@exemple.test', CODE, 'NouveauMdp1!');

    expect(r.success).toBe(false);
    // Et surtout : rien qui désigne l'absence du compte.
    expect(JSON.stringify(r)).not.toMatch(/introuvable|inexistant|aucun compte/i);
  });

  test('inconnue et code faux donnent exactement la même phrase', async () => {
    mockUtilisateurFindOne.mockResolvedValue(null);
    const inconnue = await AccountService.resetPassword('inconnu@exemple.test', CODE, 'NouveauMdp1!');

    mockUtilisateurFindOne.mockResolvedValue({ id: UID, email: 'vrai@exemple.test', update: jest.fn() });
    mockOtpFindOne.mockResolvedValue({
      otpHash: await bcrypt.hash('111111', 4),
      destroy: jest.fn(),
    });
    const codeFaux = await AccountService.resetPassword('vrai@exemple.test', CODE, 'NouveauMdp1!');

    // Deux chemins, un seul message : l'oracle est fermé.
    expect(inconnue.message).toBe(codeFaux.message);
  });

  test('un compte supprimé est traité comme une adresse inconnue', async () => {
    mockUtilisateurFindOne.mockResolvedValue({
      id: UID, email: 'supprime@exemple.test', compteSupprime: true, update: jest.fn(),
    });

    const r = await AccountService.resetPassword('supprime@exemple.test', CODE, 'NouveauMdp1!');

    expect(r.success).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/supprim/i);
  });

  test('un code juste réinitialise toujours le mot de passe', async () => {
    // Le correctif ne doit pas casser le parcours : qui a reçu son code
    // change bien son mot de passe.
    const utilisateur = { id: UID, email: 'vrai@exemple.test', update: jest.fn() };
    mockUtilisateurFindOne.mockResolvedValue(utilisateur);
    mockOtpFindOne.mockResolvedValue({
      otpHash: await bcrypt.hash(CODE, 4),
      destroy: jest.fn(),
    });

    const r = await AccountService.resetPassword('vrai@exemple.test', CODE, 'NouveauMdp1!');

    expect(r.success).toBe(true);
    expect(utilisateur.update).toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  L'adresse est normalisée, comme partout ailleurs
// ═══════════════════════════════════════════════════════════════════════════

describe('normalisation de l\'adresse', () => {
  test('forgotPassword trouve le compte malgré les majuscules', async () => {
    const utilisateur = { id: UID, email: 'client@exemple.test', nom: 'Diop' };
    mockUtilisateurFindOne.mockResolvedValue(utilisateur);
    mockOtpCreate.mockResolvedValue({});

    await AccountService.forgotPassword('  Client@Exemple.Test  ');

    // Les adresses sont stockées en minuscules : sans normalisation, la
    // requête ne trouvait personne et aucun e-mail ne partait.
    expect(mockUtilisateurFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'client@exemple.test' } }),
    );
    expect(mockEnvoiOtp).toHaveBeenCalled();
  });

  test('resetPassword cherche la même adresse normalisée', async () => {
    mockUtilisateurFindOne.mockResolvedValue(null);

    await AccountService.resetPassword(' Client@Exemple.Test ', CODE, 'NouveauMdp1!');

    expect(mockUtilisateurFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'client@exemple.test' } }),
    );
  });

  test('la réponse de forgotPassword reste la même phrase pour une adresse inconnue', async () => {
    mockUtilisateurFindOne.mockResolvedValue(null);

    const r = await AccountService.forgotPassword('personne@exemple.test');

    expect(r.success).toBe(true);
    expect(r.message).toMatch(/si cet email existe/i);
    expect(mockEnvoiOtp).not.toHaveBeenCalled();
  });
});
