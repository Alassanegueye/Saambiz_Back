/**
 * R-03 — « ACTIVER » UN COMPTE SUPPRIMÉ NE DOIT PAS ÊTRE POSSIBLE.
 *
 * `activerVendeur` et `activerAcheteur` faisaient `update({ statut: 'actif' })`
 * sans jamais regarder `compteSupprime`. Un compte fermé par son titulaire puis
 * « activé » depuis le back-office se retrouvait donc avec
 * `compteSupprime = true` ET `statut = 'actif'` — un état que rien dans le code
 * n'attend.
 *
 * ## Pourquoi cet état incohérent coûtait cher
 *
 * `checkActiveUser` refuse ce compte sur sa branche « supprimé » et joint
 * `statut: req.user.statut ?? null` à sa réponse. L'application mobile
 * s'appuyait sur ce champ pour décider de fermer la session : un `statut` valant
 * `'actif'` lui faisait IGNORER le refus, et le compte supprimé revoyait « Ce
 * compte a été supprimé. » sur chaque écran du catalogue pendant toute la vie de
 * son jeton d'accès — une heure, sans issue. Le mobile aiguille désormais sur le
 * `code`, ce qui le protège ; mais la cause est ici, et elle laisse des lignes
 * incohérentes en base.
 *
 * ## Refuser, et non effacer `compteSupprime`
 *
 * Réactiver silencieusement reviendrait à ressusciter un compte dont le
 * titulaire a demandé la fermeture — un droit que Google Play exige d'offrir —
 * et dont l'adresse e-mail et le numéro sont réservés par cette fermeture. Le
 * refus est explicite et dit pourquoi, afin que l'administrateur sache qu'il ne
 * s'agit pas d'une suspension.
 */

jest.mock('../../src/models', () => ({
  Utilisateur: { findOne: jest.fn() },
  Produit: {},
  Categorie: {},
  Abonnement: {},
  Paiement: {},
  Boutique: {},
  Signalement: {},
  Notification: { create: jest.fn().mockResolvedValue({}) },
  Commande: {},
  LigneCommande: {},
}));
jest.mock('../../src/config/db', () => ({ transaction: jest.fn() }));
jest.mock('../../src/services/resend.service', () => ({
  sendAccesUtilisateurEmail: jest.fn(),
  sendCertificationEmail: jest.fn(),
}));
jest.mock('../../src/services/categories/categorieAdmin.service', () => ({}));
// `_prevenir` fait un `require` paresseux du service de notifications, qui tire
// le socket puis les modèles réels : simulé ici pour que le test reste unitaire.
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const { Utilisateur } = require('../../src/models');
const AdminService = require('../../src/services/admin/admin.service');
const { ConflictError, NotFoundError } = require('../../src/errors/AppError');

/** Une ligne utilisateur, telle que `findOne` la rend. */
function ligne({ role, compteSupprime = false, statut = 'inactif' }) {
  return {
    id: 'u-1',
    role,
    statut,
    compteSupprime,
    update: jest.fn().mockImplementation(async (champs) => Object.assign(ligne, champs)),
  };
}

beforeEach(() => {
  Utilisateur.findOne.mockReset();
});

describe.each([
  ['activerVendeur', 'Vendeur'],
  ['activerAcheteur', 'Acheteur'],
])('%s', (methode, role) => {
  test('refuse un compte supprimé par son titulaire, et n’écrit RIEN', async () => {
    const compte = ligne({ role, compteSupprime: true, statut: 'inactif' });
    Utilisateur.findOne.mockResolvedValue(compte);

    await expect(AdminService[methode]('u-1')).rejects.toThrow(ConflictError);
    // Le point qui compte : aucune écriture. Sans cela on laisserait la ligne
    // dans l'état incohérent que ce test existe pour interdire.
    expect(compte.update).not.toHaveBeenCalled();
  });

  test('refuse aussi quand le statut a DÉJÀ été remis à « actif »', async () => {
    // L'état que l'ancien code produisait. Une seconde activation ne doit pas
    // le valider après coup.
    const compte = ligne({ role, compteSupprime: true, statut: 'actif' });
    Utilisateur.findOne.mockResolvedValue(compte);

    await expect(AdminService[methode]('u-1')).rejects.toThrow(ConflictError);
    expect(compte.update).not.toHaveBeenCalled();
  });

  test('le refus dit que le compte a été SUPPRIMÉ, pas suspendu', async () => {
    const compte = ligne({ role, compteSupprime: true });
    Utilisateur.findOne.mockResolvedValue(compte);

    await expect(AdminService[methode]('u-1')).rejects.toThrow(/supprimé/i);
  });

  test('réactive normalement un compte seulement SUSPENDU', async () => {
    // Le comportement d'origine, qui ne doit pas changer : c'est le geste
    // courant du back-office.
    const compte = ligne({ role, compteSupprime: false, statut: 'inactif' });
    Utilisateur.findOne.mockResolvedValue(compte);

    const res = await AdminService[methode]('u-1');

    expect(compte.update).toHaveBeenCalledWith({ statut: 'actif' });
    expect(res.message).toMatch(/activ|réactiv/i);
  });

  test('un compte introuvable reste un 404, pas un conflit', async () => {
    Utilisateur.findOne.mockResolvedValue(null);
    await expect(AdminService[methode]('inconnu')).rejects.toThrow(NotFoundError);
  });
});
