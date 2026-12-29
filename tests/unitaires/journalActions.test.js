/**
 * Le journal des actions sensibles : ce qu'il écrit, et surtout ce qu'il
 * refuse d'écrire.
 *
 * ── CE QUE CES TESTS DÉFENDENT ──
 *
 * Un journal de production se lit chez l'hébergeur, dans l'agrégateur de
 * logs, et dans tout export qui en sort. Trois façons de s'y tromper, par
 * ordre de gravité :
 *
 *  1. **y laisser un secret.** Un mot de passe, un jeton, un code à usage
 *     unique : une fois la ligne partie, elle ne se rattrape pas. Le
 *     garde-fou porte sur le NOM de la clé, pas sur la valeur — on ne devine
 *     pas ce qui ressemble à un secret, on refuse ce qui s'appelle comme un ;
 *  2. **y déverser l'annuaire des clients.** Adresses et numéros en clair,
 *     ligne après ligne : le journal devient un fichier de données
 *     personnelles que personne n'a décidé de constituer ;
 *  3. **faire échouer une action réelle.** Un virement validé puis perdu
 *     parce que la journalisation a levé une exception serait bien pire que
 *     l'absence de trace.
 *
 * Et une quatrième, discrète : changer le marqueur. Tout l'intérêt du module
 * tient à ce qu'un seul `grep action_sensible` sorte la piste entière.
 */

jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const logger = require('../../src/utils/logger');
const {
  tracerAction, tracerAlerte, masquerIdentifiant, MARQUEUR,
} = require('../../src/utils/journalActions');

beforeEach(() => jest.clearAllMocks());

/** Le contenu de la dernière ligne écrite, quel qu'en soit le niveau. */
const derniereLigne = (niveau = 'info') => logger[niveau].mock.calls.at(-1)[1];

// ═══════════════════════════════════════════════════════════════════════════
//  LE MARQUEUR
// ═══════════════════════════════════════════════════════════════════════════

