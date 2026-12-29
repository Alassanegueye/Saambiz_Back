const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { RefreshToken } = require('../models');
const { jwtConfig, refreshTokenConfig } = require('../config/security');
const logger = require('../utils/logger');
const echecIgnore = require('../utils/echecIgnore');
const { tracerAlerte } = require('../utils/journalActions');

/**
 * Cycle de vie des jetons de rafraîchissement.
 *
 * Toute la logique tient ici pour que l'émission, la rotation et la
 * révocation restent cohérentes : trois endroits différents qui manipulent
 * ces jetons finissent toujours par diverger sur un détail — et le détail,
 * en sécurité, c'est la faille.
 */
/**
 * Délai pendant lequel un jeton déjà remplacé peut encore être présenté.
 *
 * ━━ CETTE CONSTANTE PORTE LE PARC DÉJÀ INSTALLÉ. NE PAS LA RACCOURCIR. ━━
 *
 * Le lien de cause à effet traverse deux dépôts, il est donc introuvable pour
 * qui ne lit que celui-ci. Le voici.
 *
 * L'application publiée en 1.0.0+12 — celle qui est sur les téléphones, et
 * qu'on ne peut pas mettre à jour — relance `/auth/refresh` AVEC LE MÊME
 * JETON après un `receiveTimeout` : un cas où la requête EST partie et a
 * abouti. Sur un réseau sénégalais, c'est banal. La requête arrive, le serveur
 * consomme le jeton et répond, la réponse se perd en route, et la relance
 * présente un jeton déjà consommé.
 *
 * Ce rejeu-là est LÉGITIME. S'il faisait tomber la famille, chaque réponse
 * perdue deviendrait une déconnexion forcée — pour tout le parc, d'un coup.
 *
 * Ce qui l'évite est l'ORDRE des contrôles dans `faireTourner` : la grâce est
 * évaluée D'ABORD, et `_rejeuDetecte` ne s'exécute que si elle ne s'applique
 * pas. La révocation de famille ne vise donc que le rejeu HORS grâce — un
 * jeton exfiltré et retenté plus tard, exactement sa cible.
 *
 * ━━ LA PREUVE, PARCE QU'ELLE A DÉJÀ ÉTÉ LUE À L'ENVERS ━━
 *
 * Ce lien a été nié une fois dans ce même commentaire, sur la foi de l'état
 * ACTUEL du dépôt mobile — où `receiveTimeout` ne figure plus. L'erreur est
 * facile : `git log -S` signale un commit quand le NOMBRE d'occurrences
 * change, sans dire dans quel sens. Les commandes qui tranchent, dans
 * `Saambiz_Mobile` :
 *
 *   git show c721d33:lib/core/services/session_service.dart \
 *     | grep -A6 "_vautUneRelance(DioException"
 *
 * `c721d33` est `chore: build 12`, soit le parc publié. Cette lecture directe
 * rend QUATRE types, `receiveTimeout` compris. Et dans la même version,
 * `reprendre()` enchaîne `await Future.delayed(const Duration(seconds: 2))`
 * puis un second `dio.post('/auth/refresh')`.
 *
 *   git show d7777d8 -- …/session_service.dart | grep "DioExceptionType"
 *     → des lignes « + » : d7777d8 (11 nov.) INTRODUIT les quatre types.
 *   git show ca814b6 -- …/session_service.dart | grep "DioExceptionType"
 *     → des lignes « - » : ca814b6 (28 nov.) retire receiveTimeout.
 *   git merge-base --is-ancestor ca814b6 c721d33  → FAUX.
 *
 * Le build 12 se situe donc ENTRE l'introduction et le retrait. Le correctif
 * mobile est postérieur au parc publié : « le client ne relance plus » est
 * vrai des nouvelles versions, et le sera des téléphones bien plus tard.
 *
 * ━━ OÙ EXACTEMENT, PARCE QUE LE CHERCHER AU MAUVAIS ENDROIT FAIT CONCLURE
 *    QUE LA PRÉMISSE EST FAUSSE ━━
 *
 *   git show c721d33:…/session_service.dart | grep -n "_vautUneRelance"
 *     → 110 : la définition ;  130 : UN SEUL site d'appel.
 *
 * Ce site est dans `reprendre()` (déclarée ligne 120) : la reprise d'un compte
 * mémorisé dont la session est restée ouverte, donc un toucher sur l'écran de
 * choix de compte. C'est là, et seulement là, que le client enchaîne
 * `Future.delayed(2 s)` puis un second `dio.post('/auth/refresh')`.
 *
 * `_renouveler()`, le chemin du 401 ordinaire, ne poste QU'UNE FOIS : un
 * `dio.post`, aucun `delayed`. La fenêtre de 62 secondes porte donc sur la
 * REPRISE DE COMPTE, pas sur chaque rafraîchissement. Qui cherche la relance
 * dans le chemin du 401 ne la trouvera pas, et en déduira à tort que tout ceci
 * est faux.
 *
 * La conclusion ne bouge pas pour autant : `reprendre()` fait tourner le jeton
 * exactement comme `_renouveler()`, et c'est le même `faireTourner` qui le
 * reçoit.
 *
 * À ne pas confondre non plus avec `rejeu_reseau.dart`, qui est un troisième
 * mécanisme : celui-là ne rejoue que les GET et HEAD, et n'est pas branché sur
 * le Dio de session. Ce n'est pas lui qui rejoue le jeton.
 *
 * ━━ D'OÙ VIENNENT CES DIX MINUTES ━━
 *
 *   60 s  `timeoutReception` du client (`lib/core/config/env.dart`) : le temps
 *         qu'il met à APPRENDRE que sa requête a échoué
 * +  2 s  `Future.delayed` avant la relance, dans `reprendre()`
 * = 62 s  le rejeu arrive au plus tôt là
 * +       marge  →  plancher de 2 minutes
 *
 * Valeur retenue : 10 minutes, qui couvre en plus l'application fermée
 * pendant la réponse et rouverte un peu plus tard, et la personne qui
 * réessaie elle-même — ce rejeu-là n'est borné par rien.
 *
 * Au-delà, la famille tombe et la personne retape son mot de passe : c'est le
 * comportement d'avant, donc pas une régression — mais ce n'est pas
 * rattrapable, d'où la marge.
 *
 * `rejeuJetonRenouvellement.test.js` fige tout ceci, section « le parc déjà
 * installé » : le plancher de 2 minutes, et deux relances jouées à 62 s. Un
 * délai ramené à une minute fait tomber ces trois tests.
 */
