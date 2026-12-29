const { Utilisateur, Boutique, Abonnement, TokenBlacklist, UserOtp } = require('../models');
const InscriptionService = require('./inscription.service');
const { sendWelcomeEmail, sendVerificationEmail } = require('./resend.service');
const logger = require('../utils/logger');
const echecIgnore = require('../utils/echecIgnore');
const { tracerAction, tracerAlerte, masquerIdentifiant } = require('../utils/journalActions');

const bcrypt = require('bcryptjs');
const { randomInt } = require('crypto');
const { bcryptConfig } = require('../config/security');
const { jetonAcces } = require('./jetonAcces');

// Hash bcrypt d'une valeur arbitraire, calculé une fois au chargement du
// module. Sert uniquement à égaliser le temps de réponse du login quand
// l'utilisateur n'existe pas (voir AuthService.login).
const HASH_FACTICE = bcrypt.hashSync('mot_de_passe_factice_anti_timing', 12);
const sequelize = require('../config/db');
const { uploadImage } = require('./stockage/upload.service');
const { appliquerDefautsBoutique, genererSlugUnique } = require('../utils/boutiqueDefaults');
const CategorieBoutiqueService = require('./categories/categorieBoutique.service');
const { normaliserTelephone, erreurTelephone, variantesTelephone } = require('../utils/telephone');
const { messageAccueil } = require('../utils/messageAccueil');
const { refusDeRoleDansApplication } = require('../utils/clientAppel');

class AuthService {