describe('Le marqueur commun', () => {
  test('est le même pour une action et pour une alerte', () => {
    tracerAction('connexion.reussie', {});
    tracerAlerte('connexion.echouee', {});

    expect(logger.info).toHaveBeenCalledWith(MARQUEUR, expect.any(Object));
    expect(logger.warn).toHaveBeenCalledWith(MARQUEUR, expect.any(Object));
  });

  test('vaut « action_sensible » — c’est ce qu’on tape dans le grep', () => {
    // Le changer casserait toutes les commandes documentées et tous les
    // filtres déjà posés côté serveur. Ce test est là pour qu'on ne le change
    // pas par mégarde.
    expect(MARQUEUR).toBe('action_sensible');
  });

  test('le nom de l’action part dans le champ `action`, pas dans le message', () => {
    // Deux marqueurs différents obligeraient à connaître la liste des actions
    // avant de pouvoir en lire une seule.
    tracerAction('versement.paye', { versementId: 'v-1' });

    expect(derniereLigne()).toMatchObject({ action: 'versement.paye', versementId: 'v-1' });
  });

  test('le niveau sépare ce qui va bien de ce qui cloche', () => {
    tracerAction('versement.paye', {});
    expect(logger.warn).not.toHaveBeenCalled();

    tracerAlerte('connexion.echouee', {});
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  LES SECRETS
// ═══════════════════════════════════════════════════════════════════════════

describe('Ce qui ne doit jamais atteindre un journal', () => {
  test.each([
    ['mot_de_passe'],
    ['motDePasse'],
    ['password'],
    ['token'],
    ['refreshToken'],
    ['jeton'],
    ['authorization'],
    ['cookie'],
    ['otp'],
    ['code_acces'],
    ['signature'],
    ['apiKey'],
    ['cleApi'],
    ['SECRET'],
  ])('« %s » est masqué, quelle que soit sa valeur', (cle) => {
    tracerAction('test', { [cle]: 'valeur-tres-secrete' });

    expect(derniereLigne()[cle]).toBe('[masqué]');
    expect(JSON.stringify(derniereLigne())).not.toContain('valeur-tres-secrete');
  });

  test('un appelant distrait qui passe tout un corps de requête ne fuite rien', () => {
    // Le cas réel : on veut journaliser une tentative et on passe `req.body`
    // par commodité. Le garde-fou doit tenir même là.
    tracerAlerte('connexion.echouee', {
      identifiant: 'ou***@gmail.com',
      mot_de_passe: 'Passw0rd!',
      ip: '203.0.113.7',
    });

    const ligne = derniereLigne('warn');
    expect(ligne.mot_de_passe).toBe('[masqué]');
    expect(ligne.ip).toBe('203.0.113.7');
  });

  test.each([
    ['identifiant', 'ousmane.diop@gmail.com', 'ou***@gmail.com'],
    ['email', 'ousmane.diop@gmail.com', 'ou***@gmail.com'],
    ['telephone', '+221771234567', '+221*****4567'],
    ['numero', '771234567', '*****4567'],
  ])('« %s » est masqué même si l’appelant n’y a pas pensé', (cle, brut, attendu) => {
    // Le masquage ne doit pas dépendre de la vigilance de l'appelant : une
    // consigne « pense à masquer » cède au premier ajout fait à la hâte, et
    // ce qui part dans un journal n'en revient pas.
    tracerAlerte('connexion.echouee', { [cle]: brut });

    expect(derniereLigne('warn')[cle]).toBe(attendu);
  });

  test('masquer deux fois ne dégrade rien', () => {
    // Les appels qui passent déjà par `masquerIdentifiant` restent corrects :
    // la fonction est idempotente.
    tracerAlerte('connexion.echouee', { identifiant: masquerIdentifiant('ousmane.diop@gmail.com') });

    expect(derniereLigne('warn').identifiant).toBe('ou***@gmail.com');
  });

  test('un booléen passe, même sous une clé au nom sensible', () => {
    // `signaturePresente: true` dit si l'en-tête de signature était là —
    // absent, l'émetteur est mal configuré ; présent mais faux, la clé est
    // désynchronisée ou la notification est fausse. Ce n'est pas le même
    // incident, et `true`/`false` ne révèle rien.
    tracerAlerte('paiement.webhook_signature_invalide', {
      operateur: 'wave',
      signaturePresente: true,
    });

    expect(derniereLigne('warn').signaturePresente).toBe(true);
  });

  test('mais la signature elle-même, en toutes lettres, reste masquée', () => {
    tracerAlerte('test', { signature: 'c0ffee1234567890' });

    expect(derniereLigne('warn').signature).toBe('[masqué]');
  });

  test('« optionnel » et « cryptomonnaie » ne sont pas des secrets', () => {
    // `otp` est cherché comme un mot entier : sans cela, le filtre
    // attraperait tout ce qui contient ces trois lettres.
    tracerAction('test', { optionnel: 'oui', cryptomonnaie: 'non' });

    expect(derniereLigne()).toMatchObject({ optionnel: 'oui', cryptomonnaie: 'non' });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  LES IDENTIFIANTS PERSONNELS
// ═══════════════════════════════════════════════════════════════════════════

describe('Le masquage des identifiants', () => {
  test('une adresse garde son domaine et deux lettres', () => {
    // Assez pour reconnaître son propre compte de test ou confirmer à
    // quelqu'un au téléphone que c'est bien lui qu'on voit ; pas assez pour
    // dresser une liste exploitable.
    expect(masquerIdentifiant('ousmane.diop@gmail.com')).toBe('ou***@gmail.com');
  });

  test('un numéro ne garde que ses quatre derniers chiffres', () => {
    expect(masquerIdentifiant('+221771234567')).toBe('+221*****4567');
    expect(masquerIdentifiant('77 123 45 67')).toBe('*****4567');
  });

  test('une saisie qui n’est ni l’un ni l’autre reste lisible', () => {
    // C'est précisément ce qu'on veut voir sur un refus de connexion : ce que
    // la personne a tapé.
    expect(masquerIdentifiant('admin')).toBe('admin');
  });

  test('le vide rend `null`, pas « undefined » en toutes lettres', () => {
    expect(masquerIdentifiant('')).toBeNull();
    expect(masquerIdentifiant(null)).toBeNull();
    expect(masquerIdentifiant(undefined)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  LA FORME DE LA LIGNE
// ═══════════════════════════════════════════════════════════════════════════

describe('La ligne écrite', () => {
  test('ne porte ni les champs vides ni les nuls', () => {
    // Une ligne JSON lisible vaut mieux qu'une ligne pleine de champs vides,
    // et `jq` distingue mal « absent » de « nul » quand on cherche vite.
    tracerAction('test', { garde: 'oui', absent: undefined, nul: null, vide: '' });

    const ligne = derniereLigne();
    expect(ligne).toEqual({ action: 'test', garde: 'oui' });
  });

  test('garde les nombres comme des nombres', () => {
    // Pour que `jq 'select(.montant > 100000)'` fonctionne.
    tracerAction('versement.paye', { montant: 150000, rejete: false });

    expect(derniereLigne().montant).toBe(150000);
    expect(derniereLigne().rejete).toBe(false);
  });

  test('borne une valeur trop longue', () => {
    tracerAction('test', { motif: 'x'.repeat(5000) });

    expect(derniereLigne().motif.length).toBeLessThan(400);
    expect(derniereLigne().motif.endsWith('…')).toBe(true);
  });

  test('borne aussi un objet entier passé par mégarde', () => {
    // Sans borne, un `details` contenant une commande complète noierait la
    // ligne et, avec elle, toutes les autres.
    tracerAction('test', { details: { lignes: Array.from({ length: 200 }, (_, i) => ({ i })) } });

    expect(derniereLigne().details.length).toBeLessThan(400);
  });

  test('rend une date au format ISO', () => {
    tracerAction('test', { dateFin: new Date('2026-12-31T10:00:00.000Z') });

    expect(derniereLigne().dateFin).toBe('2026-12-31T10:00:00.000Z');
  });

  test('une valeur circulaire ne fait pas tomber la ligne', () => {
    const boucle = { nom: 'a' };
    boucle.soi = boucle;

    expect(() => tracerAction('test', { boucle })).not.toThrow();
    expect(derniereLigne().boucle).toBe('[illisible]');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  LA RÉSISTANCE
// ═══════════════════════════════════════════════════════════════════════════

describe('Journaliser ne doit jamais faire échouer l’action', () => {
  // Le dernier recours du module écrit sur `console.error`. C'est voulu — si
  // même winston est mort, il reste ça — mais ici cela ne ferait que salir la
  // sortie des tests : on l'étouffe le temps de ces trois-là.
  let console_;
  beforeEach(() => { console_ = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => console_.mockRestore());

  test('un logger en panne ne remonte pas jusqu’à l’appelant', () => {
    // Un virement validé puis perdu parce que la journalisation a levé une
    // exception serait un bien plus gros problème que l'absence de trace.
    logger.info.mockImplementationOnce(() => { throw new Error('transport mort'); });

    expect(() => tracerAction('versement.paye', { montant: 150000 })).not.toThrow();
  });

  test('une alerte sur un logger en panne ne remonte pas non plus', () => {
    logger.warn.mockImplementationOnce(() => { throw new Error('transport mort'); });

    expect(() => tracerAlerte('connexion.echouee', {})).not.toThrow();
  });

  test('appeler sans données ne lève pas', () => {
    expect(() => tracerAction('test')).not.toThrow();
    expect(derniereLigne()).toEqual({ action: 'test' });
  });
});
