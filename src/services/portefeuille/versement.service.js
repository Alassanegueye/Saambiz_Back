const sequelize = require('../../config/db');
const { Versement, Utilisateur } = require('../../models');
const PortefeuilleService = require('./portefeuille.service');
const NotificationService = require('../notifications/notification.service');
const { normaliserTelephone, erreurTelephone } = require('../../utils/telephone');
const {
  BadRequestError, NotFoundError, ForbiddenError, ConflictError,
} = require('../../errors/AppError');
const echecIgnore = require('../../utils/echecIgnore');
const { tracerAction } = require('../../utils/journalActions');

/**
 * Les demandes de versement : du bouton du vendeur au virement de la
 * plateforme.
 *
 * Rien ici n'envoie d'argent — voir l'en-tête de `versement.model.js`. Ce
 * service tient la file d'attente et, surtout, garantit qu'on ne verse jamais
 * deux fois la même somme.
 */

const METHODES = ['wave', 'orange_money'];
const argent = (v) => Math.round(Number(v || 0) * 100) / 100;

class VersementService {
  /**
   * Le vendeur réclame son argent.
   *
   * ── CE QUI EST VÉRIFIÉ SOUS VERROU, ET POURQUOI ──
   *
   * Le solde et l'absence de demande en cours sont relus DANS la transaction
   * qui écrit le débit. Vérifiés avant, deux appuis sur « Demander » à une
   * seconde d'intervalle passeraient tous les deux le contrôle, et la
   * plateforme devrait deux fois la même somme. C'est le défaut typique de ce
   * genre d'écran, et il se paie en argent réel.
   *
   * Une seule demande à la fois, aussi : la file du back-office reste
   * lisible, et le vendeur n'a jamais à se demander laquelle de ses trois
   * demandes a été payée.
   */
  static async demander(vendeurId, { montant, methode, numero }) {
    const somme = argent(montant);
    if (!Number.isFinite(somme) || somme <= 0) {
      throw new BadRequestError('Indiquez le montant à verser.');
    }
    if (somme < PortefeuilleService.MONTANT_MINIMUM) {
      throw new BadRequestError(
        `Le montant minimum est de ${PortefeuilleService.MONTANT_MINIMUM} FCFA.`,
      );
    }
    if (!METHODES.includes(methode)) {
      throw new BadRequestError('Choisissez Wave ou Orange Money.');
    }
    const erreur = erreurTelephone(numero);
    if (erreur) throw new BadRequestError(erreur);
    const numeroPropre = normaliserTelephone(numero);

    // Avant tout : créditer ce qui aurait été oublié. Un vendeur ne doit pas
    // se voir refuser SON argent parce qu'une écriture a manqué.
    await PortefeuilleService.rattraper(vendeurId);

    const versement = await sequelize.transaction(async (t) => {
      const compte = await Utilisateur.findByPk(vendeurId, {
        transaction: t, lock: t.LOCK.UPDATE,
      });
      if (!compte) throw new NotFoundError('Compte introuvable');

      const enCours = await Versement.findOne({
        where: { vendeurId, statut: 'demande' },
        transaction: t,
      });
      if (enCours) {
        throw new ConflictError(
          'Une demande de versement est déjà en cours. Attendez son traitement.',
        );
      }

      // Ce qui est en arbitrage ne se retire pas.
      //
      // Relu ICI, dans la transaction qui écrit le débit, et pas seulement
      // dans `resume()` : l'écran peut avoir été chargé avant l'ouverture du
      // litige, et c'est ce contrôle-ci — le dernier avant l'argent — qui doit
      // trancher. Le gel ne porte que sur les commandes contestées, jamais sur
      // le solde entier (voir `portefeuille.service.js`, `montantGele`).
      const gele = await PortefeuilleService.montantGele(vendeurId, t);
      const disponible = argent(Math.max(0, argent(compte.soldeDisponible) - gele));
      if (somme > disponible) {
        throw new BadRequestError(
          gele > 0
            ? `Votre solde disponible est de ${disponible} FCFA : ${gele} FCFA `
              + 'sont bloqués le temps qu’une demande de retour soit tranchée.'
            : `Votre solde disponible est de ${disponible} FCFA.`,
        );
      }

      const cree = await Versement.create({
        vendeurId, montant: somme, methode, numero: numeroPropre, statut: 'demande',
      }, { transaction: t });

      // Le débit part AVEC la demande : l'argent est réservé, pas encore
      // parti. Sans cela, trois demandes successives videraient trois fois le
      // même solde.
      await PortefeuilleService._ecrire({
        vendeurId,
        type: 'versement',
        montant: -somme,
        versementId: cree.id,
        libelle: `Virement ${methode === 'wave' ? 'Wave' : 'Orange Money'} ${numeroPropre}`,
      }, t);

      return cree;
    });

    // Elle était déjà journalisée, mais sous un message à elle — donc
    // invisible à qui cherche « toutes les actions sensibles ». Elle rejoint
    // le marqueur commun, et gagne au passage le vendeur et la méthode, sans
    // lesquels la ligne ne servait qu'à compter.
    tracerAction('versement.demande', {
      versementId: versement.id,
      vendeurId,
      montant: somme,
      methode,
    });
    return VersementService._presenter(versement);
  }

