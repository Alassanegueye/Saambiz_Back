/**
 * L'application mobile n'ouvre pas de session d'administration.
 *
 * Avant, le serveur délivrait les jetons à n'importe quel rôle et c'est
 * l'écran de connexion qui affichait « ce type de compte ne peut pas se
 * connecter » — trop tard : la session était ouverte et ses jetons écrits sur
 * le téléphone. Ce que ce fichier retient :
 *
 *  - un compte d'administration qui donne le BON mot de passe depuis
 *    l'application n'obtient aucun jeton, et le serveur dit pourquoi ;
 *  - le même compte, depuis un navigateur (portail), entre normalement ;
 *  - acheteurs et vendeurs ne sont pas touchés.
 */
const bcrypt = require('bcryptjs');

const mockUtilisateurFindOne = jest.fn();

const mockModeleFactice = () => ({
  findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(),
  create: jest.fn(), update: jest.fn(), destroy: jest.fn(), count: jest.fn(),
  belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(),
  belongsToMany: jest.fn(), addHook: jest.fn(), sync: jest.fn(),
});

jest.mock('../../src/config/db', () => ({
  define: () => mockModeleFactice(),
  transaction: async (rappel) => {
    const t = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
    if (typeof rappel === 'function') return rappel(t);
    return t;
  },
  query: jest.fn(),
  fn: (...a) => ({ fn: a }), col: (...a) => ({ col: a }), literal: (...a) => ({ literal: a }),
  authenticate: jest.fn(),
  QueryTypes: { SELECT: 'SELECT' },
}));

jest.mock('../../src/models', () => ({
  Utilisateur: { findOne: (...a) => mockUtilisateurFindOne(...a), findByPk: jest.fn(), update: jest.fn(), create: jest.fn() },
  TokenBlacklist: { findOne: jest.fn(), create: jest.fn(), destroy: jest.fn() },
  Boutique: { findOne: jest.fn(), create: jest.fn() },
  Abonnement: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() },
  UserOtp: { findOne: jest.fn(), create: jest.fn(), destroy: jest.fn() },
  Permission: { findAll: jest.fn() },
  Menu: { findAll: jest.fn() },
  RefreshToken: { create: jest.fn(), findOne: jest.fn(), findAll: jest.fn(), update: jest.fn(), destroy: jest.fn() },
}));

const AuthService = require('../../src/services/auth.service');
const { estAppelApplicationMobile, refusDeRoleDansApplication } = require('../../src/utils/clientAppel');

const MOT_DE_PASSE = 'MotDePasse1!';
const HASH = bcrypt.hashSync(MOT_DE_PASSE, 4);

const compte = (role) => ({
  id: 'u1',
  prenom: 'Balla',
  nom: 'GUEYE',
  email: 'balla@exemple.test',
  role,
  statut: 'actif',
  compteSupprime: false,
  mot_de_passe: HASH,
  abonnements: [],
  toJSON() { return { id: this.id, role: this.role }; },
});

/** Une session ouverte coûte des jetons : on la double pour la compter. */
let ouvrirSession;
beforeEach(() => {
  mockUtilisateurFindOne.mockReset();
  ouvrirSession = jest
    .spyOn(AuthService, 'ouvrirSession')
    .mockResolvedValue({ success: true, token: 'jeton', refreshToken: 'refresh' });
});
afterEach(() => ouvrirSession.mockRestore());

const connexion = (role, depuisApplication) => {
  mockUtilisateurFindOne.mockResolvedValue(compte(role));
  return AuthService.login(
    { identifiant: 'balla@exemple.test', mot_de_passe: MOT_DE_PASSE },
    { applicationMobile: depuisApplication },
  );
};

describe('depuis l’application mobile', () => {
  it('un administrateur au bon mot de passe n’obtient AUCUN jeton', async () => {
    const r = await connexion('Admin', true);

    expect(r.success).toBe(false);
    expect(r.interdit).toBe(true);
    // Le cœur du sujet : la session n'a jamais été ouverte.
    expect(ouvrirSession).not.toHaveBeenCalled();
    expect(r.token).toBeUndefined();
    expect(r.refreshToken).toBeUndefined();
  });

  it('le serveur dit pourquoi, et où aller', async () => {
    const r = await connexion('SuperAdmin', true);

    expect(r.error).toMatch(/administration/i);
    expect(r.error).toMatch(/portail/i);
  });

  it('un rôle inconnu de l’application est refusé lui aussi', async () => {
    const r = await connexion('Livreur', true);

    expect(r.interdit).toBe(true);
    expect(ouvrirSession).not.toHaveBeenCalled();
  });

  it('un acheteur et un vendeur entrent normalement', async () => {
    expect((await connexion('Acheteur', true)).success).toBe(true);
    expect((await connexion('Vendeur', true)).success).toBe(true);
    expect(ouvrirSession).toHaveBeenCalledTimes(2);
  });
});

describe('depuis un navigateur (portail d’administration)', () => {
  it('l’administrateur entre comme avant', async () => {
    const r = await connexion('Admin', false);

    expect(r.success).toBe(true);
    expect(ouvrirSession).toHaveBeenCalled();
  });
});

describe('reconnaître l’application', () => {
  const requete = (entetes) => ({ get: (nom) => entetes[nom.toLowerCase()] });

  it('X-Client: mobile suffit', () => {
    expect(estAppelApplicationMobile(requete({ 'x-client': 'Mobile' }))).toBe(true);
  });

  it('les versions déjà installées sont reconnues à leur X-App-Version', () => {
    expect(estAppelApplicationMobile(requete({ 'x-app-version': '1.0.0' }))).toBe(true);
  });

  it('un navigateur n’envoie ni l’un ni l’autre', () => {
    expect(estAppelApplicationMobile(requete({ 'user-agent': 'Mozilla/5.0' }))).toBe(false);
    expect(estAppelApplicationMobile(undefined)).toBe(false);
    expect(estAppelApplicationMobile({})).toBe(false);
  });

  it('un acheteur et un vendeur ne sont jamais refusés', () => {
    expect(refusDeRoleDansApplication('Acheteur')).toBeNull();
    expect(refusDeRoleDansApplication('Vendeur')).toBeNull();
  });
});
