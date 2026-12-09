/**
 * La facturation est-elle réellement branchée ?
 *
 * Les tests voisins vérifient que le service fait ce qu'il faut QUAND on
 * l'appelle. Ceux-ci vérifient qu'on l'appelle — c'est-à-dire la seule chose
 * qu'un test de service ne peut pas voir, et exactement ce qui manquait au
 * suivi des commandes avant le 2026-12-09 : un geste correct, jamais déclenché.
 *
 * Lecture du source, volontairement : brancher un vrai paiement demanderait
 * PostgreSQL, R2 et une passerelle. Ce qu'on veut savoir ici tient en une
 * question — le chemin passe-t-il par la facturation — et elle se lit.
 */

const fs = require('fs');
const path = require('path');

const lire = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', ...p), 'utf8');

describe('Les deux chemins de paiement émettent la pièce', () => {
  const service = lire('src', 'services', 'commandes', 'commande.service.js');

  test('le chemin de la passerelle (marquerCommandePayee)', () => {
    const corps = service.slice(
      service.indexOf('static async marquerCommandePayee'),
      service.indexOf('// -------------------- LISTES'),
    );
    expect(corps).toContain('FactureService.emettreApresPaiement');
  });

  test('le chemin de la main propre (confirmerPaiementVendeur)', () => {
    // C'est le seul en service aujourd'hui : PAIEMENT_EN_LIGNE_ACTIF est faux,
    // donc tout se règle hors de l'application. Une facturation branchée
    // uniquement sur la passerelle n'émettrait jamais rien.
    const corps = service.slice(
      service.indexOf('static async confirmerPaiementVendeur'),
      service.indexOf('static async _accepter'),
    );
    expect(corps).toContain('FactureService.emettreApresPaiement');
  });

  test('toujours dans la transaction du paiement, jamais après', () => {
    // Émettre hors transaction laisserait des numéros alloués pour des
    // paiements annulés : des trous dans la suite, que rien ne rattrape.
    for (const appel of service.match(/FactureService\.emettreApresPaiement\([^)]*\)/g) || []) {
      expect(appel).toMatch(/,\s*(t|transaction)\)$/);
    }
    expect(service.match(/FactureService\.emettreApresPaiement/g)).toHaveLength(2);
  });
});

describe('Les routes de consultation', () => {
  test('l\'application expose /commandes/:id/facture', () => {
    const route = lire('src', 'routes', 'commandes', 'commande.route.js');
    expect(route).toMatch(/router\.get\('\/:id\/facture',\s*CommandeController\.factureCommande\)/);
  });

  test('elle n\'est fermée ni aux acheteurs ni aux vendeurs', () => {
    // Les deux côtés y ont droit : le client qui a payé et le vendeur qui a
    // émis. C'est le service qui tranche, pas la route — poser isAcheteur ici
    // priverait le vendeur de ses propres pièces.
    const route = lire('src', 'routes', 'commandes', 'commande.route.js');
    const ligne = route.split('\n').find((l) => l.includes("'/:id/facture'"));
    expect(ligne).not.toContain('isAcheteur');
    expect(ligne).not.toContain('isVendeur');
  });

  test('la vitrine expose la sienne, sous le même plafond que le suivi', () => {
    // Elle se demande avec la même paire référence + téléphone : sans
    // plafond, elle s'énumérerait exactement comme le suivi.
    const route = lire('src', 'routes', 'vitrine', 'vitrine.route.js');
    const ligne = route.split('\n').find((l) => l.includes("'/suivi/:reference/facture'"));
    expect(ligne).toBeDefined();
    expect(ligne).toContain('limiteSuivi');
    expect(ligne).toContain('VitrineController.factureParNumero');
  });
});

describe('Le moteur de rendu n\'est pas chargé au démarrage', () => {
  test('facture.service ne requiert pas pdfkit en tête de fichier', () => {
    // pdfkit dépend de fontkit, un module ESM. Un `require` en tête de
    // fichier le fait charger par la chaîne commande.service →
    // facture.service, et faisait échouer AU CHARGEMENT vingt-cinq suites de
    // tests qui ne facturent rien. Il est chargé à la première facture.
    const service = lire('src', 'services', 'facture', 'facture.service.js');
    const requires = service.match(/^const .*= require\(['"][^'"]+['"]\)/gm) || [];
    expect(requires.join('\n')).not.toContain('facture.render');
    expect(service).toContain("require('./facture.render')");
  });
});

describe('Les ressources du PDF partent dans l\'image', () => {
  test('les polices et le logo sont sous src/, que .dockerignore ne coupe pas', () => {
    // Elles ont failli vivre sous docs/ : le Dockerfile fait `COPY . .` et
    // .dockerignore exclut docs/. L'image serait partie sans ses polices, et
    // la première facture aurait échoué en production, pas ici.
    const ignore = lire('.dockerignore');
    expect(ignore).toMatch(/^docs\/?$/m);

    const dossier = path.join(__dirname, '..', '..', 'src', 'assets', 'facture');
    const fichiers = fs.readdirSync(dossier);
    for (const requis of [
      'PlusJakartaSans-Regular.ttf', 'PlusJakartaSans-Medium.ttf',
      'PlusJakartaSans-SemiBold.ttf', 'PlusJakartaSans-Bold.ttf',
      'PlusJakartaSans-ExtraBold.ttf', 'saambiz-clair.png',
    ]) {
      expect(fichiers).toContain(requis);
    }
  });

  test('la licence des polices les accompagne', () => {
    // Plus Jakarta Sans est sous licence SIL OFL : elle s'embarque librement,
    // à condition que sa licence suive. Elle suit.
    const dossier = path.join(__dirname, '..', '..', 'src', 'assets', 'facture');
    expect(fs.readdirSync(dossier)).toContain('OFL.txt');
  });
});

describe('La migration de facturation', () => {
  const sql = lire('migrations', '20261209_facturation.sql');

  test('ne crée pas la table facture : sync s\'en charge', () => {
    // `bootstrap.js` appelle sync() AVANT migrate(), et sync crée les tables
    // manquantes. L'écrire ici aussi ouvrirait deux définitions de la même
    // table, à tenir identiques à la main.
    expect(sql).not.toMatch(/CREATE TABLE[^;]*\bfacture\s*\(/i);
  });

  test('ajoute les colonnes fiscales sans les redemander deux fois', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS ninea/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS registre_commerce/);
  });

  test('crée le compteur, clé (vendeur, année)', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS compteur_facture/);
    expect(sql).toMatch(/PRIMARY KEY \(vendeur_id, annee\)/);
  });

  test('est rejouable d\'un bout à l\'autre', () => {
    // migrate.js rejoue les fichiers dans l'ordre ; un fichier qui échoue à la
    // seconde exécution bloque tout déploiement ultérieur.
    const ordres = sql.match(/^\s*(ALTER TABLE|CREATE TABLE|CREATE INDEX)[^;]*/gim) || [];
    expect(ordres.length).toBeGreaterThan(0);
    for (const ordre of ordres) expect(ordre).toMatch(/IF NOT EXISTS/i);
  });
});
