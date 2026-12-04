const { fn, col, Op } = require('sequelize');
const { Avis, Boutique, Utilisateur, Commande } = require('../../models');
const echecIgnore = require('../../utils/echecIgnore');

class AvisService {
  /**
   * Parmi `acheteurIds`, ceux qui ont RÉELLEMENT acheté chez cette boutique —
   * le socle du badge « achat vérifié ».
   *
   * Un achat, ici, c'est une commande LIVRÉE et non remboursée. Pourquoi ce
   * statut précis parmi les dix : `livree` est le seul état terminal qui ne
   * peut plus repasser à `annulee` (voir la table des transitions) — la
   * marchandise est reçue, la vente est faite. Les états antérieurs
   * (`payee`, `confirmee`, `en_preparation`, `prete`, `en_livraison`) peuvent
   * encore être annulés : la vente n'est pas acquise. Et un paiement
   * `rembourse` défait l'achat, donc il ne compte plus.
   *
   * CALCULÉ À LA LECTURE, jamais figé sur l'avis. Deux raisons :
   *  - l'avis est lié au couple (acheteur, boutique), pas à une commande
   *    précise — il n'y a pas « la » commande dont on figerait la référence ;
   *  - un drapeau figé mentirait si la commande est remboursée APRÈS l'avis.
   * Le coût est maîtrisé : une seule requête groupée par affichage, bornée
   * aux auteurs de la page, et non une jointure par ligne sur la page la plus
   * consultée du site.
   *
   * @returns {Promise<Set<string>>} les identifiants d'acheteurs vérifiés.
   */
  static async acheteursAvecAchat(vendeurId, acheteurIds) {
    const ids = [...new Set((acheteurIds || []).filter(Boolean))];
    if (!vendeurId || ids.length === 0) return new Set();
    const lignes = await Commande.findAll({
      where: {
        vendeurId,
        acheteurId: { [Op.in]: ids },
        statut: 'livree',
        statutPaiement: { [Op.ne]: 'rembourse' },
      },
      attributes: ['acheteurId'],
      group: ['acheteurId'],
      raw: true,
    });
    return new Set(lignes.map((l) => l.acheteurId));
  }

  /**
   * Laisse (ou met à jour) l'avis d'un acheteur sur une boutique.
   * Un acheteur ne peut avoir qu'un seul avis par boutique.
   */
  static async laisserAvis(acheteurId, boutiqueId, note, commentaire) {
    const n = parseInt(note, 10);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return { success: false, message: 'La note doit être un entier entre 1 et 5.' };
    }

    const boutique = await Boutique.findByPk(boutiqueId, {
      attributes: ['id', 'nom', 'vendeurId'],
    });
    if (!boutique) return { success: false, message: 'Boutique introuvable.' };

    const [avis, created] = await Avis.findOrCreate({
      where: { acheteurId, boutiqueId },
      defaults: { acheteurId, boutiqueId, note: n, commentaire: commentaire || null },
    });
    if (!created) {
      await avis.update({ note: n, commentaire: commentaire || null });
    }

    const stats = await this.statsBoutique(boutiqueId);

    // Sans cette alerte, le vendeur ne saurait pas qu'on l'a noté, ni en bien,
    // ni en mal.
    // Un avis est la seule chose que ses clients lui disent publiquement, et
    // une mauvaise note qu'on découvre à temps peut encore se rattraper.
    AvisService._prevenirVendeur(boutique, acheteurId, n, commentaire).catch(echecIgnore('alerte avis au vendeur'));

    return {
      success: true,
      message: created ? 'Avis publié' : 'Avis mis à jour',
      avis,
      ...stats,
    };
  }

  /** « Moussa a noté votre boutique 4/5 » — avec le début du commentaire. */
  static async _prevenirVendeur(boutique, acheteurId, note, commentaire) {
    // Un vendeur qui note sa propre boutique ne se notifie pas lui-même.
    if (!boutique.vendeurId || boutique.vendeurId === acheteurId) return;

    const acheteur = await Utilisateur.findByPk(acheteurId, {
      attributes: ['prenom', 'nom'],
    });
    const nom = acheteur
      ? `${acheteur.prenom || ''} ${acheteur.nom || ''}`.trim()
      : '';
    const texte = String(commentaire || '').trim();
    const extrait = texte.length > 100 ? `${texte.slice(0, 97)}…` : texte;

    const NotificationService = require('../notifications/notification.service');
    await NotificationService.creerNotification({
      utilisateurId: boutique.vendeurId,
      titre: `Nouvel avis : ${note}/5`,
      message: `${nom || 'Un client'} a noté ${boutique.nom} ${note}/5.`
        + `${extrait ? ` « ${extrait} »` : ''}`,
      type: 'systeme',
      data: { ecran: 'ma_boutique', pourVendeur: true },
    });
  }

  /** Note moyenne + nombre d'avis d'une boutique. */
  static async statsBoutique(boutiqueId) {
    const row = await Avis.findOne({
      attributes: [
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      where: { boutiqueId },
      raw: true,
    });
    const total = parseInt(row?.total || 0, 10);
    const moyenne = total > 0 ? Math.round(parseFloat(row.moyenne) * 10) / 10 : 0;
    return { moyenne, total };
  }

  /** Liste des avis d'une boutique + moyenne + total. */
  static async avisBoutique(boutiqueId) {
    const boutique = await Boutique.findByPk(boutiqueId, { attributes: ['vendeurId'] });
    const avis = await Avis.findAll({
      where: { boutiqueId },
      include: [{ model: Utilisateur, as: 'acheteur', attributes: ['id', 'nom', 'prenom', 'photoProfil'] }],
      order: [['createdAt', 'DESC']],
    });
    const stats = await this.statsBoutique(boutiqueId);
    // Badge « achat vérifié » : ajouté à chaque avis, sans qu'aucun avis ne
    // soit retiré. Le parcours ne change pas, on ajoute une information.
    const verifies = await this.acheteursAvecAchat(
      boutique?.vendeurId, avis.map((a) => a.acheteurId),
    );
    return {
      ...stats,
      avis: avis.map((a) => ({ ...a.toJSON(), achatVerifie: verifies.has(a.acheteurId) })),
    };
  }

  /** Avis de l'acheteur connecté pour une boutique (pré-remplir le formulaire). */
  static async monAvis(acheteurId, boutiqueId) {
    return Avis.findOne({ where: { acheteurId, boutiqueId } });
  }

  static async supprimerAvis(acheteurId, boutiqueId) {
    const deleted = await Avis.destroy({ where: { acheteurId, boutiqueId } });
    if (!deleted) return { success: false, message: 'Avis introuvable' };
    return { success: true, message: 'Avis supprimé' };
  }

  /**
   * Moyennes + totaux pour un lot de boutiques (une seule requête).
   * Utilisé pour injecter `note` / `nombreAvis` dans les listings de boutiques.
   * @returns {Object} { [boutiqueId]: { moyenne, total } }
   */
  static async moyennesPourBoutiques(boutiqueIds = []) {
    if (!boutiqueIds.length) return {};
    const rows = await Avis.findAll({
      attributes: [
        'boutiqueId',
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      where: { boutiqueId: boutiqueIds },
      group: ['boutiqueId'],
      raw: true,
    });
    const map = {};
    for (const r of rows) {
      const total = parseInt(r.total, 10);
      map[r.boutiqueId] = {
        moyenne: total > 0 ? Math.round(parseFloat(r.moyenne) * 10) / 10 : 0,
        total,
      };
    }
    return map;
  }
}

module.exports = AvisService;
