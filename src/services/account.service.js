const { Utilisateur, Boutique, UserOtp, Commande, TokenBlacklist, RefreshToken } = require('../models');
const { sendOtpEmail } = require('./resend.service');
const logger = require('../utils/logger');
const bcrypt = require('bcryptjs');
const { randomInt, randomUUID } = require('crypto');
const { Op } = require('sequelize');
const sequelize = require('../config/db');
const { uploadImage } = require('./stockage/upload.service');
const { bcryptConfig } = require('../config/security');
const AuditService = require('./audit.service');
const { NotFoundError, TooManyRequestsError } = require('../errors/AppError');
const { normaliserTelephone, erreurTelephone, variantesTelephone } = require('../utils/telephone');
const { estEmailValide } = require('../utils/email');
const { tracerAction, tracerAlerte, masquerIdentifiant } = require('../utils/journalActions');

// Protection brute-force OTP par email (en mémoire — Redis recommandé en prod)
const _otpAttempts = new Map();
const OTP_MAX_ATTEMPTS = 5;
const OTP_WINDOW_MS   = 15 * 60 * 1000;

function _checkOtpLimit(email) {
  const now = Date.now();
  let entry = _otpAttempts.get(email);
  if (entry && now >= entry.resetAt) { _otpAttempts.delete(email); entry = null; }
  if (entry && entry.count >= OTP_MAX_ATTEMPTS) {
    const restantMin = Math.ceil((entry.resetAt - now) / 60000);
    throw new TooManyRequestsError(`Trop de tentatives OTP. Réessayez dans ${restantMin} minute(s).`);
  }
  if (!entry) { _otpAttempts.set(email, { count: 1, resetAt: now + OTP_WINDOW_MS }); }
  else { entry.count++; }
}

function _resetOtpLimit(email) { _otpAttempts.delete(email); }

class AccountService {

  static async getMe(userId) {
    const utilisateur = await Utilisateur.findByPk(userId, {
      attributes: { exclude: ['mot_de_passe'] },
      include: [
        { model: Boutique, as: 'boutiques', required: false }
      ]
    });
    if (!utilisateur) throw new NotFoundError('Utilisateur introuvable');
    return utilisateur;
  }

