/**
 * A-01 — RÉUTILISATION D'UN JETON DE RENOUVELLEMENT.
 *
 * Un jeton de rafraîchissement ne sert qu'une fois. Présenté une seconde
 * fois, il ne suffit pas de le refuser : un jeton déjà consommé qui revient
 * veut dire qu'une COPIE circule, donc que la session est compromise. Toute
 * la famille — la chaîne de rotations issue de la même connexion — doit
 * tomber, sinon le voleur garde une session que rien ne borne.
 *
 * Ce que le service faisait avant, et pourquoi c'était grave :
 *
 *   1. l'attaquant exfiltre R1 (sauvegarde du téléphone, appareil rooté) ;
 *   2. l'appareil légitime renouvelle : R1 → R2, et R2 est vivant ;
 *   3. l'attaquant présente R1 dans le délai de grâce de dix minutes. La
 *      grâce s'appliquait, RÉVOQUAIT R2 — le jeton vivant du propriétaire —
 *      et émettait R3 pour l'attaquant ;
 *   4. l'appareil légitime présentait R2 : révoqué, et comme il n'avait
 *      jamais été « tourné » aucune grâce ne le rattrapait. Le propriétaire
 *      était déconnecté, l'attaquant restait connecté, et rien n'alertait.
 *
 * Le délai de grâce reste nécessaire : il existe pour le remplaçant perdu en
 * chemin (réseau coupé pendant la rotation, application fermée pendant la
 * réponse), et l'application déjà publiée en dépend. Il est conservé tel
 * quel. Ce qui change :
 *
 *   - la fenêtre part de la PREMIÈRE rotation et n'est plus repoussée à
 *     chaque rejeu — sinon un rejeu toutes les neuf minutes la rouvrait
 *     indéfiniment ;
 *   - un jeton consommé présenté HORS de cette fenêtre est un rejeu : la
 *     famille entière est révoquée ;
 *   - un jeton évincé par la grâce (révoqué, jamais tourné, mais pointant
 *     vers son successeur) est le signal du propriétaire légitime qui
 *     revient : c'est AUSSI un rejeu, et c'est ce qui tue la session du
 *     voleur à l'étape 4.
 *
 * Les autres appareils du compte ne sont pas touchés : on révoque la famille,
 * pas le compte.
 */

const jwt = require('jsonwebtoken');

jest.mock('../../src/models', () => ({
  RefreshToken: {
    create: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    findAll: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue([0]),
    destroy: jest.fn().mockResolvedValue(0),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  warn: jest.fn(), error: jest.fn(), info: jest.fn(),
}));

const { RefreshToken } = require('../../src/models');
const logger = require('../../src/utils/logger');
const RefreshTokenService = require('../../src/services/refreshToken.service');
const { jwtConfig } = require('../../src/config/security');

const MINUTE = 60 * 1000;
const UID = 'u-victime';

const jetonPour = (id = UID) =>
  jwt.sign({ id, jti: 'x' }, jwtConfig.refreshSecret, { expiresIn: '7d' });

/** Une ligne de jeton, dans l'état qu'on lui donne. */
function ligne(etat = {}) {
  return {
    id: 'R1',
    utilisateurId: UID,
    famille: 'F1',
    revokedAt: null,
    rotatedAt: null,
    remplacePar: null,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * MINUTE),
    createdAt: new Date(Date.now() - MINUTE),
    update: jest.fn().mockResolvedValue(true),
    ...etat,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  RefreshToken.findAll.mockResolvedValue([]);
  RefreshToken.update.mockResolvedValue([0]);
  RefreshToken.findByPk.mockResolvedValue(null);
  RefreshToken.create.mockImplementation(async (valeurs) => ({ ...valeurs }));
});

// ═══════════════════════════════════════════════════════════════════════════
//  Le rejeu est détecté, et il coûte la famille
// ═══════════════════════════════════════════════════════════════════════════

