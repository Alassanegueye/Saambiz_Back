const { Op } = require('sequelize');
const { Notification, Utilisateur, Favori, Boutique } = require('../../models');
const { getIO } = require('../socket.service');
const { paginate, metaPagination } = require('../../utils/paginate');
const { sendPushToUsers } = require('../push.service');
const echecIgnore = require('../../utils/echecIgnore');

class NotificationService {

  /**
   * @param {object} p
   * @param {string} [p.image] logo de la boutique concernée (push uniquement)
   * @param {object} [p.data]  données jointes au push
   */
  static async creerNotification({ utilisateurId, titre, message, type, image, data = {} }) {
    const notification = await Notification.create({ utilisateurId, titre, message, type, donnees: data });
    try {
      getIO().to('user:' + utilisateurId).emit('notification:new', notification);
    } catch (_) { /* Socket.IO pas encore initialisé — on ignore silencieusement */ }
    // Push FCM best-effort (ne bloque pas si Firebase non configuré)
    sendPushToUsers(utilisateurId, { title: titre, body: message, data: { type, ...data }, image }).catch(echecIgnore('push FCM'));
    return notification;
  }

  /**
   * Notifie une liste d'utilisateurs : persiste en base, émet en temps réel (Socket.IO)
   * et envoie un push FCM. Best-effort sur le temps réel et le push.
   */
  static async notifierUtilisateurs(userIds, titre, message, type, data = {}, { image } = {}) {
    const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
    if (!ids.length) return { destinataires: 0 };

    const notifications = ids.map(id => ({ utilisateurId: id, titre, message, type, donnees: data }));
    const crees = await Notification.bulkCreate(notifications, { returning: true });

    // Temps réel
    try {
      const io = getIO();
      crees.forEach(n => io.to('user:' + n.utilisateurId).emit('notification:new', n));
    } catch (_) { /* Socket.IO indisponible */ }

    // Push FCM groupé
    sendPushToUsers(ids, { title: titre, body: message, data: { type, ...data }, image }).catch(echecIgnore('push FCM groupé'));

    return { destinataires: ids.length };
  }

  /**
   * Notifie les abonnés d'une boutique ayant activé la cloche.
   */
  static async notifierAbonnesBoutique(boutiqueId, titre, message, type, data = {}) {
    const abonnes = await Favori.findAll({
      where: { boutiqueId, clocheActive: true },
      attributes: ['acheteurId'],
    });
    const ids = abonnes.map(a => a.acheteurId);
    const boutique = await Boutique.findByPk(boutiqueId, { attributes: ['logo'] });
    return this.notifierUtilisateurs(ids, titre, message, type, { boutiqueId, ...data }, { image: boutique?.logo });
  }

  /**
   * Notifie les abonnés (cloche active) de toutes les boutiques d'un vendeur.
   * Utilisé lors de la publication d'un nouveau produit ou d'une promotion.
   */
  static async notifierAbonnesDuVendeur(vendeurId, titre, message, type, data = {}, { image } = {}) {
    const boutiques = await Boutique.findAll({
      where: { vendeurId },
      attributes: ['id', 'logo', 'nom'],
    });
    if (!boutiques.length) return { destinataires: 0 };

    const boutiqueIds = boutiques.map(b => b.id);
    const abonnes = await Favori.findAll({
      where: { boutiqueId: boutiqueIds, clocheActive: true },
      attributes: ['acheteurId'],
    });
    const ids = abonnes.map(a => a.acheteurId);
    // Le push porte le logo de la boutique, pas celui de SaamBiz. Toucher la
    // notification ouvre la conversation avec la boutique.
    return this.notifierUtilisateurs(
      ids, titre, message, type,
      { boutiqueId: boutiques[0].id, interlocuteurId: vendeurId, interlocuteurNom: boutiques[0].nom, ...data },
      { image: image || boutiques[0].logo },
    );
  }

