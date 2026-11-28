/**
 * A-05 / A-06 — UN COMPTE FERMÉ N'A PLUS D'ACCÈS, TOUT DE SUITE.
 *
 * Deux trous se complétaient.
 *
 * A-05 : suspendre un compte depuis le back-office ne fermait pas ses
 * sessions. Sa ligne de rafraîchissement restait vivante en base et son
 * socket ouvert continuait de recevoir messages et notifications.
 * `/auth/refresh` refuse bien et révoque — mais seulement quand le compte
 * revient. D'ici là, son jeton d'accès (une heure) marchait encore.
 *
 * A-06 : trois routeurs authentifiés — `acheteurs`, `device-token`,
 * `signalements` — ne posaient pas `checkActiveUser`, là où onze autres le
 * font. Avec un jeton obtenu avant la suspension ou la suppression, un compte
 * fermé continuait donc de parcourir l'accueil personnalisé, sa liste de
 * conversations et son tableau de bord, d'enregistrer un jeton d'appareil
 * FCM — donc de recevoir des notifications — et de déposer des signalements.
 *
 * A-06 se vérifie en LISANT LES FICHIERS DE ROUTES, pas en les important.
 * Même raison que `migrationsTables.test.js`, qui lit le SQL au lieu
 * d'interroger PostgreSQL : importer un routeur tire tout le graphe de
 * l'application — modèles, services, SDK — et coûte des dizaines de secondes.
 * La règle qu'on veut retenir est de toute façon syntaxique : un fichier qui
 * exige une session doit aussi vérifier le statut du compte.
 */

const fs = require('fs');
const path = require('path');

const DOSSIER_ROUTES = path.join(__dirname, '..', '..', 'src', 'routes');

/** Tous les fichiers de routes, y compris ceux des sous-dossiers. */
function fichiersDeRoutes(dossier = DOSSIER_ROUTES, trouves = []) {
  for (const entree of fs.readdirSync(dossier, { withFileTypes: true })) {
    const complet = path.join(dossier, entree.name);
    if (entree.isDirectory()) fichiersDeRoutes(complet, trouves);
    else if (entree.name.endsWith('.route.js')) trouves.push(complet);
  }
  return trouves;
}

const source = (fichier) => fs.readFileSync(fichier, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Le nom sous lequel ce fichier importe `auth.middleware`, s'il l'importe. */
function nomAuth(code) {
  const m = code.match(/const\s+(\w+)\s*=\s*require\([^)]*auth\.middleware[^)]*\)/);
  return m ? m[1] : null;
}

/** Idem pour `checkActiveUser.middleware`. */
function nomStatut(code) {
  const m = code.match(/const\s+(\w+)\s*=\s*require\([^)]*checkActiveUser\.middleware[^)]*\)/);
  return m ? m[1] : null;
}

const relatif = (f) => path.relative(path.join(__dirname, '..', '..'), f);

// ═══════════════════════════════════════════════════════════════════════════
//  A-06 — tout fichier de routes qui exige une session vérifie le statut
// ═══════════════════════════════════════════════════════════════════════════