describe('un jeton consommé qui revient hors du délai de grâce', () => {
  test('est refusé ET révoque toute la famille', async () => {
    const consomme = ligne({
      revokedAt: new Date(Date.now() - 30 * MINUTE),
      rotatedAt: new Date(Date.now() - 30 * MINUTE),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);

    const r = await RefreshTokenService.faireTourner(jetonPour());

    expect(r.valide).toBe(false);
    expect(r.rejeu).toBe(true);
    // Le point qui compte : la session du voleur tombe avec celle du
    // propriétaire. Sans cela, refuser le rejeu ne lui enlève rien.
    expect(RefreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date) }),
      expect.objectContaining({ where: { famille: 'F1', revokedAt: null } }),
    );
  });

  test('laisse une trace explicite dans les journaux', async () => {
    RefreshToken.findOne.mockResolvedValue(ligne({
      revokedAt: new Date(Date.now() - 30 * MINUTE),
      rotatedAt: new Date(Date.now() - 30 * MINUTE),
    }));

    await RefreshTokenService.faireTourner(jetonPour(), {
      userAgent: 'curl/8.4', ip: '203.0.113.7',
    });

    // « Pourquoi ai-je été déconnecté » doit avoir une réponse dans les
    // journaux, avec de quoi reconnaître l'appareil qui a rejoué.
    //
    // LE MARQUEUR EST COMMUN À TOUTES LES ACTIONS SENSIBLES. L'événement
    // portait un message à lui (`refresh_rejeu_detecte`), introuvable pour qui
    // relit « toutes les actions sensibles » après un incident — c'est
    // pourtant la première ligne qu'on y cherche. Le nom de l'événement est
    // passé dans le champ `action` ; ce qu'affirme ce test n'a pas changé.
    expect(logger.warn).toHaveBeenCalledWith(
      'action_sensible',
      expect.objectContaining({
        action: 'session.rejeu_detecte',
        utilisateurId: UID,
        appareil: 'curl/8.4',
      }),
    );
  });

  test('ne révoque jamais les autres appareils du compte', async () => {
    RefreshToken.findOne.mockResolvedValue(ligne({
      revokedAt: new Date(Date.now() - 30 * MINUTE),
      rotatedAt: new Date(Date.now() - 30 * MINUTE),
    }));

    await RefreshTokenService.faireTourner(jetonPour());

    // On révoque la FAMILLE, pas le compte : le téléphone de la personne et
    // sa session sur le tableau de bord sont deux familles distinctes.
    for (const appel of RefreshToken.update.mock.calls) {
      expect(appel[1].where).not.toHaveProperty('utilisateurId');
    }
  });

  test('une ligne ancienne sans famille retombe sur son propre identifiant', async () => {
    // Les lignes créées avant la migration ont `famille` à NULL : la
    // révocation doit tout de même mordre sur quelque chose.
    RefreshToken.findOne.mockResolvedValue(ligne({
      famille: null,
      revokedAt: new Date(Date.now() - 30 * MINUTE),
      rotatedAt: new Date(Date.now() - 30 * MINUTE),
    }));

    const r = await RefreshTokenService.faireTourner(jetonPour());

    expect(r.rejeu).toBe(true);
    expect(RefreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date) }),
      expect.objectContaining({ where: { famille: 'R1', revokedAt: null } }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Le propriétaire évincé par la grâce fait tomber le voleur
// ═══════════════════════════════════════════════════════════════════════════

describe('le jeton évincé par la grâce, présenté par son propriétaire', () => {
  test('est reconnu comme un rejeu et révoque la famille', async () => {
    // R2 : révoqué, JAMAIS tourné (son porteur ne l'a pas utilisé), mais il
    // pointe vers R3. Seule la grâce écrit cette combinaison — une
    // déconnexion révoque sans jamais désigner de successeur. C'est donc la
    // signature du propriétaire légitime qui revient après s'être fait
    // évincer, et c'est le moment où la session du voleur doit tomber.
    RefreshToken.findOne.mockResolvedValue(ligne({
      id: 'R2',
      revokedAt: new Date(Date.now() - MINUTE),
      rotatedAt: null,
      remplacePar: 'R3',
    }));

    const r = await RefreshTokenService.faireTourner(jetonPour());

    expect(r.valide).toBe(false);
    expect(r.rejeu).toBe(true);
    expect(RefreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date) }),
      expect.objectContaining({ where: { famille: 'F1', revokedAt: null } }),
    );
  });

  test('une déconnexion ordinaire ne passe pas pour un rejeu', async () => {
    // Révoqué, jamais tourné, AUCUN successeur : c'est une déconnexion.
    // Elle doit rester un refus banal, sinon se déconnecter sur un appareil
    // fermerait les autres.
    RefreshToken.findOne.mockResolvedValue(ligne({
      revokedAt: new Date(Date.now() - MINUTE),
    }));

    const r = await RefreshTokenService.faireTourner(jetonPour());

    expect(r.valide).toBe(false);
    expect(r.rejeu).toBeUndefined();
    expect(RefreshToken.update).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ where: expect.objectContaining({ famille: expect.anything() }) }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  Ce que la grâce doit continuer de faire
// ═══════════════════════════════════════════════════════════════════════════

describe('le délai de grâce reste en place', () => {
  test('un remplaçant perdu en chemin est toujours rattrapé', async () => {
    // Le cas pour lequel la grâce existe : le téléphone a rotaté il y a une
    // minute mais n'a jamais reçu la réponse. L'application déjà publiée
    // compte là-dessus — le casser déconnecterait des gens.
    const consomme = ligne({
      revokedAt: new Date(Date.now() - MINUTE),
      rotatedAt: new Date(Date.now() - MINUTE),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    const r = await RefreshTokenService.faireTourner(jetonPour());

    expect(r.valide).toBe(true);
    expect(r.token).toBeTruthy();
  });

  test('la fenêtre ne se rouvre pas à chaque rejeu', async () => {
    // La grâce ne doit PAS repousser `rotatedAt` : sinon un rejeu toutes les
    // neuf minutes rouvre une fenêtre de dix minutes, indéfiniment, et la
    // détection ne se déclenche jamais.
    const rotationInitiale = new Date(Date.now() - MINUTE);
    const consomme = ligne({
      revokedAt: new Date(Date.now() - MINUTE),
      rotatedAt: rotationInitiale,
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    await RefreshTokenService.faireTourner(jetonPour());

    for (const appel of consomme.update.mock.calls) {
      expect(appel[0]).not.toHaveProperty('rotatedAt');
    }
  });

  test("le successeur évincé par la grâce désigne son remplaçant", async () => {
    // C'est ce marquage qui permet, à l'étape suivante, de distinguer
    // « évincé par la grâce » de « révoqué par une déconnexion ».
    RefreshToken.findOne.mockResolvedValue(ligne({
      revokedAt: new Date(Date.now() - MINUTE),
      rotatedAt: new Date(Date.now() - MINUTE),
      remplacePar: 'R2',
    }));
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    await RefreshTokenService.faireTourner(jetonPour());

    expect(RefreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date), remplacePar: 'R3' }),
      expect.objectContaining({ where: expect.objectContaining({ famille: 'F1' }) }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  LE PARC DÉJÀ INSTALLÉ — ce que `DELAI_GRACE_MS` porte
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Ces tests existent pour qu'on ne raccourcisse pas `DELAI_GRACE_MS`.
 *
 * ── CE QUI REJOUE LE MÊME JETON, ET LA PREUVE ──
 *
 * L'application publiée en 1.0.0+12 relance `/auth/refresh` AVEC LE MÊME
 * JETON après un `receiveTimeout` : la requête est partie, le serveur l'a
 * traitée, et seule la réponse s'est perdue. Le rejeu est donc légitime.
 *
 * Ce lien a été nié une fois ici même, sur la foi de l'état ACTUEL du dépôt
 * mobile — où `receiveTimeout` ne figure plus. Le piège : `git log -S`
 * signale un commit quand le NOMBRE d'occurrences change, sans dire dans
 * quel sens. Ce qui tranche, dans `Saambiz_Mobile` :
 *
 *   git show c721d33:lib/core/services/session_service.dart \
 *     | grep -A6 "_vautUneRelance(DioException"
 *
 * `c721d33` est `chore: build 12`, le parc publié : la lecture rend QUATRE
 * types, `receiveTimeout` compris. `d7777d8` (11 nov.) les INTRODUIT,
 * `ca814b6` (28 nov.) retire `receiveTimeout`, et
 * `git merge-base --is-ancestor ca814b6 c721d33` est FAUX : le build 12 est
 * entre les deux. Le correctif mobile est postérieur au parc.
 *
 * ── ET OÙ, PRÉCISÉMENT ──
 *
 * `_vautUneRelance` n'a qu'UN site d'appel dans ce build, ligne 130, situé
 * dans `reprendre()` (ligne 120) : la reprise d'un compte mémorisé, donc un
 * toucher sur l'écran de choix de compte. `_renouveler()`, le chemin du 401
 * ordinaire, ne poste qu'une fois, sans `delayed`. La fenêtre de 62 s porte
 * donc sur la REPRISE DE COMPTE, pas sur chaque rafraîchissement — mais
 * `reprendre()` fait tourner le jeton par le même `faireTourner`, donc les
 * tests ci-dessous valent pour elle.
 *
 * ── D'OÙ VIENT LE PLANCHER ──
 *
 *   60 s  `timeoutReception` (`lib/core/config/env.dart`) : le temps que le
 *         client met à apprendre son échec
 * +  2 s  `Future.delayed` avant la relance, dans `reprendre()`
 * = 62 s  le rejeu arrive au plus tôt là — d'où les tests ci-dessous
 * +       marge  →  plancher de 2 minutes
 *
 * La valeur retenue, 10 minutes, couvre en plus l'application fermée pendant
 * la réponse et rouverte plus tard, et la personne qui réessaie elle-même :
 * ce rejeu-là n'est borné par rien.
 */
describe('le parc déjà installé rejoue le même jeton après une réponse perdue', () => {
  test('une relance deux secondes après la rotation RÉUSSIT', async () => {
    const consomme = ligne({
      revokedAt: new Date(Date.now() - 2000),
      rotatedAt: new Date(Date.now() - 2000),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    const r = await RefreshTokenService.faireTourner(jetonPour(), {
      userAgent: 'Dart/3.5 (dart:io)',
    });

    // L'utilisateur ne doit rien voir : nouveau jeton, session continuée.
    expect(r.valide).toBe(true);
    expect(r.token).toBeTruthy();
    expect(r.rejeu).toBeUndefined();
  });

  // ── LE SCÉNARIO RÉEL, AU PLUS TÔT ──────────────────────────────────────
  //
  // Les deux tests ci-dessus jouent une relance deux secondes après la
  // ROTATION. Ce n'est pas le scénario du parc : la relance automatique part
  // deux secondes après l'ÉCHEC, et cet échec est un `receiveTimeout` qui met
  // 60 secondes à se déclarer. Le rejeu arrive donc à 62 secondes de la
  // rotation, pas à deux.
  //
  // Ces deux tests-ci sont ceux qui mordent : un délai de grâce ramené à une
  // minute les fait tomber, alors qu'il passait les tests à deux secondes.

  test('une relance 62 secondes après la rotation RÉUSSIT encore', async () => {
    const consomme = ligne({
      revokedAt: new Date(Date.now() - 62 * 1000),
      rotatedAt: new Date(Date.now() - 62 * 1000),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    const r = await RefreshTokenService.faireTourner(jetonPour(), {
      userAgent: 'Dart/3.5 (dart:io)',
    });

    expect(r.valide).toBe(true);
    expect(r.token).toBeTruthy();
    expect(r.rejeu).toBeUndefined();
  });

  test('et à 62 secondes elle ne fait pas tomber la famille non plus', async () => {
    const consomme = ligne({
      revokedAt: new Date(Date.now() - 62 * 1000),
      rotatedAt: new Date(Date.now() - 62 * 1000),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    await RefreshTokenService.faireTourner(jetonPour());

    expect(logger.warn).not.toHaveBeenCalledWith(
      'refresh_rejeu_detecte',
      expect.anything(),
    );
  });

  test('et elle ne fait PAS tomber la famille', async () => {
    const consomme = ligne({
      revokedAt: new Date(Date.now() - 2000),
      rotatedAt: new Date(Date.now() - 2000),
      remplacePar: 'R2',
    });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.findByPk.mockResolvedValue({ id: 'R2', revokedAt: null, rotatedAt: null });
    RefreshToken.create.mockResolvedValue({ id: 'R3', famille: 'F1' });

    await RefreshTokenService.faireTourner(jetonPour());

    // Si ce test tombe, c'est que la grâce n'est plus évaluée AVANT la
    // détection de rejeu — ou que le délai a été raccourci sous les quelques
    // secondes que met une relance. Dans les deux cas, chaque réponse perdue
    // sur un réseau faible déconnecte tout le parc 1.0.0+12.
    expect(logger.warn).not.toHaveBeenCalledWith(
      'refresh_rejeu_detecte',
      expect.anything(),
    );
  });

  test('le délai couvre au moins le temps que le client met à apprendre son échec', () => {
    // La dérivation est écrite en tête de ce bloc. En un chiffre : 60 s de
    // `timeoutReception` avant que le client sache que sa requête a échoué,
    // plus les 2 s de `Future.delayed` avant sa relance, soit 62 s au plus
    // tôt. Un délai de grâce inférieur serait expiré avant le rejeu qu'il
    // existe pour absorber.
    //
    // Le plancher précédent valait exactement 60 s, ce qui laissait passer
    // une valeur expirant à l'instant même où le téléphone découvre l'échec.
    // 2 minutes, c'est ce plancher plus une marge.
    const { DELAI_GRACE_MS } = RefreshTokenService;
    expect(DELAI_GRACE_MS).toBeGreaterThanOrEqual(2 * 60 * 1000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  La famille se transmet le long de la chaîne
// ═══════════════════════════════════════════════════════════════════════════

describe('la famille', () => {
  test("une connexion ouvre une famille : la ligne est sa propre racine", async () => {
    await RefreshTokenService.emettre(UID);

    const enregistre = RefreshToken.create.mock.calls[0][0];
    expect(enregistre.id).toBeTruthy();
    expect(enregistre.famille).toBe(enregistre.id);
  });

  test('une rotation reste dans la famille de son prédécesseur', async () => {
    const consomme = ligne({ famille: 'F-racine' });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.create.mockResolvedValue({ id: 'R2', famille: 'F-racine' });

    await RefreshTokenService.faireTourner(jetonPour());

    const enregistre = RefreshToken.create.mock.calls[0][0];
    expect(enregistre.famille).toBe('F-racine');
  });

  test('une rotation d\'une ligne ancienne ouvre la famille sur elle', async () => {
    // `famille` à NULL : la rotation adopte l'identifiant du prédécesseur,
    // ce qui rattache la chaîne qui démarre ici.
    const consomme = ligne({ id: 'R-vieux', famille: null });
    RefreshToken.findOne.mockResolvedValue(consomme);
    RefreshToken.create.mockResolvedValue({ id: 'R2', famille: 'R-vieux' });

    await RefreshTokenService.faireTourner(jetonPour());

    expect(RefreshToken.create.mock.calls[0][0].famille).toBe('R-vieux');
  });
});