  /**
   * Les notifications d'un utilisateur, dix par page.
   *
   * Elle en rendait cinquante d'un bloc, sans moyen de voir les suivantes :
   * au-dela, l'historique etait simplement inaccessible.
   *
   * Les filtres sont rendus ici, et non dans le telephone : avec dix lignes
   * par page, filtrer la page affichee ne filtrerait que ces dix lignes et
   * donnerait un resultat faux des la deuxieme page.
   *
   * @param {object} [f]
   * @param {string} [f.du]       jour de debut inclus, `AAAA-MM-JJ`
   * @param {string} [f.au]       jour de fin inclus, `AAAA-MM-JJ`
   * @param {string} [f.type]     un des types de l'ENUM ; ignore sinon
   * @param {string} [f.nonLues]  `true` pour ne garder que les non lues
   * @param {string} [f.q]        cherche dans le titre et le message
   */
  static async mesNotifications(userId, { page, limit, du, au, type, nonLues, q } = {}) {
    const { page: p, limit: l, offset } = paginate(page, limit);
    const where = { utilisateurId: userId, ...this.filtresNotifications({ du, au, type, nonLues, q }) };
    const { rows, count } = await Notification.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit: l,
      offset,
    });
    return { notifications: rows, ...metaPagination(count, p, l) };
  }

  /**
   * Traduit les parametres d'URL en clauses Sequelize.
   *
   * Un type inconnu est ignore plutot que transmis : la colonne est un ENUM,
   * et PostgreSQL repondrait par une erreur 500 sur `?type=nimporte`.
   */
  static filtresNotifications({ du, au, type, nonLues, q } = {}) {
    const where = {};

    const debut = this.jour(du, 0);
    // La borne haute est inclusive : `au=2026-12-14` doit garder ce qui est
    // arrive a 23h59 ce jour-la, d'ou la fin de journee et non son debut.
    const fin = this.jour(au, 1);
    if (debut && fin) where.createdAt = { [Op.gte]: debut, [Op.lt]: fin };
    else if (debut) where.createdAt = { [Op.gte]: debut };
    else if (fin) where.createdAt = { [Op.lt]: fin };

    const types = Notification.getAttributes().type.values || [];
    if (type && types.includes(type)) where.type = type;

    if (String(nonLues) === 'true') where.lue = false;

    const recherche = String(q || '').trim();
    if (recherche) {
      where[Op.or] = [
        { titre: { [Op.iLike]: `%${recherche}%` } },
        { message: { [Op.iLike]: `%${recherche}%` } },
      ];
    }

    return where;
  }

  /** `AAAA-MM-JJ` en Date, a minuit, decalee de [joursEnPlus]. Null si illisible. */
  static jour(valeur, joursEnPlus = 0) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(valeur || ''))) return null;
    const d = new Date(`${valeur}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + joursEnPlus);
    return d;
  }

  static async marquerLue(notifId, userId) {
    const notif = await Notification.findOne({ where: { id: notifId, utilisateurId: userId } });
    if (!notif) return { success: false, message: 'Notification introuvable' };
    await notif.update({ lue: true });
    return { success: true, message: 'Notification marquée comme lue' };
  }

  static async marquerToutesLues(userId) {
    await Notification.update({ lue: true }, { where: { utilisateurId: userId, lue: false } });
    return { success: true, message: 'Toutes les notifications marquées comme lues' };
  }

  static async getNbNonLues(userId) {
    const count = await Notification.count({ where: { utilisateurId: userId, lue: false } });
    return { nonLues: count };
  }

  static async notifierTousAcheteurs(titre, message, type) {
    const acheteurs = await Utilisateur.findAll({
      where: { role: 'Acheteur', statut: 'actif' },
      attributes: ['id']
    });

    const notifications = acheteurs.map(a => ({
      utilisateurId: a.id,
      titre,
      message,
      type
    }));

    if (notifications.length > 0) {
      await Notification.bulkCreate(notifications);
    }
  }
}

module.exports = NotificationService;