describe('A-06 — les routeurs authentifiés vérifient le statut du compte', () => {
  const fichiers = fichiersDeRoutes();

  test('il y a bien des fichiers de routes à examiner', () => {
    expect(fichiers.length).toBeGreaterThan(10);
  });

  for (const fichier of fichiers) {
    const code = source(fichier);
    const auth = nomAuth(code);
    // `auth.route.js` est le parcours d'authentification lui-même : se
    // déconnecter et changer son mot de passe doivent rester possibles pour
    // un compte désactivé, sinon il ne peut plus rien faire du tout.
    if (!auth || fichier.endsWith('auth.route.js')) continue;

    test(`${relatif(fichier)} : le statut du compte est vérifié`, () => {
      const statut = nomStatut(code);
      expect(statut).toBeTruthy();

      // Posé globalement (`router.use(...)`) : toutes les routes du fichier
      // en héritent, rien de plus à vérifier.
      const poseGlobalement = new RegExp(`router\\.use\\(\\s*${statut}\\s*\\)`).test(code);
      if (poseGlobalement) return;

      // Sinon, chaque route qui nomme le middleware d'authentification doit
      // nommer aussi celui du statut, sur la même déclaration.
      const declarations = code.match(
        /router\.(get|post|put|patch|delete)\([\s\S]*?\);/g,
      ) || [];
      for (const declaration of declarations) {
        if (!new RegExp(`\\b${auth}\\b`).test(declaration)) continue;
        expect(declaration).toMatch(new RegExp(`\\b${statut}\\b`));
      }
    });
  }

  test("l'accueil ouvert aux invités reste ouvert", () => {
    // Ces deux routes sont déclarées AVANT le `router.use(authMiddleware)` et
    // utilisent `authOptionnel` : un visiteur sans compte doit continuer à
    // voir des boutiques. Le correctif ne doit pas les fermer.
    const code = source(path.join(DOSSIER_ROUTES, 'acheteurs', 'acheteurs.route.js'));
    const avantLaSession = code.split(/router\.use\(\s*authMiddleware\s*\)/)[0];

    expect(avantLaSession).toMatch(/accueil-personnalise/);
    expect(avantLaSession).toMatch(/accueil-section/);

    // Aucune de ces routes n'exige de compte ouvert : on regarde les
    // DÉCLARATIONS de route, pas le texte du fichier — la ligne
    // `const checkActiveUser = require(...)` vit forcément tout en haut.
    const declarations = avantLaSession.match(/router\.(get|post|put|patch|delete)\([\s\S]*?\);/g) || [];
    expect(declarations.length).toBeGreaterThanOrEqual(2);
    for (const declaration of declarations) {
      expect(declaration).toMatch(/authOptionnel/);
      expect(declaration).not.toMatch(/checkActiveUser/);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  `checkActiveUser` lui-même : une valeur absente n'est pas une suspension
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Le modèle déclare `statut: ENUM('actif','inactif')` avec `defaultValue:
 * 'actif'` mais SANS `allowNull: false` : une ligne à NULL est donc possible
 * en base. Le middleware lisait « tout ce qui n'est pas `'actif'` », donc il
 * aurait refusé un tel compte — et depuis qu'il est posé sur le routeur
 * `acheteurs`, cela veut dire le CATALOGUE ENTIER : liste des produits, liste
 * des boutiques, fiche produit, boutiques proches.
 *
 * La bonne réponse n'est pas d'aller vérifier en production qu'il n'y a zéro
 * ligne à NULL, c'est de lire l'absence comme « actif » — ce que
 * `src/utils/formatUser.js` fait déjà, avec le même raisonnement écrit noir
 * sur blanc : « le défaut du modèle est actif, une valeur absente ne doit pas
 * se lire comme une suspension ».
 */
describe('checkActiveUser — lecture du statut', () => {
  const checkActiveUser = require('../../src/middlewares/checkActiveUser.middleware');

  /** Fausse réponse Express qui retient ce qu'on lui a donné. */
  function reponse() {
    const res = {
      code: null,
      corps: null,
      status(c) { this.code = c; return this; },
      json(b) { this.corps = b; return this; },
    };
    return res;
  }

  const appeler = (user) => {
    const res = reponse();
    const suivant = jest.fn();
    checkActiveUser({ user }, res, suivant);
    return { res, suivant };
  };

  test('un compte actif passe', () => {
    const { suivant, res } = appeler({ id: 'u1', statut: 'actif' });
    expect(suivant).toHaveBeenCalled();
    expect(res.code).toBeNull();
  });

  test('un statut ABSENT passe aussi — ce n\'est pas une suspension', () => {
    // Le cas qui refusait tout le catalogue à une ligne mal remplie.
    for (const statut of [null, undefined, '']) {
      const { suivant } = appeler({ id: 'u1', statut });
      expect(suivant).toHaveBeenCalled();
    }
  });

  test('un compte inactif est refusé en 403', () => {
    const { res, suivant } = appeler({ id: 'u1', statut: 'inactif' });
    expect(suivant).not.toHaveBeenCalled();
    expect(res.code).toBe(403);
  });

  test('le 403 porte un code applicatif stable', () => {
    // Le client ne doit pas avoir à reconnaître ce refus au TEXTE du
    // message : une reformulation côté serveur casserait son aiguillage.
    const { res } = appeler({ id: 'u1', statut: 'inactif' });
    expect(res.corps.code).toBe('COMPTE_DESACTIVE');
    expect(res.corps.success).toBe(false);
  });

  test('un compte supprimé par son titulaire a son propre code', () => {
    // L'application n'a pas à l'envoyer « contacter le support » : son compte
    // n'existe plus, il doit en ouvrir un autre.
    const { res, suivant } = appeler({ id: 'u1', statut: 'actif', compteSupprime: true });
    expect(suivant).not.toHaveBeenCalled();
    expect(res.code).toBe(403);
    expect(res.corps.code).toBe('COMPTE_SUPPRIME');
  });

  test('sans utilisateur du tout, c\'est 401 et non 403', () => {
    const { res } = appeler(undefined);
    expect(res.code).toBe(401);
    expect(res.corps.success).toBe(false);
  });

  test('le modèle interdit désormais un statut absent', () => {
    // Ceinture, en plus de la lecture défensive. Lu dans le fichier : ce
    // test-ci mocke `config/db`, donc importer le modèle n'est pas possible.
    const modele = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'models', 'utilisateur.model.js'),
      'utf8',
    );
    const declaration = modele.match(/statut:\s*\{[\s\S]*?\}/)[0];
    expect(declaration).toMatch(/allowNull:\s*false/);
  });

  test('et une migration remplit les lignes existantes', () => {
    // Sans ce remplissage, `ALTER COLUMN … SET NOT NULL` échouerait sur une
    // base qui contient déjà des NULL, et `bootstrap.js` refuserait de
    // démarrer le serveur — le conteneur redémarrerait en boucle.
    const sql = fs.readFileSync(
      path.join(__dirname, '..', '..', 'migrations', '20261128_statut_non_nul.sql'),
      'utf8',
    );
    expect(sql).toMatch(/UPDATE utilisateur SET statut = 'actif' WHERE statut IS NULL/);
    expect(sql.indexOf('UPDATE utilisateur')).toBeLessThan(sql.indexOf('SET NOT NULL'));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  A-05 — la suspension ferme les sessions ouvertes
// ═══════════════════════════════════════════════════════════════════════════

const mockFindOne = jest.fn();
const mockRevoquerTout = jest.fn();
const mockCouperSockets = jest.fn();

// Mocks explicites, pas d'import du graphe réel : `require('src/models')`
// ouvre Sequelize et pèse des dizaines de secondes sur une machine chargée.
jest.mock('../../src/models', () => {
  const modele = () => ({
    findOne: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(), create: jest.fn(),
    update: jest.fn(), destroy: jest.fn(), count: jest.fn(), sum: jest.fn(),
  });
  return {
    Utilisateur: { ...modele(), findOne: (...a) => mockFindOne(...a) },
    Produit: modele(), Categorie: modele(), Abonnement: modele(), Paiement: modele(),
    Boutique: modele(), Signalement: modele(), Notification: modele(),
    Commande: modele(), LigneCommande: modele(),
  };
});
jest.mock('../../src/config/db', () => ({
  transaction: jest.fn(), query: jest.fn(), define: jest.fn(),
  fn: jest.fn(), col: jest.fn(), literal: jest.fn(),
}));
jest.mock('../../src/services/refreshToken.service', () => ({
  revoquerTout: (...a) => mockRevoquerTout(...a),
}));
jest.mock('../../src/services/socket.service', () => ({
  couperSocketsUtilisateur: (...a) => mockCouperSockets(...a),
}));
jest.mock('../../src/services/notifications/notification.service', () => ({
  creerNotification: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../src/services/categories/categorieAdmin.service', () => ({}));
jest.mock('../../src/services/resend.service', () => ({
  sendAccesUtilisateurEmail: jest.fn(), sendCertificationEmail: jest.fn(),
}));
jest.mock('../../src/services/stockage/upload.service', () => ({
  urlLecture: jest.fn(), uploadImage: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(),
}));

describe('A-05 — suspendre un compte ferme ses sessions', () => {
  const AdminService = require('../../src/services/admin/admin.service');
  const UID = '66666666-0000-4000-8000-000000000006';

  beforeEach(() => {
    mockRevoquerTout.mockReset().mockResolvedValue(2);
    mockCouperSockets.mockReset();
    mockFindOne.mockReset().mockResolvedValue({
      id: UID, role: 'Vendeur', update: jest.fn().mockResolvedValue(true),
    });
  });

  test('un vendeur suspendu perd ses sessions et son fil temps réel', async () => {
    await AdminService.suspendreVendeur(UID);

    // Sans cela, le vendeur suspendu gardait un jeton de rafraîchissement
    // vivant et un socket ouvert.
    expect(mockRevoquerTout).toHaveBeenCalledWith(UID);
    expect(mockCouperSockets).toHaveBeenCalledWith(UID);
  });

  test('un acheteur suspendu aussi', async () => {
    mockFindOne.mockResolvedValue({
      id: UID, role: 'Acheteur', update: jest.fn().mockResolvedValue(true),
    });

    await AdminService.suspendreAcheteur(UID);

    expect(mockRevoquerTout).toHaveBeenCalledWith(UID);
    expect(mockCouperSockets).toHaveBeenCalledWith(UID);
  });

  test('une réactivation ne ferme rien', async () => {
    // Réactiver, c'est rendre l'accès : il n'y a aucune session à couper, et
    // en couper fermerait l'écran de la personne qui vient de revenir.
    await AdminService.activerVendeur(UID);

    expect(mockRevoquerTout).not.toHaveBeenCalled();
    expect(mockCouperSockets).not.toHaveBeenCalled();
  });
});