const DELAI_GRACE_MS = 10 * 60 * 1000;

class RefreshTokenService {
  /**
   * Exposé pour que le délai de grâce soit VÉRIFIABLE par un test. Voir le
   * commentaire de `DELAI_GRACE_MS` : cette valeur porte le parc installé, et
   * une protection qu'aucun test ne retient se perd au premier remaniement.
   */
  static get DELAI_GRACE_MS() {
    return DELAI_GRACE_MS;
  }

  /** Empreinte stockée en base. Le jeton en clair ne sort jamais d'ici. */
  static _hash(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * Émet un refresh, l'enregistre hashé, et applique le plafond de sessions.
   * @param {object} contexte - `userAgent` et `ip` pour l'écran des appareils,
   *   `famille` pour rester dans la chaîne d'une session existante (une
   *   rotation) au lieu d'en ouvrir une nouvelle (une connexion).
   */
  static async emettre(utilisateurId, contexte = {}) {
    // `jti` aléatoire : sans lui, deux jetons émis pour le même utilisateur
    // dans la même seconde ont une charge utile identique — `iat` est en
    // secondes — donc la même signature et la même empreinte. La rotation
    // révoquerait alors le jeton qu'elle vient d'émettre, et l'utilisateur
    // serait déconnecté au rafraîchissement suivant.
    const token = jwt.sign(
      { id: utilisateurId, jti: crypto.randomUUID() },
      jwtConfig.refreshSecret,
      { expiresIn: jwtConfig.refreshExpiresIn }
    );

    const expiresAt = new Date(
      Date.now() + refreshTokenConfig.dureeJours * 24 * 60 * 60 * 1000
    );

    // L'identifiant est tiré ici, et non laissé au défaut du modèle : une
    // connexion ouvre une famille dont elle est la racine, et il faut
    // connaître l'identifiant AVANT l'insertion pour l'y écrire.
    const id = crypto.randomUUID();

    const ligne = await RefreshToken.create({
      id,
      utilisateurId,
      tokenHash: this._hash(token),
      expiresAt,
      // Une rotation hérite de la famille de son prédécesseur ; une connexion
      // en ouvre une neuve.
      famille: contexte.famille || id,
      userAgent: (contexte.userAgent || '').slice(0, 255) || null,
      adresseIp: contexte.ip || null,
    });

    await this._appliquerPlafond(utilisateurId);
    return contexte.avecLigne ? { token, ligne } : token;
  }