  static async updateProfile({ userId, data, photoFile }) {
    const t = await sequelize.transaction();
    try {
      const utilisateur = await Utilisateur.findByPk(userId, { transaction: t });
      if (!utilisateur) throw new NotFoundError('Utilisateur introuvable');

      const { nom, prenom, adresse, ville } = data;
      let { email, telephone } = data;

      if (email !== undefined && email !== null && email !== '') {
        email = String(email).trim().toLowerCase();
        if (!estEmailValide(email)) {
          await t.rollback();
          return { success: false, message: 'Adresse e-mail invalide.' };
        }
      }

      // Numéro au format international, vérifié selon son pays.
      if (telephone) {
        const erreur = erreurTelephone(telephone);
        if (erreur) {
          await t.rollback();
          return { success: false, message: erreur };
        }
        telephone = normaliserTelephone(telephone);
      }

      if (email && email !== utilisateur.email) {
        const exist = await Utilisateur.findOne({ where: { email }, transaction: t });
        if (exist) {
          await t.rollback();
          return { success: false, message: 'Cet email est déjà utilisé' };
        }
      }

      if (telephone && telephone !== utilisateur.telephone) {
        const exist = await Utilisateur.findOne({ where: { telephone: variantesTelephone(telephone) }, transaction: t });
        if (exist && exist.id !== utilisateur.id) {
          await t.rollback();
          return { success: false, message: 'Ce numéro de téléphone est déjà utilisé' };
        }
      }

      let photoUrl = utilisateur.photoProfil;
      if (photoFile?.buffer) {
        photoUrl = await uploadImage(photoFile.buffer, 'profils');
      }

      await utilisateur.update({ nom, prenom, email, telephone, adresse, ville, photoProfil: photoUrl }, { transaction: t });
      await t.commit();

      const updated = utilisateur.toJSON();
      delete updated.mot_de_passe;
      return { success: true, message: 'Profil mis à jour', utilisateur: updated };
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }

  /**
   * Changement de mot de passe depuis l'application.
   *
   * Ce chemin ne fermait AUCUNE session. C'est pourtant le geste qu'on fait
   * précisément quand on soupçonne un vol : le jeton de rafraîchissement de
   * celui qui détenait la session restait en base, et il vit dix ans. Les
   * deux autres chemins — `auth.service.changerMotDePasse` (tableau de bord)
   * et `resetPassword` (mot de passe oublié) — révoquaient déjà. Seul
   * celui-ci, le plus utilisé, était muet.
   *
   * On ferme les AUTRES sessions, pas celle qui appelle : l'application
   * publiée en 1.0.0+12 serait sinon partie à l'écran de connexion dans
   * l'heure, et le parcours doit rester identique. `sessionId` vient du claim
   * `sid` du jeton d'accès (voir `auth.middleware`).
   *
   * @param {{ sessionId?: string }} contexte
   */
  static async changePassword(userId, ancienMdp, nouveauMdp, contexte = {}) {
    const utilisateur = await Utilisateur.findByPk(userId);
    if (!utilisateur) throw new NotFoundError('Utilisateur introuvable');

    const valid = await bcrypt.compare(ancienMdp, utilisateur.mot_de_passe);
    if (!valid) {
      // Session valide, ancien mot de passe faux : signature d'un jeton volé.
      tracerAlerte('mot_de_passe.echec_verification', {
        utilisateurId: userId,
        sessionId: contexte.sessionId,
      });
      return { success: false, message: 'Ancien mot de passe incorrect' };
    }

    const hash = await bcrypt.hash(nouveauMdp, bcryptConfig.saltRounds);
    await utilisateur.update({ mot_de_passe: hash });

    tracerAction('mot_de_passe.change', {
      utilisateurId: userId,
      role: utilisateur.role,
      portee: contexte.sessionId ? 'autres_sessions' : 'aucune_session_fermee',
    });

    const RefreshTokenService = require('./refreshToken.service');
    if (!contexte.sessionId) {
      // Jeton émis avant la mise en place du claim : on ne sait pas quelle
      // session épargner. Tout révoquer déconnecterait l'application, donc on
      // ne révoque rien et on le note. Un jeton d'accès vit une heure : le cas
      // disparaît de lui-même une heure après le déploiement.
      logger.warn('changement_mdp_sans_session', { utilisateurId: userId });
      return { success: true, message: 'Mot de passe modifié avec succès' };
    }

    const fermees = await RefreshTokenService.revoquerAutres(userId, contexte.sessionId);

    return {
      success: true,
      message: fermees
        ? 'Mot de passe modifié avec succès. Vos autres sessions ont été fermées.'
        : 'Mot de passe modifié avec succès. Aucune autre session n\'était ouverte.',
    };
  }

  static async forgotPassword(email) {
    // Les adresses sont stockées en minuscules. Sans cette normalisation,
    // « Foo@Bar.com » ne trouvait personne, répondait « Si cet email
    // existe… » et n'envoyait rien : la personne attendait un message qui ne
    // partirait jamais. Partout ailleurs le projet fait la même chose.
    const adresse = String(email || '').trim().toLowerCase();

    const utilisateur = await Utilisateur.findOne({ where: { email: adresse } });
    if (!utilisateur) {
      // La RÉPONSE reste volontairement identique (pas d'oracle d'énumération),
      // mais le JOURNAL, lui, dit la vérité : une rafale de « mot de passe
      // oublié » sur des adresses inconnues est un balayage, et sans cette
      // ligne il serait rigoureusement invisible — la réponse étant la même
      // qu'un succès, le journal HTTP ne montre que des 200.
      tracerAlerte('mot_de_passe.code_demande_adresse_inconnue', {
        identifiant: masquerIdentifiant(adresse),
      });
      return { success: true, message: 'Si cet email existe, un code OTP a été envoyé' };
    }

    const otp = randomInt(100000, 1000000).toString();
    const otpHash = await bcrypt.hash(otp, bcryptConfig.saltRounds);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1h

    await UserOtp.destroy({ where: { utilisateurId: utilisateur.id } });
    await UserOtp.create({ utilisateurId: utilisateur.id, otpHash, expiresAt });

    // Réinitialiser le compteur de tentatives pour cette adresse
    _resetOtpLimit(adresse);

    try {
      await sendOtpEmail({ to: utilisateur.email, nom: utilisateur.nom, otp });
    } catch (mailErr) {
      logger.warn('[OTP] Échec envoi email Resend', { message: mailErr.message });
      if (process.env.NODE_ENV !== 'production') {
        logger.info(`[OTP DEV] Code pour ${adresse}: ${otp}`);
      }
    }

    tracerAction('mot_de_passe.code_demande', {
      utilisateurId: utilisateur.id,
      role: utilisateur.role,
    });

    return { success: true, message: 'Si cet email existe, un code OTP a été envoyé' };
  }

  static async resetPassword(email, otp, nouveauMdp) {
    const adresse = String(email || '').trim().toLowerCase();

    // Limite par email avant de vérifier le code (5 essais par code, comme l'inscription)
    _checkOtpLimit(adresse);

    // UN SEUL MESSAGE POUR TOUS LES REFUS — A-04.
    //
    // Cette méthode répondait « Email introuvable » pour une adresse inconnue
    // et « Code OTP invalide ou expiré » pour une adresse inscrite : le même
    // oracle d'énumération que M-01 à la connexion, en une requête, et sans
    // même avoir besoin d'un code. `forgotPassword`, juste au-dessus, était
    // prudent — celui-ci défaisait sa prudence.
    //
    // Le parcours ne perd rien : qui a demandé un code sait quelle adresse il
    // a saisie, et `forgotPassword` lui a déjà répondu « si cet email
    // existe… ». Une seule phrase, donc, pour l'adresse inconnue, le compte
    // fermé, le code absent, expiré ou faux.
    // LE MESSAGE EST UN, LE JOURNAL EST PRÉCIS. L'appelant reçoit toujours la
    // même phrase — c'est tout l'objet de A-04 — mais le serveur, lui, note
    // laquelle des quatre causes s'est présentée. Sans cette distinction, un
    // code faux essayé cinquante fois et cinquante adresses inconnues
    // laissaient exactement la même trace : aucune.
    const refuser = (raison, utilisateurId) => {
      tracerAlerte('mot_de_passe.reinitialisation_refusee', {
        raison,
        utilisateurId,
        identifiant: utilisateurId ? undefined : masquerIdentifiant(adresse),
      });
      return { success: false, message: 'Code OTP invalide ou expiré' };
    };

    const utilisateur = await Utilisateur.findOne({ where: { email: adresse } });
    if (!utilisateur) return refuser('adresse_inconnue');
    // Un compte supprimé ne peut plus se connecter : lui réinitialiser son
    // mot de passe n'a pas de sens, et le dire désignerait l'adresse.
    if (utilisateur.compteSupprime) return refuser('compte_supprime', utilisateur.id);

    const otpRecord = await UserOtp.findOne({
      where: {
        utilisateurId: utilisateur.id,
        expiresAt: { [Op.gte]: new Date() }
      }
    });

    if (!otpRecord) return refuser('code_absent_ou_expire', utilisateur.id);

    const valid = await bcrypt.compare(otp, otpRecord.otpHash);
    if (!valid) return refuser('code_incorrect', utilisateur.id);

    _resetOtpLimit(adresse); // succès — réinitialiser le compteur

    const hash = await bcrypt.hash(nouveauMdp, bcryptConfig.saltRounds);
    await utilisateur.update({ mot_de_passe: hash });
    await otpRecord.destroy();

    // `changerMotDePasse` ferme déjà les autres sessions, pour la raison
    // qu'il expose : on change son mot de passe quand on soupçonne une
    // fuite. Ce chemin-ci — « mot de passe oublié » — le mérite DAVANTAGE :
    // c'est celui qu'emprunte la personne qui a perdu la main sur son
    // compte. Sans cette révocation, celui qui détenait une session y
    // restait connecté après la réinitialisation, et le geste ne reprenait
    // rien.
    const RefreshTokenService = require('./refreshToken.service');
    await RefreshTokenService.revoquerTout(utilisateur.id);
    require('./socket.service').couperSocketsUtilisateur(utilisateur.id);

    // La prise de contrôle légitime d'un compte. C'est aussi, mot pour mot, le
    // geste final d'une prise de contrôle illégitime : cette ligne et la
    // `connexion.reussie` qui la suit sont ce qu'on relit en premier quand un
    // vendeur dit « je n'ai plus accès à mon compte ».
    tracerAction('mot_de_passe.reinitialise', {
      utilisateurId: utilisateur.id,
      role: utilisateur.role,
      portee: 'toutes_les_sessions',
    });

    return {
      success: true,
      message: 'Mot de passe réinitialisé avec succès. Vos sessions ouvertes ont été fermées.',
    };
  }

  // ----
  // Suppression de compte en libre-service (conformité Google Play "Account Deletion")
  // Soft-delete (paranoid) + anonymisation des données personnelles : préserve l'intégrité
  // référentielle des commandes historiques liées à d'autres utilisateurs.
  static async deleteAccount(userId, { motif, token, expiresAt } = {}) {
    const t = await sequelize.transaction();
    try {
      const utilisateur = await Utilisateur.findByPk(userId, { transaction: t });
      if (!utilisateur) {
        await t.rollback();
        return { success: false, message: 'Utilisateur introuvable' };
      }

      // Bloque la suppression si des commandes sont en cours (Acheteur ou Vendeur),
      // c'est-à-dire ni livrées ni annulées
      const commandeEnCours = await Commande.findOne({
        where: {
          [Op.or]: [{ acheteurId: userId }, { vendeurId: userId }],
          statut: { [Op.notIn]: ['livree', 'annulee', 'rejetee'] }
        },
        transaction: t
      });

      if (commandeEnCours) {
        await t.rollback();
        return {
          success: false,
          message: 'Vous avez des commandes en cours, veuillez les finaliser avant de supprimer votre compte'
        };
      }

      // Les données du compte restent en base : il est seulement marqué
      // supprimé. La connexion est refusée (« Ce compte a été supprimé »), et
      // son e-mail comme son numéro ne peuvent pas ouvrir un nouveau compte.
      await utilisateur.update({
        compteSupprime: true,
        dateSuppression: new Date(),
        statut: 'inactif',
      }, { transaction: t });

      // La boutique d'un vendeur disparaît avec son compte.
      await Boutique.update({ statut: 'inactif' }, { where: { vendeurId: userId }, transaction: t });

      // Toutes ses sessions sont fermées.
      await RefreshToken.destroy({ where: { utilisateurId: userId }, transaction: t });

      await t.commit();

      // Révoque le token courant (best-effort, hors transaction — la suppression est déjà actée)
      if (token) {
        try {
          await TokenBlacklist.create({ token, expiresAt: expiresAt || new Date(Date.now() + 3600000) });
        } catch (blErr) {
          logger.warn('[deleteAccount] Échec révocation token', { message: blErr.message });
        }
      }

      // Le compte est fermé : ses sockets ouverts n'ont plus à recevoir
      // messages ni notifications.
      require('../services/socket.service').couperSocketsUtilisateur(userId);

      // LA TRACE QUI DOIT SURVIVRE AU COMPTE. Celle du journal d'audit, juste
      // en dessous, vit dans la même base que le compte supprimé : elle suffit
      // tant que la base va bien, et disparaît avec elle. Celle-ci part sur la
      // sortie standard, donc chez l'hébergeur — c'est la seule qui répond
      // encore à « qui a fermé ce compte, et quand » après une restauration.
      tracerAction('compte.supprime', {
        utilisateurId: userId,
        role: utilisateur.role,
        via: 'libre_service',
        motif: motif || undefined,
      });

      // Journal interne du motif de suppression (analytics) — ne doit jamais faire échouer l'opération
      AuditService.enregistrer({
        adminId: userId,
        action: 'compte_supprime_utilisateur',
        cible: 'utilisateur',
        cibleId: userId,
        details: { motif: motif || null }
      });

      return { success: true, message: 'Votre compte a été supprimé.' };
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }
}

module.exports = AccountService;