  // ==============================
  // REGISTER
  // ==============================
  static async register({
    nom,
    prenom,
    email,
    mot_de_passe,
    adresse,
    telephone,
    photoProfil,
    role = 'Acheteur',
    boutique,
    // Remis par /auth/inscription/verifier-code. L'adresse a donc déjà été
    // confirmée : le compte naît vérifié, et aucune adresse jamais confirmée
    // ne laisse de ligne utilisateur derrière elle.
    jetonEmail,
  }) {
    const t = await sequelize.transaction();

    try {
      const emailClean = email.trim().toLowerCase();

      // Dans la transaction : si la création échoue plus bas, la ligne de
      // vérification revient avec elle et le jeton reste utilisable.
      await InscriptionService.consommerJeton(emailClean, jetonEmail, t);

      const exist = await Utilisateur.findOne({
        where: { email: emailClean },
        transaction: t
      });

      if (exist) {
        await t.rollback();
        return {
          success: false,
          message: exist.compteSupprime
            ? 'Cette adresse e-mail appartient à un compte supprimé : elle ne peut pas servir à un nouveau compte.'
            : 'Cet email est déjà utilisé',
        };
      }

      const hashedPassword = await bcrypt.hash(mot_de_passe, bcryptConfig.saltRounds);

      // Numéro au format international (« +221771234567 »), vérifié selon
      // les règles de son pays (un numéro sénégalais a 9 chiffres…).
      if (telephone) {
        const erreur = erreurTelephone(telephone);
        if (erreur) {
          await t.rollback();
          return { success: false, message: erreur };
        }
        telephone = normaliserTelephone(telephone);
      } else {
        telephone = null;
      }

      // `telephone` est unique : sans ce contrôle, l'insertion échouerait sur
      // une contrainte et l'utilisateur verrait une erreur technique là où il
      // attend une phrase.
      if (telephone) {
        const parTelephone = await Utilisateur.findOne({
          where: { telephone: variantesTelephone(telephone) },
          transaction: t,
        });

        if (parTelephone) {
          await t.rollback();
          return {
            success: false,
            message: parTelephone.compteSupprime
              ? 'Ce numéro appartient à un compte supprimé : il ne peut pas servir à un nouveau compte.'
              : 'Ce numéro de téléphone est déjà utilisé',
          };
        }
      }

      let photoUrl = null;
      if (photoProfil?.buffer) {
        photoUrl = await uploadImage(photoProfil.buffer, 'profils');
      }

      const utilisateur = await Utilisateur.create({
        nom,
        prenom,
        email: emailClean,
        mot_de_passe: hashedPassword,
        adresse: adresse || null,
        telephone,
        photoProfil: photoUrl,
        role,
        // L'adresse vient d'être confirmée par code : la vérifier une seconde
        // fois après coup n'aurait aucun sens.
        verifie: true,
      }, { transaction: t });

      let abonnementData = null;
      let boutiqueCreated = null;

      if (role === 'Vendeur') {
        const dateDebut = new Date();
        const dateFin = new Date();
        dateFin.setMonth(dateFin.getMonth() + 1);

        const abonnement = await Abonnement.create({
          utilisateurId: utilisateur.id,
          type: 'essai',
          dateDebut,
          dateFin,
          montant: 0
        }, { transaction: t });

        abonnementData = {
          id: abonnement.id,
          type: abonnement.type,
          statut: abonnement.statut,
          dateDebut: abonnement.dateDebut,
          dateFin: abonnement.dateFin,
          montant: abonnement.montant
        };

        if (boutique) {
          if (boutique.telephone) {
            const erreur = erreurTelephone(boutique.telephone);
            if (erreur) {
              await t.rollback();
              return { success: false, message: erreur };
            }
            boutique.telephone = normaliserTelephone(boutique.telephone);
          } else {
            boutique.telephone = null;
          }
          // Téléphone de boutique facultatif (inscription web ou mobile) :
          // `where: { telephone: undefined }` ferait échouer la requête.
          const existBoutique = boutique.telephone
            ? await Boutique.findOne({ where: { telephone: variantesTelephone(boutique.telephone) }, transaction: t })
            : null;

          if (existBoutique) {
            await t.rollback();
            return {
              success: false,
              message: "Ce numéro de téléphone est déjà utilisé par une autre boutique"
            };
          }

          let logoUrl = null;
          if (boutique?.logo?.buffer) {
            logoUrl = await uploadImage(boutique.logo.buffer, 'boutiques');
          }

          // Applique le modèle de boutique par défaut + slug unique
          const donneesBoutique = appliquerDefautsBoutique({
            nom: boutique.nom,
            description: boutique.description,
            localisation: boutique.localisation,
            categorie: boutique.categorie,
            slogan: boutique.slogan,
            telephone: boutique.telephone,
          });
          donneesBoutique.slug = await genererSlugUnique(boutique.nom);

          boutiqueCreated = await Boutique.create({
            ...donneesBoutique,
            logo: logoUrl,
            vendeurId: utilisateur.id
          }, { transaction: t });

          // 1 à 3 catégories ; l'ancien champ `categorie` seul reste accepté.
          await CategorieBoutiqueService.definir(
            boutiqueCreated,
            { categories: boutique.categories, categorie: boutique.categorie },
            { transaction: t },
          );
        }
      }

      await t.commit();

      // APRÈS LE COMMIT, et seulement s'il a lieu : une inscription annulée
      // par un rollback ne doit pas laisser de ligne « compte créé ».
      tracerAction('compte.cree', {
        utilisateurId: utilisateur.id,
        role: utilisateur.role,
        via: 'inscription',
        boutiqueId: boutiqueCreated?.id,
        abonnementId: abonnementData?.id,
      });

      // Emails en arrière-plan (non bloquants)
      sendWelcomeEmail({
        to: emailClean,
        nom: utilisateur.nom,
        prenom: utilisateur.prenom,
        role: utilisateur.role
      }).catch(echecIgnore('e-mail de bienvenue'));

      // Pas de second code de vérification : l'adresse vient d'être
      // confirmée (jetonEmail), et un code de plus embrouillerait le parcours.

      return {
        success: true,
        message: "Inscription réussie. Votre adresse email est vérifiée.",
        utilisateur,
        abonnement: abonnementData,
        boutique: boutiqueCreated
      };

    } catch (err) {
      await t.rollback();

      // Une erreur métier typée porte un message écrit pour l'utilisateur —
      // « Votre vérification a expiré », « Ce numéro est déjà utilisé ». La
      // masquer derrière « erreur serveur » laisserait la personne sans la
      // moindre idée de ce qu'elle doit corriger. On la laisse remonter au
      // gestionnaire global, qui la traduit en son propre code HTTP.
      if (err && err.isOperational) throw err;

      logger.error('auth.register', { message: err.message });
      return {
        success: false,
        message: "Erreur serveur lors de l'inscription"
      };
    }
  }

  // ==============================
  // VÉRIFICATION EMAIL
  // ==============================
  static async verifierEmail(email, code) {
    const utilisateur = await Utilisateur.findOne({ where: { email: email.trim().toLowerCase() } });
    if (!utilisateur) return { success: false, message: 'Email introuvable' };

    if (utilisateur.verifie) {
      return { success: true, message: 'Email déjà vérifié' };
    }

    const otpRecord = await UserOtp.findOne({
      where: {
        utilisateurId: utilisateur.id,
        expiresAt: { [require('sequelize').Op.gte]: new Date() }
      },
      order: [['createdAt', 'DESC']]
    });

    if (!otpRecord) return { success: false, message: 'Code expiré ou invalide. Relancez l\'inscription.' };

    const valid = await bcrypt.compare(code, otpRecord.otpHash);
    if (!valid) return { success: false, message: 'Code de vérification incorrect' };

    await utilisateur.update({ verifie: true });
    await otpRecord.destroy();

    return { success: true, message: 'Email vérifié avec succès. Vous pouvez maintenant vous connecter.' };
  }