  /**
   * Vérifie un refresh : signature, puis présence en base et non-révocation.
   *
   * La double vérification est le point important. Un jeton signé mais absent
   * de la table est un jeton révoqué — c'est ce qui rend la déconnexion et la
   * coupure d'un appareil réellement effectives.
   */
  static async verifier(token) {
    let charge;
    try {
      charge = jwt.verify(token, jwtConfig.refreshSecret, jwtConfig.optionsVerification);
    } catch {
      return { valide: false, motif: 'Jeton de rafraîchissement invalide ou expiré' };
    }

    const enregistrement = await RefreshToken.findOne({
      where: { tokenHash: this._hash(token) },
    });

    if (!enregistrement) {
      // Signature valide mais absent de la table : soit révoqué, soit émis
      // avant la mise en place de ce stockage. On trace, c'est le signal
      // qu'on verrait en cas de rejeu d'un jeton volé.
      logger.warn('refresh_token_inconnu', { utilisateurId: charge.id });
      return { valide: false, motif: 'Session expirée, reconnectez-vous' };
    }
    if (enregistrement.revokedAt) {
      return { valide: false, motif: 'Session révoquée, reconnectez-vous' };
    }
    if (enregistrement.expiresAt < new Date()) {
      return { valide: false, motif: 'Session expirée, reconnectez-vous' };
    }

    // INACTIVITÉ. Un jeton vit dix ans ; une session, une semaine de
    // silence. Sans cette borne, un téléphone reposé pendant des mois
    // rouvrait directement sur le compte — et un téléphone perdu restait
    // ouvert indéfiniment.
    //
    // L'âge de la ligne suffit à le dire : chaque rotation en écrit une
    // neuve, donc `createdAt` est l'heure du dernier usage. La fenêtre
    // glisse à chaque renouvellement, elle ne plafonne pas la session :
    // qui revient au moins une fois par semaine n'est jamais coupé.
    const inactif = Date.now() - new Date(enregistrement.createdAt).getTime();
    if (inactif > refreshTokenConfig.inactiviteMaxMs) {
      // Révoquée plutôt que laissée en place : le jeton ne doit pas pouvoir
      // resservir, et la révocation se lit dans les sessions de l'appareil.
      await enregistrement.update({ revokedAt: new Date() }).catch(echecIgnore('révocation du jeton de rafraîchissement'));
      logger.info('refresh_inactivite', {
        utilisateurId: charge.id,
        inactifMinutes: Math.round(inactif / 60000),
      });
      return {
        valide: false,
        motif: 'Vous avez été déconnecté après une semaine sans activité. Reconnectez-vous.',
        inactivite: true,
      };
    }

    return { valide: true, utilisateurId: charge.id, enregistrement };
  }

