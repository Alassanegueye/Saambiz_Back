// services/commandes/demandeRetour.service.js
// Workflow de retour / remboursement d'une commande livrée
const sequelize = require('../../config/db');
const { DemandeRetour, Commande, Utilisateur, Boutique } = require('../../models');
const NotificationService = require('../notifications/notification.service');
const PortefeuilleService = require('../portefeuille/portefeuille.service');
const { tracerAction } = require('../../utils/journalActions');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../errors/AppError');

// Dix par page, et une borne haute : la copie locale de ce calcul prenait
// le `limit` de la requete tel quel, donc `?limit=100000` chargeait toute la
// table. Le helper partage plafonne a cent.
const { paginate, LIMITE_DEFAUT } = require('../../utils/paginate');
const echecIgnore = require('../../utils/echecIgnore');
const { Op } = require('sequelize');

const DEFAULT_PAGE_SIZE = LIMITE_DEFAUT;

class DemandeRetourService {

  // -------------------- ACHETEUR : créer une demande de retour --------------------
  static async creerDemande(commandeId, acheteurId, raison) {
    if (!raison || !raison.trim()) {
      throw new BadRequestError('La raison du retour est requise');
    }

    const commande = await Commande.findByPk(commandeId);
    if (!commande) throw new NotFoundError('Commande introuvable');
    if (commande.acheteurId !== acheteurId) {
      throw new ForbiddenError('Cette commande ne vous appartient pas');
    }
    if (commande.statut !== 'livree') {
      throw new BadRequestError('Une demande de retour ne peut être faite que sur une commande livrée.');
    }

    const existante = await DemandeRetour.findOne({
      where: { commandeId, statut: 'en_attente' },
    });
    if (existante) {
      throw new BadRequestError('Une demande de retour est déjà en attente pour cette commande.');
    }

    const demande = await DemandeRetour.create({ commandeId, acheteurId, raison });

    // LE VENDEUR EST PRÉVENU. Personne ne l'était : la demande attendait dans
    // l'administration, et le vendeur apprenait le retour de sa marchandise
    // en la voyant revenir. C'est lui qui connaît le produit et le client ;
    // il doit pouvoir répondre avant que l'administration ne tranche.
    DemandeRetourService._prevenirVendeur(commande, acheteurId, raison).catch(echecIgnore('alerte demande de retour au vendeur'));

    return demande;
  }

  /** Notification au vendeur : une demande de retour vient d'arriver. */
  static async _prevenirVendeur(commande, acheteurId, raison) {
    if (!commande.vendeurId) return;
    const acheteur = acheteurId
      ? await Utilisateur.findByPk(acheteurId, { attributes: ['prenom', 'nom'] })
      : null;
    const nom = acheteur
      ? `${acheteur.prenom || ''} ${acheteur.nom || ''}`.trim()
      : 'Un client';
    const motif = String(raison || '').trim();

    await NotificationService.creerNotification({
      utilisateurId: commande.vendeurId,
      titre: 'Demande de retour',
      message: `${nom || 'Un client'} demande le retour de la commande ${commande.referenceCommande}.`
        + `${motif ? ` Motif : ${motif}` : ''}`,
      type: 'commande',
      data: {
        commandeId: commande.id,
        reference: commande.referenceCommande || '',
        pourVendeur: true,
      },
    });
  }

