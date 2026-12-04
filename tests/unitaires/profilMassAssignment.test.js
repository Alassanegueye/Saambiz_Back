/**
 * MISE À JOUR DU PROFIL — ce que le serveur refuse de laisser l'acheteur
 * s'attribuer lui-même (mass assignment).
 *
 * `updateProfile` est appelé par l'application avec un corps JSON. Un client
 * forgé (curl) peut y glisser tout ce qu'il veut : `role: 'admin'`,
 * `verifie: true`, `statut: 'actif'`, `vendeurId`, voire `mot_de_passe`.
 * Le serveur ne doit écrire QUE les champs de profil — pas les attributs
 * d'autorité ni les identifiants.
 *
 * L'audit du 23 novembre 2026 a vérifié par lecture que `updateProfile`
 * déstructure une liste blanche fixe (account.service.js:53-54) et ne passe
 * à `update()` que ces champs. Aucun test ne l'exerçait : ce fichier le fait,
 * en rejouant l'attaque. Si quelqu'un remplace la liste blanche par un
 * `...data` complaisant, ce test casse.
 */

const mockUtilisateurFindByPk = jest.fn();
const mockUtilisateurFindOne = jest.fn();

const mockModeleFactice = () => ({
  findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(),
  create: jest.fn(), update: jest.fn(), destroy: jest.fn(), count: jest.fn(),
  belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(),
  belongsToMany: jest.fn(), addHook: jest.fn(), sync: jest.fn(),
});

jest.mock('../../src/config/db', () => ({
  define: () => mockModeleFactice(),
  // `updateProfile` ouvre une transaction sans rappel : await transaction().
  transaction: async () => ({ commit: jest.fn(), rollback: jest.fn() }),
  query: jest.fn(),
  fn: (...a) => ({ fn: a }), col: (...a) => ({ col: a }), literal: (...a) => ({ literal: a }),
  authenticate: jest.fn(),
  QueryTypes: { SELECT: 'SELECT' },
}));

jest.mock('../../src/models', () => ({
  Utilisateur: {
    findByPk: (...a) => mockUtilisateurFindByPk(...a),
    findOne: (...a) => mockUtilisateurFindOne(...a),
  },
  Boutique: { findByPk: jest.fn(), findOne: jest.fn() },
  UserOtp: {}, Commande: {}, TokenBlacklist: {}, RefreshToken: {},
}));

jest.mock('../../src/services/resend.service', () => ({ sendOtpEmail: jest.fn() }));
jest.mock('../../src/services/stockage/upload.service', () => ({ uploadImage: jest.fn() }));
jest.mock('../../src/services/audit.service', () => ({ enregistrer: jest.fn(), journaliser: jest.fn() }));

const AccountService = require('../../src/services/account.service');

const USER_ID = 'cccccccc-0000-4000-8000-00000000000c';

/** L'utilisateur en base, avec un rôle et un statut qu'on cherchera à forcer. */
function utilisateurEnBase() {
  const self = {
    id: USER_ID,
    nom: 'Diallo', prenom: 'Awa',
    email: 'awa@exemple.sn', telephone: '+221771234567',
    adresse: 'Dakar', ville: 'Dakar', photoProfil: null,
    role: 'acheteur', verifie: false, statut: 'actif', vendeurId: null,
    mot_de_passe: 'hash-secret',
    update: jest.fn().mockImplementation(function (champs) { Object.assign(self, champs); return self; }),
    toJSON() { return { ...self }; },
  };
  return self;
}

beforeEach(() => {
  mockUtilisateurFindByPk.mockReset();
  mockUtilisateurFindOne.mockReset();
  mockUtilisateurFindOne.mockResolvedValue(null);
});

describe('updateProfile — anti mass assignment', () => {
  const CHAMPS_INTERDITS = ['role', 'verifie', 'statut', 'vendeurId', 'mot_de_passe', 'id'];

  it('ignore role/verifie/statut/vendeurId/mot_de_passe envoyés par un client forgé', async () => {
    const u = utilisateurEnBase();
    mockUtilisateurFindByPk.mockResolvedValue(u);

    const res = await AccountService.updateProfile({
      userId: USER_ID,
      data: {
        nom: 'Ba', prenom: 'Awa',
        // La charge utile hostile :
        role: 'admin', verifie: true, statut: 'suspendu',
        vendeurId: 'zzzz', mot_de_passe: 'nouveau', id: 'autre-id',
      },
    });

    expect(res.success).toBe(true);

    // 1) update() n'a reçu AUCUN champ d'autorité ni identifiant.
    expect(u.update).toHaveBeenCalledTimes(1);
    const champsEcrits = Object.keys(u.update.mock.calls[0][0]);
    for (const interdit of CHAMPS_INTERDITS) {
      expect(champsEcrits).not.toContain(interdit);
    }

    // 2) Les attributs sensibles en base n'ont pas bougé.
    expect(u.role).toBe('acheteur');
    expect(u.verifie).toBe(false);
    expect(u.statut).toBe('actif');
    expect(u.vendeurId).toBeNull();
    expect(u.mot_de_passe).toBe('hash-secret');

    // 3) Le champ de profil légitime, lui, est bien passé.
    expect(u.nom).toBe('Ba');
  });

  it('n\'écrit que la liste blanche des champs de profil', async () => {
    const u = utilisateurEnBase();
    mockUtilisateurFindByPk.mockResolvedValue(u);

    await AccountService.updateProfile({
      userId: USER_ID,
      data: { nom: 'Sow', prenom: 'Awa', adresse: 'Thiès', ville: 'Thiès', role: 'admin' },
    });

    const champsEcrits = Object.keys(u.update.mock.calls[0][0]).sort();
    expect(champsEcrits).toEqual(
      ['adresse', 'email', 'nom', 'photoProfil', 'prenom', 'telephone', 'ville'].sort(),
    );
  });
});
