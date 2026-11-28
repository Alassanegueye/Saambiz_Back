/**
 * A-07 — AUCUN POINT DE DEVINETTE DE CODE N'EST LAISSÉ SANS COMPTEUR.
 *
 * `/auth/verify-email` existe en deux versions : un POST, que l'application
 * mobile utilise, et un GET, pour le lien cliqué depuis l'e-mail. Le POST
 * était limité à dix codes faux par quart d'heure et par adresse visée. Le
 * GET n'avait RIEN — on pouvait y essayer des codes à six chiffres sans
 * autre borne que la limite globale par IP.
 *
 * Et même en lui posant le limiteur, il serait resté aveugle : la clé de
 * comptage ne lisait que `req.body`, alors qu'un GET porte ses paramètres
 * dans l'URL. Toutes les tentatives seraient tombées dans le même seau
 * « pas d'adresse », celui de l'IP — exactement ce que la clé par adresse
 * visée existe pour éviter, puisqu'un attaquant fait tourner ses IP.
 *
 * La portée réelle restait bornée : un compte déjà vérifié court-circuite
 * avant la lecture du code, et un code juste détruit sa ligne. Mais un point
 * de devinette sans compteur n'a pas à exister, et le corriger ne coûte rien.
 */

const fs = require('fs');
const path = require('path');

/** Recharge `config/security` avec un environnement donné. */
function chargerSecurite(env) {
  jest.resetModules();
  const sauvegarde = { ...process.env };
  Object.assign(process.env, env);
  try {
    return require('../../src/config/security');
  } finally {
    process.env = sauvegarde;
  }
}

const PRODUCTION = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  JWT_RESET_SECRET: 'c'.repeat(40),
  CORS_ORIGIN: 'https://saambiz.com',
};

// ═══════════════════════════════════════════════════════════════════════════
//  La clé de comptage voit aussi les paramètres d'URL
// ═══════════════════════════════════════════════════════════════════════════

describe("l'adresse visée est lue dans l'URL comme dans le corps", () => {
  test('la saisie de code compte sur l\'adresse passée en paramètre', () => {
    const { otpVerificationRateLimitConfig } = chargerSecurite(PRODUCTION);

    const cle = otpVerificationRateLimitConfig.keyGenerator({
      query: { email: 'Victime@Saambiz.COM', code: '000000' },
      ip: '9.9.9.9',
    });

    // Sans cela, toutes les tentatives tombent dans le seau de l'IP — et un
    // attaquant qui fait tourner ses adresses ne touche jamais la limite.
    expect(cle).toBe('otp-verif:victime@saambiz.com');
  });

  test('le corps reste prioritaire quand les deux sont présents', () => {
    const { otpVerificationRateLimitConfig } = chargerSecurite(PRODUCTION);

    const cle = otpVerificationRateLimitConfig.keyGenerator({
      body: { email: 'corps@saambiz.com' },
      query: { email: 'url@saambiz.com' },
      ip: '9.9.9.9',
    });

    expect(cle).toBe('otp-verif:corps@saambiz.com');
  });

  test("l'envoi de code lit l'URL aussi", () => {
    const { otpRateLimitConfig } = chargerSecurite(PRODUCTION);

    const cle = otpRateLimitConfig.keyGenerator({
      query: { email: 'Victime@Saambiz.COM' },
      ip: '9.9.9.9',
    });

    expect(cle).toBe('otp:victime@saambiz.com');
  });

  test('sans adresse nulle part, on retombe sur l\'IP', () => {
    const { otpVerificationRateLimitConfig } = chargerSecurite(PRODUCTION);

    const cle = otpVerificationRateLimitConfig.keyGenerator({ ip: '9.9.9.9' });

    expect(cle).toContain('otp-verif-ip:');
  });

  test('une requête sans corps ni query ne fait pas tomber la clé', () => {
    // `express-rate-limit` appelle la clé avant tout parsing sur certaines
    // routes : elle ne doit jamais lever.
    const { otpVerificationRateLimitConfig, otpRateLimitConfig } = chargerSecurite(PRODUCTION);

    expect(() => otpVerificationRateLimitConfig.keyGenerator({ ip: '1.1.1.1' })).not.toThrow();
    expect(() => otpRateLimitConfig.keyGenerator({ ip: '1.1.1.1' })).not.toThrow();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Les deux routes de saisie de code portent un limiteur
// ═══════════════════════════════════════════════════════════════════════════

describe('les routes qui lisent un code sont comptées', () => {
  // Lu dans le fichier, pas importé : importer le routeur tire tout le
  // graphe de l'application. Même raison que `migrationsTables.test.js`.
  const source = fs
    .readFileSync(path.join(__dirname, '..', '..', 'src', 'routes', 'auth.route.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  /** La déclaration de route pour une méthode et un chemin donnés. */
  function declaration(methode, chemin) {
    const motif = new RegExp(
      `router\\.${methode}\\(\\s*'${chemin.replace(/\//g, '\\/')}'[\\s\\S]*?\\);`,
    );
    const trouve = source.match(motif);
    expect(trouve).toBeTruthy();
    return trouve[0];
  }

  test('GET /verify-email porte le limiteur de saisie de code', () => {
    // C'était le trou : seul le POST était compté.
    expect(declaration('get', '/verify-email')).toMatch(/limiteSaisieCode/);
  });

  test('POST /verify-email le porte toujours', () => {
    expect(declaration('post', '/verify-email')).toMatch(/limiteSaisieCode/);
  });

  test('la vérification du code d\'inscription aussi', () => {
    expect(declaration('post', '/inscription/verifier-code')).toMatch(/limiteSaisieCode/);
  });

  test('les deux envois de code portent le limiteur d\'envoi', () => {
    expect(declaration('post', '/inscription/envoyer-code')).toMatch(/limiteEnvoiCode/);
    expect(declaration('post', '/resend-verification')).toMatch(/limiteEnvoiCode/);
  });

  test('la connexion porte ses deux limiteurs', () => {
    expect(declaration('post', '/login')).toMatch(/limiteConnexion/);
    expect(declaration('post', '/social')).toMatch(/limiteConnexion/);
  });
});