  /** Les demandes du vendeur, la plus récente d'abord. */
  static async lister(vendeurId, { page = 1, limite = 20 } = {}) {
    const taille = Math.min(50, Math.max(1, Number(limite) || 20));
    const numero = Math.max(1, Number(page) || 1);
    const { rows, count } = await Versement.findAndCountAll({
      where: { vendeurId },
      order: [['created_at', 'DESC']],
      limit: taille,
      offset: (numero - 1) * taille,
    });
    return {
      versements: rows.map(VersementService._presenter),
      total: count,
      page: numero,
      pages: Math.ceil(count / taille) || 1,
    };
  }

  /** La file du back-office. Les demandes en attente d'abord, par défaut. */
  static async listerAdmin({ statut, page = 1, limite = 20 } = {}) {
    const taille = Math.min(100, Math.max(1, Number(limite) || 20));
    const numero = Math.max(1, Number(page) || 1);
    const where = {};
    if (statut && ['demande', 'payee', 'rejetee'].includes(statut)) where.statut = statut;

    const { rows, count } = await Versement.findAndCountAll({
      where,
      include: [{
        model: Utilisateur,
        as: 'vendeur',
        attributes: ['id', 'nom', 'prenom', 'email', 'telephone'],
      }],
      // Les demandes non traitées remontent, quelle que soit leur date.
      order: [
        [sequelize.literal("CASE WHEN \"Versement\".\"statut\" = 'demande' THEN 0 ELSE 1 END"), 'ASC'],
        ['created_at', 'DESC'],
      ],
      limit: taille,
      offset: (numero - 1) * taille,
    });

    return {
      versements: rows.map((v) => ({
        ...VersementService._presenter(v),
        vendeur: v.vendeur
          ? {
            id: v.vendeur.id,
            nom: `${v.vendeur.prenom} ${v.vendeur.nom}`.trim(),
            email: v.vendeur.email,
            telephone: v.vendeur.telephone,
          }
          : null,
      })),
      total: count,
      page: numero,
      pages: Math.ceil(count / taille) || 1,
      enAttente: await Versement.count({ where: { statut: 'demande' } }),
    };
  }