  /**
   * Rotation : révoque l'ancien jeton et en émet un neuf.
   *
   * Un refresh ne sert qu'une fois. Si le même est présenté deux fois, la
   * seconde tentative échoue — ce qui trahit un vol au lieu de le laisser
   * passer inaperçu.
   */
  static async faireTourner(ancienToken, contexte = {}) {
    let controle = await this.verifier(ancienToken);
    let parGrace = false;

    // Délai de grâce : le jeton vient d'être remplacé par une rotation, mais
    // le téléphone n'a jamais reçu le remplaçant (réseau coupé, application
    // fermée pendant la réponse, deux renouvellements simultanés). Plutôt que
    // de déconnecter l'utilisateur, on coupe le remplaçant perdu et on en
    // émet un autre. Une déconnexion (révocation sans rotation) n'en profite
    // jamais.
    if (!controle.valide) {
      // Une session fermée pour inactivité ne profite d'aucun rattrapage :
      // le délai de grâce existe pour un remplaçant perdu en chemin, pas
      // pour rouvrir ce que le temps a fermé.
      if (controle.inactivite) return controle;

      const grace = await this._dansLeDelaiDeGrace(ancienToken);
      if (!grace) {
        // RÉUTILISATION. Un jeton déjà consommé qui revient veut dire qu'une
        // COPIE circule : le refuser ne suffit pas, celui qui détient la
        // copie garde sa propre session. Toute la chaîne tombe.
        const rejeu = await this._rejeuDetecte(ancienToken);
        if (rejeu) {
          const revoquees = await this.revoquerFamille(rejeu);
          // LE SIGNAL DE VOL LE PLUS FIABLE DE TOUT LE SERVEUR : un jeton
          // déjà consommé qui revient. Il portait son propre message, donc
          // il manquait à qui relit « toutes les actions sensibles » après un
          // incident — c'est pourtant la première ligne qu'on y cherche.
          tracerAlerte('session.rejeu_detecte', {
            utilisateurId: rejeu.utilisateurId,
            famille: rejeu.famille || rejeu.id,
            sessionsRevoquees: revoquees,
            appareil: (contexte.userAgent || '').slice(0, 160) || null,
            ip: contexte.ip || null,
          });
          return {
            valide: false,
            rejeu: true,
            motif: 'Cette session a été fermée : son jeton avait déjà été utilisé. Reconnectez-vous.',
          };
        }
        return controle;
      }

      parGrace = true;
      // Le successeur encore vivant est évincé, ET il désigne son
      // remplaçant. Ce marquage est ce qui permettra, quand son porteur
      // légitime le présentera à son tour, de reconnaître un rejeu plutôt
      // qu'une déconnexion — voir `_rejeuDetecte`.
      controle = { valide: true, utilisateurId: grace.utilisateurId, enregistrement: grace };
      logger.info('refresh_delai_de_grace', { utilisateurId: grace.utilisateurId });
    }

    const famille = controle.enregistrement.famille || controle.enregistrement.id;

    const { token: nouveau, ligne } = await this.emettre(
      controle.utilisateurId,
      { ...contexte, famille, avecLigne: true },
    );

    if (parGrace) {
      // Les frères encore vivants de la famille sont évincés par le jeton
      // qu'on vient d'émettre : une famille n'a qu'un jeton utilisable à la
      // fois. `remplacePar` dit par QUI, et c'est la signature qui distingue
      // « évincé » de « déconnecté ».
      await RefreshToken.update(
        { revokedAt: new Date(), remplacePar: ligne?.id ?? null },
        { where: { famille, revokedAt: null } },
      );
      // Et surtout : on ne repousse PAS `rotatedAt`. Sinon un rejeu toutes
      // les neuf minutes rouvrirait une fenêtre de dix minutes de plus,
      // indéfiniment, et la détection ne se déclencherait jamais. La fenêtre
      // part de la PREMIÈRE rotation.
      await controle.enregistrement.update({ remplacePar: ligne?.id ?? null });
    } else {
      await controle.enregistrement.update({
        revokedAt: controle.enregistrement.revokedAt || new Date(),
        rotatedAt: new Date(),
        // La ligne du remplaçant sert au délai de grâce ; sans elle, la
        // rotation reste valable, seul ce filet manque.
        remplacePar: ligne?.id ?? null,
      });
    }

    // Le code d'accès vérifié (administrateurs) suit la session à travers la
    // rotation. Posé APRÈS la rotation, donc après la grâce comme après le
    // chemin ordinaire : dans les deux cas `controle.enregistrement` est la
    // ligne que le nouveau jeton remplace, c'est bien d'elle qu'il hérite.
    const codeAcces = await this._transmettreCodeAcces(controle.enregistrement.id, ligne?.id);

    return {
      valide: true, utilisateurId: controle.utilisateurId, token: nouveau, ligne, codeAcces,
    };
  }

