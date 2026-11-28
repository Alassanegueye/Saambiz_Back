/**
 * CE QU'UN JETON NE PERMET PAS, DE BOUT EN BOUT.
 *
 * `erreurs.test.js` vérifie que le gestionnaire global traduit bien un
 * `TokenExpiredError` en 401. Ce fichier-ci essaie pour de vrai : il signe
 * des jetons et les présente à une route protégée, à travers toute la chaîne
 * — middleware d'authentification, liste noire, gestionnaire d'erreurs.
 *
 * Les scénarios :
 *
 *   - un jeton EXPIRÉ : « l'accès est-il encore possible après l'expiration ? »
 *   - un jeton signé avec le mauvais secret — celui du rafraîchissement, ou
 *     celui de la réinitialisation : c'est ce que trois secrets distincts
 *     ferment ;
 *   - un jeton de RAFRAÎCHISSEMENT présenté comme jeton d'accès ;
 *   - un jeton en HS384 / HS512, que `jwt.verify` sans option accepterait
 *     puisque le même secret signe toute la famille HMAC.
 *
 * Aucune de ces requêtes n'atteint PostgreSQL : toutes échouent dans le
 * middleware, avant la première requête SQL. Le test tourne donc sans base,
 * comme les autres tests d'intégration de ce dossier.
 */

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../src/app');
const { jwtConfig } = require('../../src/config/security');

const PROTEGEE = '/saambiz/v1/account/me';
const UID = '77777777-0000-4000-8000-000000000007';

/** Présente un jeton à une route protégée. */
const presenter = (jeton) =>
  request(app).get(PROTEGEE).set('Authorization', `Bearer ${jeton}`);

describe('un jeton expiré ne donne plus accès', () => {
  it('répond 401, pas 200', async () => {
    const expire = jwt.sign(
      { id: UID, role: 'Acheteur' },
      jwtConfig.secret,
      { expiresIn: '-10s' },
    );

    const res = await presenter(expire);

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('et le message dit quoi faire', async () => {
    const expire = jwt.sign({ id: UID }, jwtConfig.secret, { expiresIn: '-1s' });

    const res = await presenter(expire);

    // Un 401 muet laisse l'application afficher « une erreur est survenue ».
    expect(res.body.message).toBeTruthy();
  });

  it("un jeton encore valide d'une seconde passe le contrôle de signature", async () => {
    // Contre-épreuve : ce n'est pas la signature qui refuse les précédents,
    // c'est bien l'expiration. Celui-ci va plus loin — il échoue ensuite
    // faute de base, donc on vérifie seulement qu'il ne meurt pas en 401.
    const valide = jwt.sign({ id: UID }, jwtConfig.secret, { expiresIn: '60s' });

    const res = await presenter(valide);

    expect(res.status).not.toBe(401);
  });
});

describe('un jeton signé avec le mauvais secret est refusé', () => {
  it('le secret de rafraîchissement ne vaut pas pour un accès', async () => {
    // C'est le test qui justifie d'avoir trois secrets distincts : avec un
    // secret partagé, un refresh volé deviendrait un jeton d'accès.
    const jeton = jwt.sign({ id: UID }, jwtConfig.refreshSecret, { expiresIn: '1h' });

    const res = await presenter(jeton);

    expect(res.status).toBe(401);
  });

  it('le secret de réinitialisation non plus', async () => {
    const jeton = jwt.sign({ id: UID }, jwtConfig.resetSecret, { expiresIn: '1h' });

    const res = await presenter(jeton);

    expect(res.status).toBe(401);
  });

  it('un secret inventé non plus', async () => {
    const jeton = jwt.sign({ id: UID }, 'z'.repeat(40), { expiresIn: '1h' });

    const res = await presenter(jeton);

    expect(res.status).toBe(401);
  });
});

describe("l'algorithme de signature est épinglé", () => {
  for (const algorithme of ['HS384', 'HS512']) {
    it(`un jeton en ${algorithme} est refusé`, async () => {
      // `jwt.verify(token, secret)` sans options accepte toute la famille
      // HMAC, puisque le même secret les signe toutes. Aucun jeton légitime
      // n'arrive dans ces algorithmes : les accepter élargit la surface sans
      // aucun bénéfice.
      const jeton = jwt.sign(
        { id: UID },
        jwtConfig.secret,
        { expiresIn: '1h', algorithm: algorithme },
      );

      const res = await presenter(jeton);

      expect(res.status).toBe(401);
    });
  }
});

describe('un jeton tronqué ou bricolé est refusé', () => {
  it("une charge utile modifiée casse la signature", async () => {
    const jeton = jwt.sign({ id: UID, role: 'Acheteur' }, jwtConfig.secret, { expiresIn: '1h' });
    const [entete, , signature] = jeton.split('.');

    // On se promeut administrateur dans la charge utile, et on garde la
    // signature : c'est l'attaque la plus évidente sur un JWT.
    const chargeForgee = Buffer.from(JSON.stringify({ id: UID, role: 'SuperAdmin' }))
      .toString('base64url');

    const res = await presenter(`${entete}.${chargeForgee}.${signature}`);

    expect(res.status).toBe(401);
  });

  it('un jeton sans signature est refusé', async () => {
    const jeton = jwt.sign({ id: UID }, jwtConfig.secret, { expiresIn: '1h' });
    const [entete, charge] = jeton.split('.');

    const res = await presenter(`${entete}.${charge}.`);

    expect(res.status).toBe(401);
  });
});