  /**
   * L'administrateur marque le virement fait, ou le refuse.
   *
   * ── UN REFUS REND L'ARGENT ──
   *
   * Le débit a été écrit à la demande. Refuser sans recréditer laisserait le
   * vendeur amputé d'une somme qu'il n'a jamais reçue — la pire erreur
   * possible sur cet écran, et la plus difficile à repérer ensuite, puisque le
   * solde a l'air cohérent avec lui-même.
   *
   * Le mouvement de retour porte son propre type (`annulation_versement`) :
   * l'index unique du grand livre l'empêche d'être écrit deux fois, donc un
   * double clic sur « Refuser » ne rend pas l'argent deux fois.
   */
  static async traiter(versementId, adminId, { statut, reference, motifRejet } = {}) {
    if (!['payee', 'rejetee'].includes(statut)) {
      throw new BadRequestError('Statut attendu : « payee » ou « rejetee ».');
    }
    if (statut === 'rejetee' && !String(motifRejet || '').trim()) {
      // Le vendeur doit savoir pourquoi. « Refusé », sans raison, lui laisse
      // écrire au support pour l'apprendre.
      throw new BadRequestError('Indiquez le motif du refus.');
    }

    const versement = await sequelize.transaction(async (t) => {
      const ligne = await Versement.findByPk(versementId, {
        transaction: t, lock: t.LOCK.UPDATE,
      });
      if (!ligne) throw new NotFoundError('Demande de versement introuvable');
      if (ligne.statut !== 'demande') {
        throw new ConflictError(
          `Cette demande a déjà été traitée (${ligne.statut === 'payee' ? 'payée' : 'refusée'}).`,
        );
      }

      ligne.statut = statut;
      ligne.reference = statut === 'payee' ? (String(reference || '').trim() || null) : null;
      ligne.motifRejet = statut === 'rejetee' ? String(motifRejet).trim() : null;
      ligne.traiteeLe = new Date();
      ligne.traiteeParId = adminId || null;
      await ligne.save({ transaction: t });

      if (statut === 'rejetee') {
        await PortefeuilleService._ecrire({
          vendeurId: ligne.vendeurId,
          type: 'annulation_versement',
          montant: argent(ligne.montant),
          versementId: ligne.id,
          libelle: 'Virement refusé — montant restitué',
        }, t);
      }

      return ligne;
    });

    // LA LIGNE LA PLUS IMPORTANTE DE TOUT LE SERVEUR.
    //
    // C'est ici que la plateforme décide d'envoyer de l'argent réel à un
    // vendeur, ou de le lui refuser. Jusqu'ici l'opération ne laissait AUCUNE
    // trace dans les journaux : seule la ligne HTTP « PATCH /versements/… →
    // 200 » existait, sans le montant, sans le vendeur, sans l'administrateur
    // et sans dire si c'était un paiement ou un refus. En cas de litige —
    // « ce virement, qui l'a validé ? », « pourquoi ma demande a-t-elle été
    // refusée ? » — il n'y avait rien à relire.
    //
    // `reference` est le numéro du virement chez l'opérateur : c'est la seule
    // valeur qui relie cette décision à un mouvement d'argent constatable
    // ailleurs que dans notre base.
    tracerAction(versement.statut === 'payee' ? 'versement.paye' : 'versement.rejete', {
      versementId: versement.id,
      vendeurId: versement.vendeurId,
      adminId,
      montant: argent(versement.montant),
      methode: versement.methode,
      reference: versement.reference,
      motifRejet: versement.motifRejet,
    });

    VersementService._prevenir(versement).catch(echecIgnore('notification de versement'));
    return VersementService._presenter(versement);
  }

  /** Le vendeur apprend la décision sans avoir à rouvrir l'écran. */
  static async _prevenir(versement) {
    const paye = versement.statut === 'payee';
    return NotificationService.creerNotification({
      utilisateurId: versement.vendeurId,
      titre: paye ? 'Virement effectué' : 'Demande de versement refusée',
      message: paye
        ? `${argent(versement.montant)} FCFA ont été envoyés sur votre ${versement.methode === 'wave' ? 'Wave' : 'Orange Money'}.`
        : `${versement.motifRejet} Le montant a été remis sur votre solde.`,
      type: 'systeme',
      data: { versementId: versement.id, ecran: 'portefeuille' },
    });
  }

  static _presenter(v) {
    return {
      id: v.id,
      montant: argent(v.montant),
      methode: v.methode,
      numero: v.numero,
      statut: v.statut,
      reference: v.reference,
      motifRejet: v.motifRejet,
      demandeeLe: v.createdAt,
      traiteeLe: v.traiteeLe,
    };
  }

  /** Le vendeur ne voit que ses demandes. */
  static async verifierProprietaire(versementId, vendeurId) {
    const ligne = await Versement.findByPk(versementId);
    if (!ligne) throw new NotFoundError('Demande de versement introuvable');
    if (ligne.vendeurId !== vendeurId) {
      throw new ForbiddenError('Cette demande ne vous appartient pas');
    }
    return ligne;
  }

  static get METHODES() { return [...METHODES]; }
}

module.exports = VersementService;