  /** La ligne d'un jeton, si sa signature tient. */
  static async _ligneDuJeton(token) {
    try {
      jwt.verify(token, jwtConfig.refreshSecret, jwtConfig.optionsVerification);
    } catch {
      return null;
    }
    return RefreshToken.findOne({ where: { tokenHash: this._hash(token) } });
  }

  /**
   * Le code d'accès vérifié (administrateurs) suit la session : la ligne
   * remplaçante reprend le drapeau de l'ancienne. Renvoie vrai s'il est posé.
   * Colonne absente (migration non passée) : faux, le code sera redemandé.
   */
  static async _transmettreCodeAcces(ancienId, nouveauId) {
    if (!ancienId || !nouveauId) return false;
    try {
      const [lignes] = await RefreshToken.sequelize.query(
        `UPDATE refresh_token n SET code_acces_verifie_le = a.code_acces_verifie_le
         FROM refresh_token a
         WHERE n.id = :nouveau AND a.id = :ancien AND a.code_acces_verifie_le IS NOT NULL
         RETURNING n.id`,
        { replacements: { nouveau: nouveauId, ancien: ancienId } },
      );
      return Array.isArray(lignes) && lignes.length > 0;
    } catch (err) {
      logger.warn('refresh_code_acces', { message: err.message });
      return false;
    }
  }

  /** Jeton remplacé par une rotation il y a moins de DELAI_GRACE_MS. */
  static async _dansLeDelaiDeGrace(token) {
    const ligne = await this._ligneDuJeton(token);
    if (!ligne || !ligne.rotatedAt) return null;
    if (Date.now() - new Date(ligne.rotatedAt).getTime() > DELAI_GRACE_MS) return null;
    if (ligne.expiresAt < new Date()) return null;
    // Le remplaçant a été fermé par une déconnexion : pas de grâce.
    if (ligne.remplacePar) {
      const suivant = await RefreshToken.findByPk(ligne.remplacePar);
      if (suivant && suivant.revokedAt && !suivant.rotatedAt) return null;
    }
    return ligne;
  }

  /**
   * Le jeton présenté est-il le rejeu d'un jeton déjà consommé ?
   *
   * Deux signatures, et deux seulement :
   *
   *   - ROTATION HORS FENÊTRE (`rotatedAt` renseigné) : ce jeton a servi, son
   *     remplaçant est parti depuis plus de dix minutes. Un appareil qui
   *     avait perdu la réponse serait revenu tout de suite ; celui qui
   *     revient maintenant détient une copie.
   *
   *   - ÉVINCÉ PAR LA GRÂCE (`revokedAt` renseigné, `rotatedAt` nul, mais
   *     `remplacePar` renseigné) : c'est le propriétaire légitime qui revient
   *     avec le jeton qu'on lui a pris sous les pieds pendant qu'un autre
   *     rejouait son prédécesseur. C'est le moment où la session du voleur
   *     doit tomber.
   *
   * Une déconnexion révoque sans jamais désigner de successeur, et le
   * plafond de sessions non plus : `remplacePar` nul reste un refus banal.
   * Il le faut — sinon se déconnecter sur un appareil fermerait les autres.
   */
  static async _rejeuDetecte(token) {
    const ligne = await this._ligneDuJeton(token);
    if (!ligne) return null;

    if (ligne.rotatedAt) {
      const age = Date.now() - new Date(ligne.rotatedAt).getTime();
      return age > DELAI_GRACE_MS ? ligne : null;
    }
    if (ligne.revokedAt && ligne.remplacePar) return ligne;
    return null;
  }

