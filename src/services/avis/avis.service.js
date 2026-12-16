const { fn, col, Op } = require('sequelize');
const { Avis, Boutique, Utilisateur, Commande, LigneCommande, Produit } = require('../../models');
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
   * Parmi `acheteurIds`, ceux qui ont réellement acheté CE PRODUIT — le même
   * badge « achat vérifié », mais à l'article près.
   *
   * Avoir commandé chez le vendeur ne dit pas qu'on a eu cet article-là, et
   * c'est bien ce que le lecteur veut savoir en lisant un avis produit : « la
   * personne qui dit que ça taille petit l'a-t-elle porté ? ». On passe donc
   * par les lignes de commande, avec les mêmes règles que pour la boutique —
   * commande livrée, paiement non remboursé — pour les mêmes raisons (voir
   * `acheteursAvecAchat`).
   */
  static async acheteursAvecAchatProduit(produitId, acheteurIds) {
    const ids = [...new Set((acheteurIds || []).filter(Boolean))];
    if (!produitId || ids.length === 0) return new Set();
    const lignes = await LigneCommande.findAll({
      where: { produitId },
      attributes: [],
      include: [{
        model: Commande,
        as: 'commande',
        attributes: ['acheteurId'],
        required: true,
        where: {
          acheteurId: { [Op.in]: ids },
          statut: 'livree',
          statutPaiement: { [Op.ne]: 'rembourse' },
        },
      }],
    });
    return new Set(lignes.map((l) => l.commande?.acheteurId).filter(Boolean));
  }

  /**
   * Laisse (ou met à jour) l'avis d'un acheteur sur une boutique, ou sur un
   * produit précis de cette boutique quand `produitId` est fourni.
   *
   * Un acheteur a droit à un avis par boutique ET à un avis par produit ; un
   * nouvel envoi corrige celui qui existe (voir les deux index partiels de
   * `avis.model.js`).
   *
   * ── POURQUOI ON N'EXIGE PAS D'AVOIR ACHETÉ ──
   *
   * Le badge « achat vérifié » informe le lecteur sans faire taire personne :
   * un client peut avoir reçu l'article en cadeau, ou avoir commandé par
   * WhatsApp avant que la commande n'existe dans l'application. Interdire
   * l'avis à qui n'a pas de commande livrée ferait disparaître ces
   * voix-là, et c'est le badge, pas le silence, qui répond au faux avis.
   */
  static async laisserAvis(acheteurId, boutiqueId, note, commentaire, produitId = null) {
    const n = parseInt(note, 10);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return { success: false, message: 'La note doit être un entier entre 1 et 5.' };
    }

    // Noter un produit sans dire de quelle boutique il vient : on la retrouve
    // par son vendeur. L'application la connaît presque toujours, mais une
    // fiche dont la boutique n'a pas encore été créée n'en porte pas, et ce
    // n'est pas une raison pour refuser l'avis.
    let boutique = boutiqueId
      ? await Boutique.findByPk(boutiqueId, { attributes: ['id', 'nom', 'vendeurId'] })
      : null;
    if (!boutique && produitId) {
      const porteur = await Produit.findByPk(produitId, { attributes: ['vendeurId'] });
      if (porteur) {
        boutique = await Boutique.findOne({
          where: { vendeurId: porteur.vendeurId },
          attributes: ['id', 'nom', 'vendeurId'],
          order: [['createdAt', 'ASC']],
        });
      }
    }
    if (!boutique) return { success: false, message: 'Boutique introuvable.' };
    boutiqueId = boutique.id;

    // Un avis produit doit porter sur un article DE cette boutique. Sans ce
    // contrôle, on pourrait noter la robe d'un vendeur au crédit d'un autre,
    // et la fiche afficherait des avis qui ne la concernent pas.
    let produit = null;
    if (produitId) {
      produit = await Produit.findByPk(produitId, {
        attributes: ['id', 'nom', 'vendeurId'],
      });
      if (!produit) return { success: false, message: 'Produit introuvable.' };
      if (produit.vendeurId !== boutique.vendeurId) {
        return { success: false, message: 'Ce produit n\'appartient pas à cette boutique.' };
      }
    }

    const cle = produitId
      ? { acheteurId, produitId }
      : { acheteurId, boutiqueId, produitId: null };

    const [avis, created] = await Avis.findOrCreate({
      where: cle,
      defaults: {
        acheteurId, boutiqueId, produitId: produitId || null,
        note: n, commentaire: commentaire || null,
      },
    });
    if (!created) {
      await avis.update({ note: n, commentaire: commentaire || null });
    }

    const stats = produitId
      ? await this.statsProduit(produitId)
      : await this.statsBoutique(boutiqueId);

    // Sans cette alerte, le vendeur ne saurait pas qu'on l'a noté, ni en bien,
    // ni en mal.
    // Un avis est la seule chose que ses clients lui disent publiquement, et
    // une mauvaise note qu'on découvre à temps peut encore se rattraper.
    AvisService._prevenirVendeur(boutique, acheteurId, n, commentaire, produit)
      .catch(echecIgnore('alerte avis au vendeur'));

    return {
      success: true,
      message: created ? 'Avis publié' : 'Avis mis à jour',
      avis,
      ...stats,
    };
  }

  /** « Moussa a noté votre boutique 4/5 » — avec le début du commentaire. */
  static async _prevenirVendeur(boutique, acheteurId, note, commentaire, produit = null) {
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
    // Un avis sur un article précis renvoie le vendeur vers ses produits, et
    // pas vers sa boutique : « ça taille petit » se corrige sur la fiche.
    await NotificationService.creerNotification({
      utilisateurId: boutique.vendeurId,
      titre: `Nouvel avis : ${note}/5`,
      message: produit
        ? `${nom || 'Un client'} a noté « ${produit.nom} » ${note}/5.`
          + `${extrait ? ` « ${extrait} »` : ''}`
        : `${nom || 'Un client'} a noté ${boutique.nom} ${note}/5.`
          + `${extrait ? ` « ${extrait} »` : ''}`,
      type: 'systeme',
      data: produit
        ? { ecran: 'mes_produits', produitId: produit.id, pourVendeur: true }
        : { ecran: 'ma_boutique', pourVendeur: true },
    });
  }

  /**
   * Note moyenne + nombre d'avis d'une boutique.
   *
   * ── LES AVIS PRODUIT N'Y SONT PAS, ET C'EST VOULU ──
   *
   * Un avis produit porte aussi `boutiqueId` (c'est ce qui permet au vendeur
   * de tout relire au même endroit), donc sans le filtre `produitId: null` il
   * entrerait dans cette moyenne. Deux raisons de ne pas le vouloir : le
   * nombre affiché depuis toujours sur la fiche boutique changerait de sens
   * du jour au lendemain, et un article raté ferait baisser la note d'un
   * commerçant qui livre bien. « Noter le vendeur » et « noter l'article »
   * sont deux jugements différents ; ils restent comptés à part, comme sur
   * toutes les places de marché.
   */
  static async statsBoutique(boutiqueId) {
    const row = await Avis.findOne({
      attributes: [
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      where: { boutiqueId, produitId: null },
      raw: true,
    });
    const total = parseInt(row?.total || 0, 10);
    const moyenne = total > 0 ? Math.round(parseFloat(row.moyenne) * 10) / 10 : 0;
    return { moyenne, total };
  }

  /** Note moyenne + nombre d'avis d'un produit. */
  static async statsProduit(produitId) {
    const row = await Avis.findOne({
      attributes: [
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      where: { produitId },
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
      where: { boutiqueId, produitId: null },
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

  /**
   * Liste des avis d'un produit + moyenne + total.
   *
   * La répartition par note (`repartition`) vient avec : c'est elle qui dit
   * si un 4,2 est fait de quatre-vingts « 4 » ou de la moitié de « 5 » et de
   * la moitié de « 3 », et ce n'est pas la même chose à lire avant d'acheter.
   */
  static async avisProduit(produitId) {
    const avis = await Avis.findAll({
      where: { produitId },
      include: [{ model: Utilisateur, as: 'acheteur', attributes: ['id', 'nom', 'prenom', 'photoProfil'] }],
      order: [['createdAt', 'DESC']],
    });
    const stats = await this.statsProduit(produitId);
    const verifies = await this.acheteursAvecAchatProduit(
      produitId, avis.map((a) => a.acheteurId),
    );

    const repartition = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const a of avis) {
      if (repartition[a.note] !== undefined) repartition[a.note] += 1;
    }

    return {
      ...stats,
      repartition,
      avis: avis.map((a) => ({ ...a.toJSON(), achatVerifie: verifies.has(a.acheteurId) })),
    };
  }

  /** Avis de l'acheteur connecté pour une boutique (pré-remplir le formulaire). */
  static async monAvis(acheteurId, boutiqueId) {
    return Avis.findOne({ where: { acheteurId, boutiqueId, produitId: null } });
  }

  /** Avis de l'acheteur connecté sur un produit. */
  static async monAvisProduit(acheteurId, produitId) {
    return Avis.findOne({ where: { acheteurId, produitId } });
  }

  static async supprimerAvis(acheteurId, boutiqueId) {
    const deleted = await Avis.destroy({
      where: { acheteurId, boutiqueId, produitId: null },
    });
    if (!deleted) return { success: false, message: 'Avis introuvable' };
    return { success: true, message: 'Avis supprimé' };
  }

  static async supprimerAvisProduit(acheteurId, produitId) {
    const deleted = await Avis.destroy({ where: { acheteurId, produitId } });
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
      where: { boutiqueId: boutiqueIds, produitId: null },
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

  /**
   * Moyennes + totaux pour un lot de produits (une seule requête).
   *
   * C'est ce qui met les étoiles sur les cartes du catalogue. Une requête par
   * page, pas une par carte : c'est la page la plus consultée de
   * l'application.
   *
   * @returns {Map<string, { moyenne: number, total: number }>}
   */
  static async moyennesPourProduits(produitIds = []) {
    const ids = [...new Set((produitIds || []).filter(Boolean))];
    if (!ids.length) return new Map();
    const rows = await Avis.findAll({
      attributes: [
        'produitId',
        [fn('AVG', col('note')), 'moyenne'],
        [fn('COUNT', col('id')), 'total'],
      ],
      where: { produitId: ids },
      group: ['produitId'],
      raw: true,
    });
    const map = new Map();
    for (const r of rows) {
      const total = parseInt(r.total, 10);
      map.set(r.produitId, {
        moyenne: total > 0 ? Math.round(parseFloat(r.moyenne) * 10) / 10 : 0,
        total,
      });
    }
    return map;
  }
}

module.exports = AvisService;