  // -------------------- ADMIN : liste paginée --------------------
  /**
   * @param {Object} filtres
   * @param {string} [filtres.recherche] motif cherché dans la raison du
   *   retour, la référence de la commande ou le nom de l'acheteur. Sans lui,
   *   le back-office ne pouvait chercher que dans la page affichée.
   */
  static async listerDemandes({ statut, recherche, page = 1, limit = DEFAULT_PAGE_SIZE } = {}) {
    const where = {};
    if (statut) where.statut = statut;

    const terme = String(recherche || '').trim();
    if (terme) {
      // `%` et `_` échappés : saisis tels quels, ils ramèneraient tout.
      const motif = `%${terme.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      // `$table.colonne$` cherche dans les modèles joints. Les deux jointures
      // sont des `belongsTo` : Sequelize produit de simples LEFT JOIN, sans
      // sous-requête qui ferait mentir la pagination.
      where[Op.or] = [
        { raison: { [Op.iLike]: motif } },
        { '$commande.reference_commande$': { [Op.iLike]: motif } },
        { '$acheteur.nom$': { [Op.iLike]: motif } },
        { '$acheteur.prenom$': { [Op.iLike]: motif } },
      ];
    }

    const { limit: l, offset } = paginate(page, limit);
    const { rows, count } = await DemandeRetour.findAndCountAll({
      where,
      include: [
        { model: Commande, as: 'commande', attributes: ['id', 'referenceCommande', 'montantTotal', 'statut', 'statutPaiement'] },
        { model: Utilisateur, as: 'acheteur', attributes: ['id', 'nom', 'prenom', 'telephone', 'email'] },
      ],
      order: [['createdAt', 'DESC']],
      limit: l,
      offset,
      // Nécessaire dès qu'une clause porte sur une table jointe : sans cela
      // Sequelize applique la limite dans une sous-requête où la jointure
      // n'existe pas encore.
      subQuery: false,
    });

    return {
      demandes: rows,
      total: count,
      page: parseInt(page),
      pages: Math.ceil(count / l),
    };
  }

  // -------------------- ADMIN : traiter une demande --------------------
  /**
   * L'administration tranche : le retour est accepté ou refusé.
   *
   * ── ACCEPTER UN RETOUR REPREND L'ARGENT AU VENDEUR ──
   *
   * C'est ce qui manquait, et c'était une fuite. Ce chemin écrivait
   * `statutPaiement = 'rembourse'` sur la commande et prévenait l'acheteur —
   * sans jamais toucher au portefeuille du vendeur, déjà crédité à la
   * livraison. On remboursait donc l'acheteur pendant que le vendeur gardait
   * la somme, et la plateforme payait deux fois, sans trace.
   *
   * ── LES TROIS ÉCRITURES NE FONT QU'UNE ──
   *
   * La demande, la commande et le portefeuille changent DANS LA MÊME
   * transaction. Elles étaient enregistrées l'une après l'autre : un échec
   * entre les deux laissait une demande « acceptée » sur une commande non
   * remboursée. Avec un débit d'argent en troisième position, ce découpage
   * devenait intenable — l'état « remboursé mais pas repris » est exactement
   * celui qu'on vient de corriger.
   *
   * La notification, elle, part APRÈS le `commit` : prévenir l'acheteur d'un
   * remboursement que la base vient d'annuler serait pire que de ne rien dire.
   */
  static async traiterDemande(demandeId, { action, reponseAdmin }) {
    if (!['accepter', 'refuser'].includes(action)) {
      throw new BadRequestError("L'action doit être 'accepter' ou 'refuser'");
    }

    const { demande, commande, debit } = await sequelize.transaction(async (t) => {
      // Sous verrou : deux administrateurs qui ouvrent la même demande et
      // cliquent ensemble passeraient sinon tous les deux le contrôle
      // « déjà traitée », et le remboursement serait décidé deux fois.
      const dmd = await DemandeRetour.findByPk(demandeId, {
        transaction: t, lock: t.LOCK.UPDATE,
      });
      if (!dmd) throw new NotFoundError('Demande de retour introuvable');
      if (dmd.statut !== 'en_attente') {
        throw new BadRequestError('Cette demande a déjà été traitée.');
      }

      const cmd = await Commande.findByPk(dmd.commandeId, { transaction: t });
      if (!cmd) throw new NotFoundError('Commande introuvable');

      dmd.statut = action === 'accepter' ? 'acceptee' : 'refusee';
      dmd.reponseAdmin = reponseAdmin || null;
      await dmd.save({ transaction: t });

      let mouvement = null;
      if (action === 'accepter') {
        cmd.statutPaiement = 'rembourse';
        await cmd.save({ transaction: t });

        // Le débit. Idempotent, et sans effet sur une commande payée à la
        // livraison — le vendeur avait alors l'argent en main, la plateforme
        // n'a rien à lui reprendre (voir `debiterRemboursement`).
        mouvement = await PortefeuilleService.debiterRemboursement(cmd, t);
      }

      return { demande: dmd, commande: cmd, debit: mouvement };
    });

    if (demande.statut === 'acceptee') {
      await DemandeRetourService._notifierAcheteur(
        commande.acheteurId,
        'Retour accepté',
        `Votre demande de retour pour la commande ${commande.referenceCommande} a été acceptée. Vous serez remboursé.`,
        commande.vendeurId,
      );
    } else {
      await DemandeRetourService._notifierAcheteur(
        commande.acheteurId,
        'Retour refusé',
        `Votre demande de retour pour la commande ${commande.referenceCommande} a été refusée.${reponseAdmin ? ' Motif : ' + reponseAdmin : ''}`,
        commande.vendeurId,
      );
    }

    tracerAction(
      action === 'accepter' ? 'retour.accepte' : 'retour.refuse',
      {
        demandeId: demande.id,
        commandeId: commande.id,
        reference: commande.referenceCommande,
        vendeurId: commande.vendeurId,
        montant: Number(commande.montantTotal || 0),
        // Ce que le portefeuille a réellement perdu. Différent de `montant` :
        // le vendeur n'avait touché que sa part, commission déduite. À 0 sur
        // une commande payée en main propre, où il n'y avait rien à reprendre.
        montantRepris: debit ? Math.abs(Number(debit.montant)) : 0,
      },
    );

    return demande;
  }

  // -------------------- NOTIFICATION --------------------
  static async _notifierAcheteur(acheteurId, titre, message, vendeurId = null) {
    // Au nom de la boutique : son logo accompagne le push. (Le push part
    // depuis NotificationService : un second envoi ici le doublait.)
    let image;
    if (vendeurId) {
      const b = await Boutique.findOne({ where: { vendeurId }, attributes: ['logo'] });
      image = b?.logo || undefined;
    }
    await NotificationService.creerNotification({
      utilisateurId: acheteurId, titre, message, type: 'commande', image,
    });
  }
}

module.exports = DemandeRetourService;