  /**
   * Révoque la famille d'un jeton : la chaîne de rotations issue d'une même
   * connexion, et rien d'autre.
   *
   * Pas `revoquerTout` : le téléphone de la personne et sa session sur le
   * tableau de bord sont deux familles distinctes, et un rejeu sur l'une n'a
   * aucune raison de fermer l'autre.
   */
  static async revoquerFamille(ligne) {
    const famille = ligne.famille || ligne.id;
    const [nb] = await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { famille, revokedAt: null } },
    );
    if (nb) logger.info('famille_revoquee', { famille, nb });
    return nb;
  }

  /** Révoque un jeton précis — appelé à la déconnexion. */
  static async revoquer(token) {
    const [nb] = await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { tokenHash: this._hash(token), revokedAt: null } }
    );
    return nb > 0;
  }

  /** Révoque une session désignée par sa ligne — déconnexion sans refresh. */
  static async revoquerParId(utilisateurId, sessionId) {
    if (!sessionId) return 0;
    const [nb] = await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { id: sessionId, utilisateurId, revokedAt: null } },
    );
    return nb;
  }

  /**
   * Révoque toutes les sessions d'un compte SAUF celle qui appelle.
   *
   * C'est ce qu'il faut pour un changement de mot de passe depuis
   * l'application : on reprend la main sur les sessions ouvertes ailleurs
   * sans éjecter la personne de l'écran où elle se trouve. `sessionId` vient
   * du claim `sid` du jeton d'accès.
   *
   * Sans `sessionId` — jeton émis avant la mise en place du claim — on ne
   * révoque RIEN : déconnecter l'application déjà publiée serait un
   * changement de parcours. Un jeton d'accès vivant une heure, le cas
   * disparaît de lui-même une heure après le déploiement.
   */
  static async revoquerAutres(utilisateurId, sessionId) {
    if (!sessionId) return 0;
    const { Op } = require('sequelize');
    const [nb] = await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { utilisateurId, revokedAt: null, id: { [Op.ne]: sessionId } } },
    );
    if (nb) logger.info('autres_sessions_revoquees', { utilisateurId, nb });
    return nb;
  }

  /** Révoque toutes les sessions d'un compte — changement de mot de passe, suspension. */
  static async revoquerTout(utilisateurId) {
    const [nb] = await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { utilisateurId, revokedAt: null } }
    );
    if (nb) logger.info('sessions_revoquees', { utilisateurId, nb });
    return nb;
  }

  /** Sessions actives d'un compte, de la plus récente à la plus ancienne. */
  static async listerSessions(utilisateurId) {
    return RefreshToken.findAll({
      where: { utilisateurId, revokedAt: null },
      order: [['createdAt', 'DESC']],
      attributes: ['id', 'userAgent', 'adresseIp', 'createdAt', 'expiresAt'],
    });
  }

  /** Au-delà du plafond, les sessions les plus anciennes sont révoquées. */
  static async _appliquerPlafond(utilisateurId) {
    const actives = await RefreshToken.findAll({
      where: { utilisateurId, revokedAt: null },
      order: [['createdAt', 'DESC']],
    });
    const surplus = actives.slice(refreshTokenConfig.maxParUtilisateur);
    if (surplus.length === 0) return;

    await RefreshToken.update(
      { revokedAt: new Date() },
      { where: { id: surplus.map((t) => t.id) } }
    );
    logger.info('plafond_sessions_atteint', { utilisateurId, revoquees: surplus.length });
  }

  /**
   * Purge des jetons expirés ou révoqués depuis longtemps.
   * Appelée par le cron ; les révoqués sont gardés 30 jours pour l'audit.
   */
  static async purger() {
    const { Op } = require('sequelize');
    const ilYaUnMois = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    return RefreshToken.destroy({
      where: {
        [Op.or]: [
          { expiresAt: { [Op.lt]: new Date() } },
          { revokedAt: { [Op.lt]: ilYaUnMois } },
        ],
      },
    });
  }
}

module.exports = RefreshTokenService;