  // ==============================
  // RENVOI DU CODE DE VÉRIFICATION
  // ==============================
  // Le mobile propose « Renvoyer le code » après 30 s : on invalide les codes
  // précédents et on en émet un nouveau, valable 24 h comme à l'inscription.
  static async renvoyerCodeVerification(email) {
    const emailClean = String(email || '').trim().toLowerCase();
    const utilisateur = await Utilisateur.findOne({ where: { email: emailClean } });
    // Réponse volontairement identique si l'email n'existe pas : on n'indique
    // pas à un tiers quelles adresses sont inscrites.
    if (!utilisateur) {
      return { success: true, message: "Si un compte existe, un code vient d'être envoyé." };
    }
    if (utilisateur.verifie) {
      return { success: true, message: 'Email déjà vérifié' };
    }

    await UserOtp.destroy({ where: { utilisateurId: utilisateur.id } });

    const verificationCode = randomInt(100000, 1000000).toString();
    await UserOtp.create({
      utilisateurId: utilisateur.id,
      otpHash: await bcrypt.hash(verificationCode, 10),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    sendVerificationEmail({
      to: emailClean,
      nom: utilisateur.nom,
      code: verificationCode,
    }).catch(echecIgnore('e-mail du code de vérification'));

    return { success: true, message: 'Un nouveau code vient de vous être envoyé.' };
  }

  // ==============================
  // LOGIN
  // ==============================
  static async login({ identifiant, mot_de_passe }, contexte = {}) {
    try {
      const isEmail = /\S+@\S+\.\S+/.test(identifiant);

      // Par téléphone : « 77 123 45 67 » ou « +221771234567 » désignent le même
      // compte, enregistré au format international ou (anciens comptes) local.
      const utilisateur = await Utilisateur.findOne({
        where: isEmail
          ? { email: String(identifiant).trim().toLowerCase() }
          : { telephone: variantesTelephone(identifiant) },
        include: [
          {
            model: Abonnement,
            as: 'abonnements',
            required: false
          },
          // La boutique du vendeur part avec la session. L'application la
          // montre sur son écran de choix de compte : deux vendeurs peuvent
          // porter le même nom, et on ne les distinguait qu'en lisant deux
          // adresses presque identiques. Elle lisait déjà ce champ — il
          // n'était simplement jamais rempli.
          {
            model: Boutique,
            as: 'boutiques',
            attributes: ['id', 'nom', 'slug', 'logo'],
            required: false
          }
        ],
        order: [[{ model: Abonnement, as: 'abonnements' }, 'createdAt', 'DESC']]
      });

      if (!utilisateur) {
        // Comparaison à vide contre un hash factice : sans elle, un compte
        // inexistant répond en ~1 ms là où un compte existant coûte le temps
        // d'un bcrypt à 12 tours (~200 ms). L'écart est mesurable et permet
        // de dresser la liste des adresses inscrites. On paie donc le même
        // prix dans les deux cas.
        await bcrypt.compare(mot_de_passe, HASH_FACTICE);
        // L'IDENTIFIANT TENTÉ EST CONSERVÉ, MASQUÉ. Sans lui, on verrait bien
        // « quatre cents refus depuis cette IP » sans pouvoir dire s'il s'agit
        // d'une personne qui se trompe de mot de passe ou d'un script qui
        // parcourt une liste d'adresses — ce ne sont pas le même incident, et
        // ils n'appellent pas la même réponse.
        tracerAlerte('connexion.echouee', {
          raison: 'identifiant_inconnu',
          identifiant: masquerIdentifiant(identifiant),
          ip: contexte.ip,
          appareil: contexte.userAgent,
        });
        return { success: false, error: 'Identifiant ou mot de passe incorrect' };
      }

      // LE MOT DE PASSE D'ABORD — M-01.
      //
      // L'état du compte (supprimé, suspendu) était examiné AVANT, et il
      // répondait « Ce compte a été supprimé. » ou « Votre compte est
      // inactif » à qui ne connaissait pas le mot de passe. Un script
      // parcourait une liste d'adresses et triait les inscrites des autres en
      // une requête chacune. Pire, le chemin suspendu ne passait même pas par
      // bcrypt : il répondait plus vite, donc l'énumération marchait au
      // message ET au temps — ce qui annulait le hachage factice posé juste
      // au-dessus contre le chronométrage.
      //
      // Désormais tous les chemins coûtent exactement un bcrypt, et seul qui
      // donne le BON mot de passe apprend l'état du compte. C'est nécessaire :
      // un compte suspendu doit savoir pourquoi il n'entre pas.
      //
      // La ligne de partage avec l'inscription est volontaire. L'inscription
      // continue de dire « cette adresse est déjà associée à un compte » —
      // là, la personne agit sur SA propre adresse et doit être renvoyée vers
      // la connexion. La connexion, elle, n'a aucune raison de confirmer
      // l'existence d'un compte à qui n'en connaît pas le mot de passe.
      const valid = await bcrypt.compare(mot_de_passe, utilisateur.mot_de_passe);
      if (!valid) {
        // Le compte existe : on peut nommer sa victime. C'est la ligne qui
        // permet de dire à un vendeur « quelqu'un a essayé douze fois sur
        // votre compte hier soir », et de décider s'il faut le prévenir.
        tracerAlerte('connexion.echouee', {
          raison: 'mot_de_passe_incorrect',
          utilisateurId: utilisateur.id,
          role: utilisateur.role,
          ip: contexte.ip,
          appareil: contexte.userAgent,
        });
        return { success: false, error: 'Identifiant ou mot de passe incorrect' };
      }

      if (utilisateur.compteSupprime) {
        tracerAlerte('connexion.refusee', {
          raison: 'compte_supprime',
          utilisateurId: utilisateur.id,
          ip: contexte.ip,
        });
        return { success: false, error: 'Ce compte a été supprimé.' };
      }

      if (utilisateur.statut !== 'actif') {
        // LE MOT DE PASSE ÉTAIT BON. Un compte suspendu dont quelqu'un connaît
        // encore le mot de passe et continue d'essayer d'entrer n'est pas la
        // même chose qu'un compte suspendu qu'on laisse tranquille.
        tracerAlerte('connexion.refusee', {
          raison: `compte_${utilisateur.statut}`,
          utilisateurId: utilisateur.id,
          role: utilisateur.role,
          ip: contexte.ip,
        });
        return { success: false, error: `Votre compte est ${utilisateur.statut}` };
      }

      // AVANT L'ÉMISSION DES JETONS. L'application mobile n'a d'écran que
      // pour un acheteur ou un vendeur : un compte d'administration qui s'y
      // connectait recevait tout de même une session valide, que l'écran
      // refusait ensuite d'ouvrir — jetons d'administration écrits sur le
      // téléphone, et toujours valables pour qui savait s'en servir. Le
      // serveur tranche maintenant lui-même, et dit pourquoi.
      if (contexte.applicationMobile) {
        const refus = refusDeRoleDansApplication(utilisateur.role);
        if (refus) {
          // Un compte d'administration dont le mot de passe est connu et qu'on
          // tente d'ouvrir DEPUIS L'APPLICATION MOBILE. Légitime (un admin qui
          // s'est trompé d'application) ou pas du tout (un identifiant admin
          // dans la nature, essayé sur la porte la plus accessible) — dans les
          // deux cas ça se regarde.
          tracerAlerte('connexion.refusee', {
            raison: 'role_hors_application',
            utilisateurId: utilisateur.id,
            role: utilisateur.role,
            ip: contexte.ip,
          });
          return { success: false, error: refus, interdit: true };
        }
      }

      return await AuthService.ouvrirSession(utilisateur, contexte);

    } catch (error) {
      // Le message seul : pas de pile d'appels dans les journaux
      logger.error('auth.login', { message: error.message });
      throw error;
    }
  }

  // ==============================
  // CONNEXION GOOGLE / APPLE
  // ==============================
  /**
   * Connexion par un compte Google ou Apple.
   *
   * - L'adresse lue dans le jeton (vérifiée par le fournisseur) correspond à
   *   un compte SaamBiz : on ouvre la session de ce compte, client ou vendeur.
   * - Aucun compte : on crée un compte client, déjà vérifié. Un vendeur passe
   *   par l'inscription habituelle, qui crée aussi sa boutique.
   *
   * Les comptes d'administration restent réservés au mot de passe.
   *
   * @param {{ fournisseur: 'google'|'apple', idToken: string, nonce?: string,
   *           prenom?: string, nom?: string }} donnees  prénom et nom : Apple
   *           ne les transmet qu'à la toute première connexion, et pas dans
   *           le jeton ; l'application les relaie.
   */
  static async connexionSociale({ fournisseur, idToken, nonce, prenom, nom }, contexte = {}) {
    const ConnexionSociale = require('./connexionSociale.service');
    const identite = await ConnexionSociale.verifier(fournisseur, idToken, { nonce });

    const charger = () => Utilisateur.findOne({
      where: { email: identite.email },
      include: [{ model: Abonnement, as: 'abonnements', required: false }],
      order: [[{ model: Abonnement, as: 'abonnements' }, 'createdAt', 'DESC']],
    });

    let utilisateur = await charger();
    let nouveauCompte = false;

    if (utilisateur) {
      // Les trois refus laissent la même trace que leur équivalent par mot de
      // passe : un compte bloqué qu'on tente d'ouvrir par Google doit se voir
      // dans le même `grep` qu'un compte bloqué qu'on tente par mot de passe.
      if (!['Acheteur', 'Vendeur'].includes(utilisateur.role)) {
        tracerAlerte('connexion.refusee', {
          raison: 'role_hors_connexion_sociale',
          utilisateurId: utilisateur.id,
          role: utilisateur.role,
          fournisseur,
          ip: contexte.ip,
        });
        return { success: false, message: 'Ce compte se connecte avec son mot de passe.' };
      }
      if (utilisateur.compteSupprime) {
        tracerAlerte('connexion.refusee', {
          raison: 'compte_supprime',
          utilisateurId: utilisateur.id,
          fournisseur,
          ip: contexte.ip,
        });
        return { success: false, message: 'Ce compte a été supprimé.' };
      }
      if (utilisateur.statut !== 'actif') {
        tracerAlerte('connexion.refusee', {
          raison: `compte_${utilisateur.statut}`,
          utilisateurId: utilisateur.id,
          fournisseur,
          ip: contexte.ip,
        });
        return { success: false, message: `Votre compte est ${utilisateur.statut}` };
      }
      // Le fournisseur vient de confirmer l'adresse.
      if (!utilisateur.verifie) {
        await utilisateur.update({ verifie: true }, { silent: true });
      }
    } else {
      const morceauEmail = identite.email.split('@')[0].replace(/[._-]+/g, ' ').trim();
      const prenomFinal = (prenom || identite.prenom || morceauEmail || 'Client').trim().slice(0, 80);
      const nomFinal = (nom || identite.nom || prenomFinal).trim().slice(0, 80);

      // Mot de passe aléatoire jamais communiqué : le compte se connecte par
      // Google / Apple, ou par « Mot de passe oublié » s'il veut en choisir un.
      const motDePasse = await bcrypt.hash(
        require('crypto').randomBytes(32).toString('hex'),
        bcryptConfig.saltRounds,
      );

      await Utilisateur.create({
        nom: nomFinal,
        prenom: prenomFinal,
        email: identite.email,
        mot_de_passe: motDePasse,
        role: 'Acheteur',
        verifie: true,
        isFirstLogin: false,
      });
      nouveauCompte = true;
      utilisateur = await charger();

      sendWelcomeEmail({
        to: identite.email,
        nom: utilisateur.nom,
        prenom: utilisateur.prenom,
        role: utilisateur.role,
      }).catch(echecIgnore('e-mail de bienvenue'));
    }

    if (nouveauCompte) {
      tracerAction('compte.cree', {
        utilisateurId: utilisateur.id,
        role: utilisateur.role,
        via: `connexion_${fournisseur}`,
        ip: contexte.ip,
      });
    }

    // `fournisseur` descend dans le contexte pour que la ligne
    // `connexion.reussie` écrite par `ouvrirSession` dise par quelle porte on
    // est entré — sinon toutes les connexions se ressemblent.
    const session = await AuthService.ouvrirSession(utilisateur, { ...contexte, fournisseur });
    return { ...session, nouveauCompte };
  }

  // ==============================
  // LOCALISER (Portail Kodafrik)
  // ==============================
  static async localiserAdmin(identifiant) {
    const brut = String(identifiant || '').trim();
    if (!brut) return false;
    const isEmail = /\S+@\S+\.\S+/.test(brut);
    const utilisateur = await Utilisateur.findOne({
      where: {
        ...(isEmail
          ? { email: brut.toLowerCase() }
          : { telephone: variantesTelephone(brut) }),
        role: 'Admin',
        statut: 'actif',
      },
      attributes: ['id'],
    });
    return Boolean(utilisateur);
  }

  // ==============================
  // OUVERTURE DE SESSION
  // ==============================
  /**
   * Émet les jetons d'une personne dont l'identité vient d'être prouvée —
   * par mot de passe (login) ou par Google / Apple (connexionSociale).
   * `utilisateur` doit être chargé avec ses abonnements, du plus récent au
   * plus ancien.
   */
  static async ouvrirSession(utilisateur, contexte = {}) {
    // Le refresh est émis AVANT le jeton d'accès, parce que ce dernier porte
    // l'identifiant de la ligne de session (`sid`). Sans ce lien, une requête
    // authentifiée ne sait pas de quelle session elle vient : impossible de
    // fermer « toutes les autres » quand quelqu'un change son mot de passe.
    //
    // Le refresh est enregistré hashé : il devient révocable, plafonné
    // par compte, et purgeable. Voir RefreshTokenService.
    const RefreshTokenService = require('./refreshToken.service');
    const { token: refreshToken, ligne } = await RefreshTokenService.emettre(
      utilisateur.id,
      { ...contexte, avecLigne: true },
    );

    // Sans code d'accès : un administrateur doit encore le saisir (portail).
    //
    // `sid` désigne la session ouverte ici. Opaque pour l'application mobile,
    // qui ne lit jamais le contenu du jeton — elle le stocke et le renvoie
    // tel quel. Sans lui, « fermer les autres sessions » ne sait pas laquelle
    // épargner.
    const token = jetonAcces(utilisateur, { sid: ligne?.id });

    // LA LIGNE QUI MANQUAIT LE PLUS. Une connexion réussie et une connexion
    // refusée répondent toutes deux 200 : le journal HTTP ne les distinguait
    // pas. Posée ici, elle couvre le mot de passe comme Google et Apple, qui
    // passent tous par cette méthode.
    tracerAction('connexion.reussie', {
      utilisateurId: utilisateur.id,
      role: utilisateur.role,
      fournisseur: contexte.fournisseur || 'mot_de_passe',
      sessionId: ligne?.id,
      ip: contexte.ip,
      appareil: contexte.userAgent,
    });

    // Chaque connexion réussie, une ligne (date, application ou navigateur) :
    // l'activité des vendeurs dans l'administration (page « Site vitrine »).
    // Détachée : son journal ne retarde ni n'empêche la connexion.
    require('./sites/connexions.service')
      .enregistrer({ utilisateurId: utilisateur.id, userAgent: contexte.userAgent, ip: contexte.ip })
      .catch(echecIgnore('journal des connexions (utilisateur)'));

    // Lu AVANT l'écriture ci-dessous, qui remplit `premiereConnexion` : c'est
    // le seul instant où l'on sait encore que personne n'était jamais entré
    // sur ce compte. Le message d'accueil s'en sert.
    const toutePremiereConnexion = !utilisateur.premiereConnexion;

    // Dates de connexion : la première n'est écrite qu'une fois. Une panne
    // ici ne doit pas empêcher de se connecter.
    const maintenant = new Date();
    try {
      await Utilisateur.update(
        {
          derniereConnexion: maintenant,
          ...(utilisateur.premiereConnexion ? {} : { premiereConnexion: maintenant }),
        },
        { where: { id: utilisateur.id }, silent: true, hooks: false },
      );
      if (!utilisateur.premiereConnexion) utilisateur.premiereConnexion = maintenant;
      utilisateur.derniereConnexion = maintenant;
    } catch (err) {
      logger.warn('auth.login:dates-connexion', { message: err.message });
    }

    // Les connexions au dashboard apparaissent dans l'activité des admins.
    if (['Admin', 'SuperAdmin'].includes(utilisateur.role)) {
      require('./audit.service').enregistrer({
        adminId: utilisateur.id,
        action: 'connexion',
        cible: 'session',
        cibleId: utilisateur.id,
        details: { appareil: (contexte.userAgent || '').slice(0, 160) || undefined },
      }).catch(echecIgnore('journal des connexions'));
    }

    // Récupérer les menus accessibles selon les permissions RBAC
    const { Permission, Menu } = require('../models');
    const permissionsData = await Permission.findAll({
      where: { userId: utilisateur.id },
      include: [{ model: Menu, as: 'menu', where: { isActive: true }, required: false }],
    });
    const menus = permissionsData
      .filter((p) => p.canView && p.menu)
      .map((p) => ({
        id:   p.menu.id,
        name: p.menu.name,
        code: p.menu.code,
        path: p.menu.path,
        icon: p.menu.icon,
        permissions: {
          canView:   p.canView,
          canCreate: p.canCreate,
          canUpdate: p.canUpdate,
          canDelete: p.canDelete,
        },
      }));

    // Le nom de la boutique accompagne la session d'un vendeur.
    //
    // L'écran « Se connecter » liste les comptes déjà utilisés sur ce
    // téléphone. Deux vendeurs y portaient parfois le MÊME nom — deux
    // « Alassane GUEYE » l'un sous l'autre, distinguables seulement par leur
    // adresse e-mail. Le nom de la boutique est ce que le vendeur reconnaît
    // en premier ; il voyage donc avec la session, et l'application le garde
    // à côté du compte mémorisé.
    //
    // Une seule requête, pour les vendeurs seulement, au moment de la
    // connexion : rien n'est ajouté au chemin des acheteurs.
    let boutique = null;
    if (utilisateur.role === 'Vendeur') {
      const { Boutique } = require('../models');
      const b = await Boutique.findOne({
        where: { vendeurId: utilisateur.id },
        attributes: ['id', 'nom', 'logo'],
        order: [['createdAt', 'ASC']],
      }).catch(echecIgnore('boutique du vendeur à la connexion', null));
      if (b) boutique = { id: b.id, nom: b.nom, logo: b.logo };
    }

    // Le bandeau que l'application affiche en arrivant. Composé ici parce
    // que le rôle, la boutique et la toute première connexion sont connus
    // ici — et pour qu'une retouche de formulation ne demande pas une
    // nouvelle version de l'application.
    const accueil = messageAccueil({
      prenom: utilisateur.prenom,
      role: utilisateur.role,
      boutique: boutique?.nom,
      premiereConnexion: toutePremiereConnexion,
    });

    return {
      success: true,
      message: accueil.titre,
      accueil,
      token,
      refreshToken,
      utilisateur: { ...utilisateur.toJSON(), isFirstLogin: utilisateur.isFirstLogin, boutique },
      abonnement: utilisateur.abonnements?.[0] || null,
      boutique,
      menus,
    };
  }

  // ==============================
  // LOGOUT
  // ==============================
  /**
   * Déconnexion : le jeton d'accès part en liste noire jusqu'à son expiration
   * naturelle, le refresh est révoqué en base. Sans le second, la session
   * pouvait se reconstituer aussitôt.
   */
  static async logout(token, expiresAt, refreshToken = null, utilisateurId = null, sessionId = null) {
    await TokenBlacklist.create({ token, expiresAt });
    const RefreshTokenService = require('./refreshToken.service');
    if (refreshToken) {
      await RefreshTokenService.revoquer(refreshToken);
    } else if (sessionId) {
      // Un client qui se déconnecte sans envoyer son refresh ne mettait que
      // son jeton d'accès en liste noire : le refresh restait valable et la
      // session se rouvrait aussitôt. Le `sid` du jeton d'accès désigne la
      // ligne à fermer — la protection ne dépend plus de la politesse du
      // client.
      await RefreshTokenService.revoquerParId(utilisateurId, sessionId);
    }
    // La liste noire ferme la porte aux prochaines requêtes, mais un socket
    // déjà ouvert continuerait de recevoir messages et notifications.
    const { couperSocketsUtilisateur } = require('./socket.service');
    couperSocketsUtilisateur(utilisateurId);

    // Sert à borner une session dans le temps : sans la déconnexion, une
    // `connexion.reussie` reste ouverte à l'infini dans le journal, et on ne
    // sait pas si l'appareil tient encore la session ou l'a rendue.
    tracerAction('deconnexion', { utilisateurId, sessionId });

    return { success: true, message: 'Déconnexion réussie' };
  }

  // ==============================
  // CHANGER MOT DE PASSE
  // ==============================
  static async changerMotDePasse(userId, ancienMotDePasse, nouveauMotDePasse, confirmation, contexte = {}) {
    if (nouveauMotDePasse !== confirmation) {
      throw Object.assign(
        new Error('Le nouveau mot de passe et la confirmation ne correspondent pas.'),
        { status: 400 }
      );
    }

    const utilisateur = await Utilisateur.findByPk(userId);
    if (!utilisateur) throw Object.assign(new Error('Utilisateur introuvable.'), { status: 404 });

    const valid = await bcrypt.compare(ancienMotDePasse, utilisateur.mot_de_passe);
    if (!valid) {
      // Un jeton valide ET un ancien mot de passe faux : la session est
      // ouverte mais celui qui la tient ne connaît pas le mot de passe du
      // compte. C'est exactement la signature d'un jeton volé.
      tracerAlerte('mot_de_passe.echec_verification', {
        utilisateurId: userId,
        ip: contexte.ip,
        sessionId: contexte.sessionId,
      });
      throw Object.assign(new Error('Ancien mot de passe incorrect.'), { status: 401 });
    }

    // Validation de la politique de mot de passe
    const { passwordSchema } = require('../validators/auth.validator');
    const { error } = passwordSchema.validate(nouveauMotDePasse);
    if (error) throw Object.assign(new Error(error.message), { status: 400 });

    const hash = await bcrypt.hash(nouveauMotDePasse, bcryptConfig.saltRounds);
    await utilisateur.update({ mot_de_passe: hash, isFirstLogin: false });

    // On change son mot de passe précisément quand on soupçonne une fuite :
    // laisser vivre les sessions ouvertes ailleurs viderait le geste de son sens.
    //
    // Les AUTRES sessions, ce que le message promet déjà. Quand le jeton
    // d'accès porte son `sid`, la session qui appelle reste ouverte : celui
    // qui vient de prouver son ancien mot de passe n'a pas à se reconnecter.
    // Sans `sid` (jeton émis avant la mise en place du claim), on retombe sur
    // l'ancien comportement — tout révoquer — pour ne rien laisser passer.
    const RefreshTokenService = require('./refreshToken.service');
    if (contexte.sessionId) {
      await RefreshTokenService.revoquerAutres(userId, contexte.sessionId);
    } else {
      await RefreshTokenService.revoquerTout(userId);
    }
    const { couperSocketsUtilisateur } = require('./socket.service');
    couperSocketsUtilisateur(userId);

    tracerAction('mot_de_passe.change', {
      utilisateurId: userId,
      role: utilisateur.role,
      // Dit si l'on a fermé les AUTRES sessions ou TOUTES : sans ce détail, un
      // vendeur déconnecté partout après un changement de mot de passe
      // ressemble à un incident alors que c'est le comportement de repli.
      portee: contexte.sessionId ? 'autres_sessions' : 'toutes_les_sessions',
      ip: contexte.ip,
    });

    return { message: 'Mot de passe modifié avec succès. Vos autres sessions ont été fermées.' };
  }

  // ==============================
  // REFRESH TOKEN
  // ==============================
  /**
   * Rafraîchit une session.
   *
   * Le jeton présenté est vérifié contre la base — signature valide ne suffit
   * plus — puis remplacé. Un refresh ne sert donc qu'une fois : présenté deux
   * fois, la seconde tentative échoue, ce qui rend un vol visible.
   */
  static async refreshToken(refreshToken, contexte = {}) {
    const RefreshTokenService = require('./refreshToken.service');

    const rotation = await RefreshTokenService.faireTourner(refreshToken, contexte);
    if (!rotation.valide) {
      return { success: false, message: rotation.motif };
    }

    const utilisateur = await Utilisateur.findByPk(rotation.utilisateurId);
    if (!utilisateur) {
      return { success: false, message: 'Utilisateur introuvable' };
    }
    if (utilisateur.statut !== 'actif') {
      // Compte suspendu (ou supprimé) entre-temps : on coupe toutes ses sessions.
      await RefreshTokenService.revoquerTout(utilisateur.id);
      return {
        success: false,
        message: utilisateur.compteSupprime ? 'Ce compte a été supprimé.' : `Votre compte est ${utilisateur.statut}`,
      };
    }

    // Deux choses suivent la rotation : le code d'accès déjà vérifié, pour que
    // l'administrateur ne le ressaisisse pas à chaque heure, et l'identité de
    // session, qui continue dans la ligne qui vient d'être émise.
    const newToken = jetonAcces(utilisateur, {
      codeAcces: rotation.codeAcces === true,
      sid: rotation.ligne?.id,
    });

    // Revenir sur un compte mémorisé passe par ici : pour la personne, c'est
    // une arrivée, et l'application affiche le même bandeau qu'après une
    // connexion. Elle le demande explicitement (`accueil: true` dans le
    // corps) : les renouvellements silencieux, bien plus nombreux, ne paient
    // pas la requête « boutique » que ce bandeau coûte.
    let accueil;
    if (contexte.avecAccueil) {
      let nomBoutique = null;
      if (utilisateur.role === 'Vendeur') {
        const b = await Boutique.findOne({
          where: { vendeurId: utilisateur.id },
          attributes: ['nom'],
          order: [['createdAt', 'ASC']],
        }).catch(echecIgnore('boutique du vendeur à la reprise de session', null));
        nomBoutique = b?.nom || null;
      }
      accueil = messageAccueil({
        prenom: utilisateur.prenom,
        role: utilisateur.role,
        boutique: nomBoutique,
      });
    }

    return { success: true, token: newToken, refreshToken: rotation.token, accueil };
  }
}

module.exports = AuthService;
