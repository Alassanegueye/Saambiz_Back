/**
 * La garde du portail KODAFRIK sur `POST /auth/localiser`.
 *
 * Ce que ces tests tiennent, dans l'ordre d'importance :
 *
 * 1. Sans `PORTAIL_CLE`, la route répond comme avant. C'est ce qui autorise à
 *    déployer l'API et le proxy dans n'importe quel ordre. Si quelqu'un
 *    « durcit » la garde en refus par défaut, ces tests tombent.
 * 2. Avec `PORTAIL_CLE`, l'en-tête absent et l'en-tête faux reçoivent la MÊME
 *    réponse, et c'est un 404 — pas un 403. Un 403 ferait retomber le portail
 *    dans `injoignable`, donc dans `indetermines`, et il présenterait les
 *    identifiants aux trois API : des comptes se verrouilleraient. Le code de
 *    statut n'est pas un détail cosmétique ici.
 * 3. La comparaison passe par `crypto.timingSafeEqual`, et non par `===`.
 * 4. Le refus ne contient nulle part la valeur attendue ni la valeur fournie.
 *
 * Aucune base de données : la garde ne lit que `process.env` et un en-tête.
 */
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');

const portailSeul = require('../../src/middlewares/portailSeul.middleware');

const SECRET = 'a'.repeat(32) + 'b'.repeat(32); // 64 caractères, comme openssl rand -hex 32

/** Une application minimale : la garde, puis un terminus reconnaissable. */
function applicationAvec() {
  const app = express();
  app.post('/localiser', portailSeul, (req, res) => res.status(200).json({ connu: true }));
  return app;
}

describe('portailSeul — réservation de /auth/localiser au proxy du portail', () => {
  const ancienne = process.env.PORTAIL_CLE;

  afterEach(() => {
    if (ancienne === undefined) delete process.env.PORTAIL_CLE;
    else process.env.PORTAIL_CLE = ancienne;
    jest.restoreAllMocks();
  });

  describe('sans secret configuré, rien n’est exigé', () => {
    it('laisse passer quand PORTAIL_CLE est absent', async () => {
      delete process.env.PORTAIL_CLE;
      const r = await request(applicationAvec()).post('/localiser').send({});
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ connu: true });
    });

    it('laisse passer quand PORTAIL_CLE est vide ou blanc', async () => {
      for (const valeur of ['', '   ']) {
        process.env.PORTAIL_CLE = valeur;
        const r = await request(applicationAvec()).post('/localiser').send({});
        expect(r.status).toBe(200);
      }
    });

    it('laisse passer même si un en-tête farfelu est présent', async () => {
      // Le proxy peut envoyer l'en-tête avant que l'API ne connaisse le
      // secret : cet ordre de déploiement doit rester sans conséquence.
      delete process.env.PORTAIL_CLE;
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', 'nimporte-quoi')
        .send({});
      expect(r.status).toBe(200);
    });
  });

  describe('avec un secret configuré', () => {
    beforeEach(() => { process.env.PORTAIL_CLE = SECRET; });

    it('laisse passer l’en-tête exact', async () => {
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', SECRET)
        .send({});
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ connu: true });
    });

    it('tolère les espaces autour, qu’un proxy peut ajouter', async () => {
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', ` ${SECRET} `)
        .send({});
      expect(r.status).toBe(200);
    });

    it('refuse en 404 quand l’en-tête est absent', async () => {
      const r = await request(applicationAvec()).post('/localiser').send({});
      expect(r.status).toBe(404);
    });

    it('refuse en 404 quand l’en-tête est faux', async () => {
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', 'c'.repeat(64))
        .send({});
      expect(r.status).toBe(404);
    });

    it('répond EXACTEMENT la même chose à l’absence et à l’erreur', async () => {
      // Une différence, même dans le message, apprendrait à un inconnu qu'il
      // existe un en-tête à deviner.
      const absent = await request(applicationAvec()).post('/localiser').send({});
      const faux = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', 'c'.repeat(64))
        .send({});
      expect(absent.status).toBe(faux.status);
      expect(absent.body).toEqual(faux.body);
    });

    it('ne répond jamais 403 : le portail en déduirait « API injoignable »', async () => {
      const r = await request(applicationAvec()).post('/localiser').send({});
      expect(r.status).not.toBe(403);
      expect(r.status).not.toBe(401);
      expect(r.status).toBe(404);
    });

    it('refuse une valeur plus courte, plus longue, ou préfixe du secret', async () => {
      // Un préfixe ne doit pas passer, et une longueur différente ne doit pas
      // faire lever `timingSafeEqual` (d'où la comparaison d'empreintes).
      for (const valeur of [SECRET.slice(0, 10), SECRET.slice(0, -1), `${SECRET}x`, 'x']) {
        const r = await request(applicationAvec())
          .post('/localiser')
          .set('X-Portail-Cle', valeur)
          .send({});
        expect(r.status).toBe(404);
      }
    });

    it('distingue deux valeurs de même longueur', async () => {
      // Le cas que la comparaison d'empreintes pourrait masquer si elle était
      // mal écrite (par exemple en comparant des longueurs).
      const presque = `${SECRET.slice(0, -1)}c`;
      expect(presque).toHaveLength(SECRET.length);
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', presque)
        .send({});
      expect(r.status).toBe(404);
    });

    it('compare par crypto.timingSafeEqual, et non par ===', async () => {
      const espion = jest.spyOn(crypto, 'timingSafeEqual');
      await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', SECRET)
        .send({});
      expect(espion).toHaveBeenCalled();
      // Et sur des tampons de 32 octets : deux SHA-256, jamais les valeurs
      // brutes, dont la longueur serait un oracle.
      const [g, d] = espion.mock.calls[0];
      expect(g).toHaveLength(32);
      expect(d).toHaveLength(32);
    });

    it('ne fuite ni le secret ni la valeur fournie dans la réponse', async () => {
      const fournie = 'valeur-fournie-reconnaissable';
      const r = await request(applicationAvec())
        .post('/localiser')
        .set('X-Portail-Cle', fournie)
        .send({});
      const tout = JSON.stringify(r.body) + JSON.stringify(r.headers);
      expect(tout).not.toContain(SECRET);
      expect(tout).not.toContain(SECRET.slice(0, 8));
      expect(tout).not.toContain(fournie);
    });
  });

  it('la garde est bien branchée sur /auth/localiser, et sur elle seule', () => {
    // Une garde parfaite non branchée ne protège rien. On lit la route plutôt
    // que de monter `src/app.js`, qui demande une base de données.
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'routes', 'auth.route.js'),
      'utf8'
    );
    const ligne = source.split('\n').find((l) => l.includes("'/localiser'"));
    expect(ligne).toBeDefined();
    expect(ligne).toContain('portailSeul');

    // `/login` ne doit PAS l'avoir : elle sert l'application mobile, qui
    // n'envoie aucun en-tête de portail.
    const ligneLogin = source.split('\n').find((l) => l.includes("'/login'"));
    expect(ligneLogin).not.toContain('portailSeul');
  });
});
