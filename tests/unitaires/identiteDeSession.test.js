/**
 * A-02 / A-08 — LE JETON D'ACCÈS SAIT DE QUELLE SESSION IL VIENT.
 *
 * Changer son mot de passe depuis l'application ne fermait AUCUNE session.
 * C'est le geste qu'on fait précisément quand on soupçonne un vol, et il ne
 * reprenait rien : le jeton de rafraîchissement de l'attaquant restait en
 * base, et il vit dix ans.
 *
 * L'autre chemin — `auth.service.changerMotDePasse`, celui du tableau de
 * bord — révoquait bien, et « mot de passe oublié » aussi. Seul le chemin
 * MOBILE, `/account/change-password`, était muet. C'était le plus utilisé.
 *
 * Pourquoi on ne pouvait pas simplement tout révoquer : l'application déjà
 * publiée en 1.0.0+12 serait partie à l'écran de connexion dans l'heure
 * suivant un changement de mot de passe. Le parcours de l'utilisateur doit
 * rester identique — il change son mot de passe et continue.
 *
 * La solution : un claim `sid` dans le jeton d'accès, qui désigne la ligne de
 * rafraîchissement de cette session-là. L'application ne lit jamais le
 * contenu du jeton — elle le stocke et le renvoie — donc l'ajouter ne casse
 * rien. On peut alors fermer toutes les AUTRES sessions et laisser celle qui
 * appelle ouverte.
 *
 * TOLÉRANCE POUR LES JETONS DÉJÀ EN CIRCULATION : un jeton émis avant ce
 * déploiement ne porte pas de `sid`. On ne révoque alors rien, et on
 * journalise. Comme un jeton d'accès vit une heure, la protection est pleine
 * une heure après le déploiement, sans déconnecter personne.
 */

const jwt = require('jsonwebtoken');

const mockUtilisateurFindByPk = jest.fn();
const mockRevoquerAutres = jest.fn();
const mockRevoquer = jest.fn();
const mockRevoquerParId = jest.fn();

jest.mock('../../src/models', () => ({
  Utilisateur: { findByPk: (...a) => mockUtilisateurFindByPk(...a), findOne: jest.fn() },
  UserOtp: { findOne: jest.fn(), destroy: jest.fn(), create: jest.fn() },
  Boutique: { update: jest.fn(), findOne: jest.fn() },
  Commande: { findOne: jest.fn() },
  TokenBlacklist: { create: jest.fn() },
  RefreshToken: { destroy: jest.fn() },
}));
jest.mock('../../src/services/refreshToken.service', () => ({
  revoquerAutres: (...a) => mockRevoquerAutres(...a),
  revoquer: (...a) => mockRevoquer(...a),
  revoquerParId: (...a) => mockRevoquerParId(...a),
}));
jest.mock('../../src/services/socket.service', () => ({
  couperSocketsUtilisateur: jest.fn(),
}));
jest.mock('../../src/services/resend.service', () => ({ sendOtpEmail: jest.fn() }));
jest.mock('../../src/services/stockage/upload.service', () => ({ uploadImage: jest.fn() }));
jest.mock('../../src/services/audit.service', () => ({ enregistrer: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../src/config/db', () => ({ transaction: jest.fn() }));

const bcrypt = require('bcryptjs');
const AccountService = require('../../src/services/account.service');
const logger = require('../../src/utils/logger');
const { jwtConfig } = require('../../src/config/security');

const UID = '33333333-0000-4000-8000-000000000003';
const SID = '44444444-0000-4000-8000-000000000004';
const ANCIEN = 'AncienMdp1!';

beforeEach(async () => {
  jest.clearAllMocks();
  mockUtilisateurFindByPk.mockResolvedValue({
    id: UID,
    mot_de_passe: await bcrypt.hash(ANCIEN, 4),
    update: jest.fn(),
  });
  mockRevoquerAutres.mockResolvedValue(2);
});

// ═══════════════════════════════════════════════════════════════════════════
//  Changer son mot de passe depuis l'application ferme les autres sessions
// ═══════════════════════════════════════════════════════════════════════════

describe('/account/change-password', () => {
  test('ferme les AUTRES sessions, pas celle qui appelle', async () => {
    const r = await AccountService.changePassword(UID, ANCIEN, 'NouveauMdp1!', {
      sessionId: SID,
    });

    expect(r.success).toBe(true);
    // Le point qui compte : le jeton de rafraîchissement du voleur tombe.
    expect(mockRevoquerAutres).toHaveBeenCalledWith(UID, SID);
  });

  test('ne touche à rien si l\'ancien mot de passe est faux', async () => {
    const r = await AccountService.changePassword(UID, 'PasLeBon1!', 'NouveauMdp1!', {
      sessionId: SID,
    });

    expect(r.success).toBe(false);
    expect(mockRevoquerAutres).not.toHaveBeenCalled();
  });

  test('un jeton émis avant le déploiement ne déconnecte personne', async () => {
    // Pas de `sid` : on ne sait pas quelle session épargner. Révoquer tout
    // enverrait l'application à l'écran de connexion — ce qu'on refuse. On
    // journalise, et une heure plus tard tous les jetons portent un `sid`.
    const r = await AccountService.changePassword(UID, ANCIEN, 'NouveauMdp1!', {});

    expect(r.success).toBe(true);
    expect(mockRevoquerAutres).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      'changement_mdp_sans_session',
      expect.objectContaining({ utilisateurId: UID }),
    );
  });

  test('le message dit à l\'utilisateur ce qui a été fermé', async () => {
    const r = await AccountService.changePassword(UID, ANCIEN, 'NouveauMdp1!', {
      sessionId: SID,
    });
    expect(r.message).toMatch(/session/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Le `sid` voyage dans le jeton d'accès
// ═══════════════════════════════════════════════════════════════════════════

describe('le claim sid', () => {
  test('est lisible dans un jeton signé, à côté des claims existants', () => {
    // Garde-fou de contrat : l'application mobile lit `utilisateur` dans le
    // CORPS de la réponse, jamais le contenu du jeton. Ajouter un claim est
    // donc sans effet pour elle — mais ce test fixe le nom du claim, parce
    // que trois endroits s'en servent.
    const jeton = jwt.sign(
      { id: UID, role: 'Acheteur', sid: SID },
      jwtConfig.secret,
      { expiresIn: jwtConfig.expiresIn },
    );
    const charge = jwt.verify(jeton, jwtConfig.secret, jwtConfig.optionsVerification);

    expect(charge.sid).toBe(SID);
    expect(charge.id).toBe(UID);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  A-08 — une déconnexion sans refreshToken ferme quand même la session
// ═══════════════════════════════════════════════════════════════════════════

describe('déconnexion', () => {
  // Chargé ici : ce service tire `socket.service` et `models` au moment de
  // l'appel, pas à l'import.
  const AuthService = require('../../src/services/auth.service');

  test('révoque le jeton de rafraîchissement transmis', async () => {
    await AuthService.logout('jeton-acces', new Date(), 'le-refresh', UID);
    expect(mockRevoquer).toHaveBeenCalledWith('le-refresh');
  });

  test('sans refreshToken, révoque la session désignée par le sid', async () => {
    // Un client qui se déconnecte sans envoyer son refresh ne mettait que
    // son jeton d'accès en liste noire : le refresh restait valable et la
    // session se rouvrait. La protection ne doit pas dépendre de la
    // politesse du client.
    await AuthService.logout('jeton-acces', new Date(), null, UID, SID);
    expect(mockRevoquerParId).toHaveBeenCalledWith(UID, SID);
  });
});
