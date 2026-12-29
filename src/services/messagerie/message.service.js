const { Message, MessageSite, Utilisateur, Boutique } = require('../../models');
const { paginate, metaPagination } = require('../../utils/paginate');
const { bornesJour } = require('../../utils/bornesJour');
const { Op, fn, col, literal } = require('sequelize');
const sequelize = require('../../config/db');
const { getIO } = require('../socket.service');
const echecIgnore = require('../../utils/echecIgnore');

const FORMAT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class MessageService {

  static async envoyerMessage(expediteurId, { destinataireId, contenu }) {
    const destinataire = await Utilisateur.findByPk(destinataireId);
    if (!destinataire) return { success: false, message: 'Destinataire introuvable' };

    const message = await Message.create({ expediteurId, destinataireId, contenu });
    try {
      getIO().to('user:' + destinataireId).emit('message:new', message);
    } catch (_) { /* Socket.IO pas encore initialisé — on ignore silencieusement */ }

    // Le temps réel ci-dessus n'atteint que les applications OUVERTES. Un
    // vendeur dont le téléphone est dans la poche n'apprenait donc jamais
    // qu'on lui écrivait : il le découvrait en rouvrant l'application, des
    // heures plus tard. Pour une marketplace, c'est une vente perdue à
    // chaque message.
    MessageService._prevenirDestinataire(message, expediteurId, destinataireId).catch(echecIgnore('alerte nouveau message au destinataire'));

    return { success: true, message: 'Message envoyé', data: message };
  }

  /**
   * Prévient le destinataire sur son téléphone.
   *
   * PAS DE LIGNE DANS LE CENTRE DE NOTIFICATIONS, et c'est délibéré. Une
   * conversation, c'est dix messages en deux minutes : dix lignes y
   * noieraient tout le reste. Surtout, l'application a déjà sa liste de
   * conversations avec sa pastille de non-lus — poser une seconde liste à
   * côté donnerait deux états « lu » à tenir d'accord, et marquer la
   * notification comme lue ne marquerait pas le message comme lu.
   *
   * C'est le seul endroit de l'application qui appelle `sendPushToUsers`
   * sans passer par `creerNotification`, et c'est pour cette raison-là.
   */
  static async _prevenirDestinataire(message, expediteurId, destinataireId) {
    if (!expediteurId || expediteurId === destinataireId) return;

    const expediteur = await Utilisateur.findByPk(expediteurId, {
      attributes: ['id', 'nom', 'prenom', 'photoProfil'],
      include: [{ model: Boutique, as: 'boutiques', attributes: ['nom', 'logo'], required: false }],
    });
    if (!expediteur) return;

    // Au nom de sa boutique quand il en a une : le client reconnaît
    // « Chez Awa », pas le nom personnel du vendeur.
    const boutique = expediteur.boutiques?.[0];
    const nom = boutique?.nom
      || `${expediteur.prenom || ''} ${expediteur.nom || ''}`.trim()
      || 'Un client';

    const contenu = String(message.contenu || '');
    const extrait = contenu.length > 120 ? `${contenu.slice(0, 117)}…` : contenu;

    const { sendPushToUsers } = require('../push.service');
    await sendPushToUsers(destinataireId, {
      title: nom,
      body: extrait,
      image: boutique?.logo || expediteur.photoProfil || undefined,
      // `interlocuteurId` est ce que le téléphone lit pour ouvrir LA bonne
      // conversation — pas la liste. `interlocuteurNom` lui évite d'afficher
      // un en-tête vide le temps de charger.
      data: {
        type: 'message',
        interlocuteurId: expediteurId,
        interlocuteurNom: nom,
        messageId: message.id,
      },
    });
  }

  static async getConversation(userId1, userId2) {
    const messages = await Message.findAll({
      where: {
        [Op.or]: [
          { expediteurId: userId1, destinataireId: userId2 },
          { expediteurId: userId2, destinataireId: userId1 }
        ]
      },
      include: [
        { model: Utilisateur, as: 'expediteur', attributes: ['id', 'nom', 'prenom', 'photoProfil'] },
        { model: Utilisateur, as: 'destinataire', attributes: ['id', 'nom', 'prenom', 'photoProfil'] }
      ],
      order: [['createdAt', 'ASC']]
    });
    return messages;
  }

  /**
   * @param {object} [f] filtres, tous facultatifs
   * @param {string} [f.du]      jour de debut inclus, `AAAA-MM-JJ`
   * @param {string} [f.au]      jour de fin inclus, `AAAA-MM-JJ`
   * @param {string} [f.nonLues] `true` : seulement celles qui attendent une lecture
   * @param {string} [f.avec]    `boutique` ou `personne`
   * @param {string} [f.q]       cherche dans le nom et dans le dernier message
   */
  static async getConversations(userId, { page, limit, du, au, nonLues, avec, q } = {}) {
    // Récupère les derniers messages par interlocuteur. La boutique de chaque
    // participant vient avec : quand l'interlocuteur est un vendeur, l'écran
    // affiche le nom et le logo de sa boutique plutôt que son nom personnel.
    const participant = (as) => ({
      model: Utilisateur,
      as,
      attributes: ['id', 'nom', 'prenom', 'photoProfil'],
      include: [{ model: Boutique, as: 'boutiques', attributes: ['id', 'nom', 'logo'], required: false }]
    });
    const messages = await Message.findAll({
      where: {
        [Op.or]: [{ expediteurId: userId }, { destinataireId: userId }]
      },
      include: [participant('expediteur'), participant('destinataire')],
      order: [['createdAt', 'DESC']]
    });
    const toutes = MessageService.filtrerConversations(
      MessageService.regrouperConversations(messages, userId),
      { du, au, nonLues, avec, q },
    );

    // PAGINATION EN MÉMOIRE, et c'est assumé : le regroupement se fait après
    // la lecture — une conversation est le DERNIER message echange avec
    // quelqu'un —, donc limiter les messages tronquerait les conversations
    // au lieu de les compter. On lit, on regroupe, puis on decoupe.
    //
    // La lecture, elle, reste entiere : cette methode charge tout
    // l'historique de messages de l'utilisateur pour en extraire une liste
    // d'interlocuteurs. La borner demande une autre requete (un DISTINCT ON
    // par interlocuteur) et un travail a part — signale dans le rapport
    // d'audit, pas improvise ici.
    const { page: p, limit: l, offset } = paginate(page, limit);
    return {
      conversations: toutes.slice(offset, offset + l),
      ...metaPagination(toutes.length, p, l),
    };
  }

  /**
   * Un élément par interlocuteur, à partir des messages triés du plus récent
   * au plus ancien : le dernier message (champs bruts, conservés pour les
   * clients existants), `interlocuteur` (l'autre participant, avec sa
   * boutique s'il en a une) et `nombreNonLus` (ses messages non lus).
   */
  static regrouperConversations(messages, userId) {
    const conversations = new Map();
    for (const msg of messages) {
      const m = typeof msg.toJSON === 'function' ? msg.toJSON() : msg;
      const moiExpediteur = String(m.expediteurId) === String(userId);
      const interlocuteurId = moiExpediteur ? m.destinataireId : m.expediteurId;
      const cle = String(interlocuteurId);
      const nonLu = !moiExpediteur && !m.lu ? 1 : 0;

      const existante = conversations.get(cle);
      if (existante) {
        existante.nombreNonLus += nonLu;
        continue;
      }

      const autre = (moiExpediteur ? m.destinataire : m.expediteur) || {};
      const { boutiques, ...personne } = autre;
      const boutique = Array.isArray(boutiques) && boutiques.length ? boutiques[0] : null;
      conversations.set(cle, {
        ...m,
        interlocuteurId,
        interlocuteur: { ...personne, id: interlocuteurId, boutique },
        // Qui a ecrit en dernier. L'ecran prefixe l'extrait par « Vous : »
        // quand c'est l'appelant : sans cela, une liste de conversations ou
        // l'on a repondu en dernier se lit comme si l'autre venait d'ecrire.
        // Decide ici parce que le telephone, lui, ne connait pas toujours
        // son propre identifiant au moment de dessiner la liste.
        envoyeParMoi: moiExpediteur,
        nombreNonLus: nonLu
      });
    }
    return Array.from(conversations.values());
  }

  /**
   * Les conversations retenues par les filtres de l'ecran.
   *
   * APRES le regroupement, et c'est le point important : une conversation
   * est le DERNIER message echange avec quelqu'un. Filtrer les messages
   * avant de regrouper changerait lequel est le dernier — une conversation
   * d'hier afficherait un extrait d'il y a trois semaines, et « hier » ne
   * voudrait plus rien dire. On regroupe, puis on filtre, puis on pagine :
   * le total annonce correspond ainsi a ce qui est montre.
   */
  static filtrerConversations(conversations, { du, au, nonLues, avec, q } = {}) {
    const { debut, fin } = bornesJour(du, au);
    const seulementNonLues = String(nonLues) === 'true';
    const cible = ['boutique', 'personne'].includes(String(avec)) ? String(avec) : null;
    const recherche = MessageService.normaliser(q);

    return conversations.filter((c) => {
      if (debut || fin) {
        const date = c.createdAt ? new Date(c.createdAt) : null;
        if (!date || Number.isNaN(date.getTime())) return false;
        if (debut && date < debut) return false;
        if (fin && date >= fin) return false;
      }

      if (seulementNonLues && !(c.nombreNonLus > 0)) return false;

      if (cible) {
        const estBoutique = Boolean(c.interlocuteur?.boutique);
        if (cible === 'boutique' && !estBoutique) return false;
        if (cible === 'personne' && estBoutique) return false;
      }

      if (recherche) {
        const i = c.interlocuteur || {};
        const champs = [i.boutique?.nom, i.prenom, i.nom, c.contenu];
        if (!champs.some((v) => MessageService.normaliser(v).includes(recherche))) {
          return false;
        }
      }

      return true;
    });
  }

  /**
   * Minuscules, sans accents : « Ndèye » doit se trouver en tapant « ndeye ».
   * Les claviers d'ici n'ont pas toujours les accents sous la main.
   */
  static normaliser(valeur) {
    return String(valeur || '')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .trim();
  }

  static async marquerLu(messageId, destinataireId) {
    const message = await Message.findOne({ where: { id: messageId, destinataireId } });
    if (!message) return { success: false, message: 'Message introuvable' };
    await message.update({ lu: true });
    return { success: true, message: 'Message marqué comme lu' };
  }

  /**
   * Marque lus tous les messages reçus de cet interlocuteur.
   *
   * `marquerLu` ne sait traiter qu'un message à la fois, et personne ne
   * pouvait raisonnablement l'appeler une fois par message affiché : ouvrir
   * une conversation ne vidait donc jamais sa pastille, ni le total de la
   * boîte. Ce qu'un écran de conversation a besoin de dire, c'est « j'ai lu
   * ce fil » — un seul UPDATE, et le compte redevient juste.
   */
  static async marquerConversationLue(userId, interlocuteurId) {
    // Un identifiant qui n'est pas un UUID ferait échouer la requête côté
    // PostgreSQL : on répond « introuvable » plutôt qu'une erreur 500.
    if (!FORMAT_UUID.test(String(interlocuteurId))) {
      return { success: false, message: 'Conversation introuvable' };
    }
    const [nombre] = await Message.update(
      { lu: true },
      { where: { expediteurId: interlocuteurId, destinataireId: userId, lu: false } },
    );
    // Zéro message touché n'est pas un échec : rouvrir un fil déjà lu est le
    // cas courant, et l'écran ne doit pas y voir une erreur.
    return { success: true, message: 'Conversation marquée comme lue', nombre };
  }

  static async getNbNonLus(userId) {
    const [messages, site] = await Promise.all([
      Message.count({ where: { destinataireId: userId, lu: false } }),
      MessageSite.count({ where: { vendeurId: userId, lu: false } }),
    ]);
    // `nonLus` reste le total : c'est lui qu'affiche la pastille.
    return { nonLus: messages + site, messages, site };
  }

  // ── Messages laissés sur le site de la boutique ─────────────────────

  /** Les messages reçus via la page Contact du site, du plus récent au plus ancien. */
  static async listerMessagesSite(vendeurId, { page = 1, limit = 50 } = {}) {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const p = Math.max(Number(page) || 1, 1);
    const { rows, count } = await MessageSite.findAndCountAll({
      where: { vendeurId },
      attributes: ['id', 'nom', 'telephone', 'contenu', 'lu', 'createdAt'],
      order: [['createdAt', 'DESC']],
      limit: lim,
      offset: (p - 1) * lim,
    });
    const nonLus = await MessageSite.count({ where: { vendeurId, lu: false } });
    return { messages: rows, total: count, nonLus, page: p };
  }

  static async marquerMessageSiteLu(id, vendeurId) {
    if (!FORMAT_UUID.test(String(id))) return { success: false, message: 'Message introuvable' };
    const [nb] = await MessageSite.update({ lu: true }, { where: { id, vendeurId } });
    if (!nb) return { success: false, message: 'Message introuvable' };
    return { success: true, message: 'Message marqué comme lu' };
  }

  static async supprimerMessageSite(id, vendeurId) {
    if (!FORMAT_UUID.test(String(id))) return { success: false, message: 'Message introuvable' };
    const nb = await MessageSite.destroy({ where: { id, vendeurId } });
    if (!nb) return { success: false, message: 'Message introuvable' };
    return { success: true, message: 'Message supprimé' };
  }
}

module.exports = MessageService;
