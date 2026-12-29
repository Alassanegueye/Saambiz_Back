const { Produit, Categorie, Utilisateur, Boutique, Abonnement, Favori, Promotion, Message, Notification, ProduitImage } = require('../../models');
const logger = require('../../utils/logger');
const { Op, Sequelize, fn, col, literal } = require('sequelize');
const sequelize = require('../../config/db');
const includeVendeurActif = require('../../utils/includeVendeurActif');
const ReputationService = require('../reputation/reputation.service');
const { NotFoundError, BadRequestError } = require('../../errors/AppError');

// ─── POURQUOI LES TRACES DE CE FICHIER SONT EN `debug` ET NON EN `info` ───
//
// « Produits trouvés: 10 », « Boutique ID: … », « Query vide » : seize traces
// de mise au point, écrites au niveau `info`, donc ÉMISES EN PRODUCTION. Elles
// se trouvaient sur les routes les plus fréquentées de toute l'application —
// la liste des produits, la recherche, le détail d'une boutique. Chaque
// affichage d'écran d'accueil en produisait deux ou trois.
//
// Ce n'est pas un problème de performance, c'est un problème de lisibilité :
// elles noyaient le journal, et avec lui les lignes qu'on y cherche vraiment
// (`action_sensible`, `erreur_non_geree`). Un journal qu'on renonce à lire ne
// sert à rien.
//
// En `debug`, elles restent écrites dans le code et disponibles à la demande —
// le niveau par défaut est `info` (voir `utils/logger.js`), il suffit de poser
// `LOG_LEVEL=debug` pour les revoir — mais elles se taisent en production.
//
// Les `logger.error` du même fichier, eux, ne bougent pas : une erreur reste
// une erreur.

// La taille de page vient de l'unique source, `utils/paginate` : dix, comme
// partout ailleurs dans l'application.
const { paginate, LIMITE_DEFAUT } = require('../../utils/paginate');

// Les `pages: Math.ceil(count / LIMIT)` de ce fichier s'appuient dessus.
const LIMIT = LIMITE_DEFAUT;

// ═══════════════════════════════════════════════════════════════════════════
//  VISIBILITÉ D'UN PRODUIT AU CATALOGUE
//
//  `statut` vaut 'approuve' par défaut (produit.model.js) : la modération est
//  RÉACTIVE, et 'rejete' n'a d'autre rôle que de retirer un produit du
//  catalogue. Encore faut-il que quelqu'un le lise.
//
//  Aucune des douze requêtes de ce fichier ne le lisait. Un administrateur
//  retirait un article contrefait, son vendeur recevait « n'est plus proposé
//  aux clients », et l'article restait listé, cherchable et commandable.
//  L'administrateur croyait l'avoir retiré, le vendeur croyait qu'il l'était.
//
//  UNE SEULE CONSTANTE pour les douze, et non douze `statut: 'approuve'`
//  recopiés : c'est l'oubli sur la treizième requête qui rouvrirait le trou,
//  et un oubli ne se voit pas à la lecture. Les surfaces plus récentes
//  (`catalogue.service.js`, `vitrine.service.js`) procèdent déjà ainsi avec
//  leurs propres constantes.
//
//  CE QUE CE FILTRE NE TOUCHE PAS : l'historique des commandes.
//  `LigneCommande` garde le nom, l'image et le prix du produit en propre, et
//  aucune requête de commande ne joint la table `produit`. Un acheteur
//  continue donc de voir une commande passée sur un article depuis retiré —
//  « plus au catalogue » n'est pas « effacé du passé ».
// ═══════════════════════════════════════════════════════════════════════════
const PRODUIT_VISIBLE = Object.freeze({ statut: 'approuve' });

class AcheteurService {

  // ==============================
  // ABONNEMENTS : le client ne voit que les produits des boutiques suivies
  // ==============================
  // Retourne les IDs des vendeurs dont l'acheteur suit la boutique.
  static async _vendeurIdsSuivis(acheteurId) {
    if (!acheteurId) return [];
    const favoris = await Favori.findAll({
      where: { acheteurId },
      include: [{ model: Boutique, as: 'boutique', attributes: ['vendeurId'] }],
    });
    return [...new Set(favoris.map(f => f.boutique?.vendeurId).filter(Boolean))];
  }

  // ==============================
  // 1. PRODUITS (boutiques suivies uniquement)
  // ==============================
  static async listerTousProduits(acheteurId, page = 1) {
    try {
      logger.debug("[listerTousProduits] page:", page);

      const { limit, offset } = paginate(page);
      const vendeurIds = await this._vendeurIdsSuivis(acheteurId);

      const { rows, count } = await Produit.findAndCountAll({
        limit,
        offset,
        distinct: true,
        where: { ...PRODUIT_VISIBLE, quantite: { [Op.gt]: 0 }, vendeurId: { [Op.in]: vendeurIds } },
        include: [
          {
            model: Categorie,
            as: 'categorie',
            attributes: ['id', 'nom']
          },
          includeVendeurActif(),
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        order: [['createdAt', 'DESC']]
      });

      logger.debug("Produits trouvés:", rows.length);

      return {
        produits: rows,
        total: count,
        page,
        pages: Math.ceil(count / LIMIT)
      };

    } catch (error) {
      logger.error("ERREUR listerTousProduits:", error);
      throw error;
    }
  }

  // ==============================
  // 2. RECHERCHE
  // ==============================
  static async rechercherProduits(acheteurId, query, page = 1) {
    try {
      logger.debug("Recherche:", query);

      const { limit, offset } = paginate(page);

      if (!query || !query.trim()) {
        logger.debug("Query vide");
        return { produits: [], total: 0, page, pages: 0 };
      }

      const searchTerm = `%${query.trim()}%`;
      const vendeurIds = await this._vendeurIdsSuivis(acheteurId);

      const { rows, count } = await Produit.findAndCountAll({
        limit,
        offset,
        distinct: true,
        where: {
          ...PRODUIT_VISIBLE,
          quantite: { [Op.gt]: 0 },
          vendeurId: { [Op.in]: vendeurIds },
          [Op.or]: [
            { nom: { [Op.iLike]: searchTerm } },
            { '$categorie.nom$': { [Op.iLike]: searchTerm } }
          ]
        },
        include: [
          {
            model: Categorie,
            as: 'categorie',
            attributes: ['id', 'nom']
          },
          includeVendeurActif(),
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        order: [['nom', 'ASC']]
      });

      logger.debug("Résultats recherche:", rows.length);

      return {
        produits: rows,
        total: count,
        page,
        pages: Math.ceil(count / LIMIT)
      };

    } catch (error) {
      logger.error("ERREUR rechercherProduits:", error);
      throw error;
    }
  }

  // ==============================
  // 3. FILTRE VILLE
  // ==============================
  static async filtrerParVille(acheteurId, ville, page = 1) {
    try {
      logger.debug("Ville filtre:", ville);

      if (!ville || !ville.trim()) {
        logger.debug("Ville vide");
        return { produits: [], total: 0, page, pages: 0 };
      }

      const { limit, offset } = paginate(page);
      const villeSearch = `%${ville.trim()}%`;
      const vendeurIds = await this._vendeurIdsSuivis(acheteurId);

      const { rows, count } = await Produit.findAndCountAll({
        limit,
        offset,
        distinct: true,
        where: { ...PRODUIT_VISIBLE, quantite: { [Op.gt]: 0 }, vendeurId: { [Op.in]: vendeurIds } },
        include: [
          {
            model: Categorie,
            as: 'categorie',
            attributes: ['id', 'nom']
          },
          {
            ...includeVendeurActif(),
            include: [
              {
                model: Boutique,
                as: 'boutiques',
                required: true,
                where: { localisation: { [Op.iLike]: villeSearch } }
              }
            ]
          },
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        order: [['createdAt', 'DESC']]
      });

      logger.debug("Produits ville:", rows.length);

      return {
        produits: rows,
        total: count,
        page,
        ville: ville.trim(),
        pages: Math.ceil(count / LIMIT)
      };

    } catch (error) {
      logger.error("ERREUR filtrerParVille:", error);
      throw error;
    }
  }

  // ==============================
  // 4. WHATSAPP
  // ==============================
  static async contacterVendeurWhatsapp(produitId) {
    try {
      const now = new Date();

      // `findOne` avec le filtre de visibilité, et non `findByPk` : on ne met
      // pas un client en relation avec un vendeur au sujet d'un article que la
      // modération a retiré. La route répondait déjà 404 quand le vendeur n'a
      // pas d'abonnement actif, donc l'application sait traiter ce cas — elle
      // affiche un message et n'ouvre pas WhatsApp.
      const produit = await Produit.findOne({
        where: { id: produitId, ...PRODUIT_VISIBLE },
        include: [
          {
            model: Categorie,
            as: 'categorie',
            attributes: ['nom']
          },
          {
            model: Utilisateur,
            as: 'vendeur',
            attributes: ['telephone', 'nom', 'prenom'],
            include: [
              {
                model: Boutique,
                as: 'boutiques',
                attributes: ['telephone', 'localisation']
              },
              {
                model: Abonnement,
                as: 'abonnements',
                required: true,
                where: {
                  statut: 'actif',
                  dateFin: { [Op.gte]: now }
                }
              }
            ]
          }
        ]
      });

      if (!produit) {
        logger.debug("Produit introuvable");
        throw new NotFoundError('Produit non trouvé ou vendeur inactif');
      }

      logger.debug("Produit trouvé");

      let tel =
        produit.vendeur.boutiques?.[0]?.telephone ||
        produit.vendeur.telephone;

      // Le numéro lui-même ne va pas dans les journaux : c'est une donnée
      // personnelle du vendeur, et les journaux sont lus par plus de monde.
      logger.debug("contacterVendeurWhatsapp : téléphone présent", { present: Boolean(tel) });

      if (!tel) throw new NotFoundError('Téléphone vendeur non disponible');

      tel = tel.replace(/[^0-9+]/g, '');

      if (!tel.startsWith('221')) {
        tel = '221' + tel;
      }

      const message = `
Bonjour ${produit.vendeur.nom || ''} ${produit.vendeur.prenom || ''},

Je suis intéressé par :

🛍️ ${produit.nom}
💰 ${produit.prix} FCFA
📦 ${produit.quantite}
🏷️ ${produit.categorie?.nom || ''}

Merci.
      `.trim();

      const url = `https://wa.me/${tel}?text=${encodeURIComponent(message)}`;

      logger.debug("WhatsApp URL généré");

      return url;

    } catch (error) {
      logger.error("ERREUR WhatsApp:", error);
      throw error;
    }
  }

  // ==============================
  // 5. BOUTIQUES
  // ==============================
  static async listerBoutiques(page = 1) {
    try {
      logger.debug("Liste boutiques page:", page);

      const { limit, offset } = paginate(page);

      const { rows, count } = await Boutique.findAndCountAll({
        limit,
        offset,
        attributes: [
          'id', 'nom', 'slug', 'description', 'slogan', 'localisation',
          'telephone', 'logo', 'banniere', 'couleur_theme', 'categorie'
        ],
        include: [includeVendeurActif()],
        order: [['createdAt', 'DESC']]
      });

      logger.debug("Boutiques trouvées:", rows.length);

      // Injecter la note moyenne + le nombre d'avis de chaque boutique
      const AvisService = require('../avis/avis.service');
      const moyennes = await AvisService.moyennesPourBoutiques(rows.map(b => b.id));
      rows.forEach(b => {
        const m = moyennes[b.id] || { moyenne: 0, total: 0 };
        b.dataValues.note = m.moyenne;
        b.dataValues.nombreAvis = m.total;
      });

      return {
        boutiques: rows,
        total: count,
        page,
        pages: Math.ceil(count / LIMIT)
      };

    } catch (error) {
      logger.error("ERREUR boutiques:", error);
      throw error;
    }
  }

  // ==============================
  // 6. PRODUITS BOUTIQUE
  // ==============================
  static async getProduitsByBoutique(boutiqueId, page = 1) {
    try {
      logger.debug("Boutique ID:", boutiqueId);

      const boutique = await Boutique.findByPk(boutiqueId);

      if (!boutique) {
        logger.debug("Boutique introuvable");
        throw new NotFoundError('Boutique introuvable');
      }

      const { limit, offset } = paginate(page);

      const { rows, count } = await Produit.findAndCountAll({
        limit,
        offset,
        where: { ...PRODUIT_VISIBLE, quantite: { [Op.gt]: 0 } },
        include: [
          {
            model: Categorie,
            as: 'categorie',
            attributes: ['id', 'nom']
          },
          {
            ...includeVendeurActif(),
            include: [
              {
                model: Boutique,
                as: 'boutiques',
                required: true,
                where: { id: boutiqueId }
              }
            ]
          },
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        order: [['createdAt', 'DESC']]
      });

      logger.debug("Produits boutique:", rows.length);

      return {
        boutique,
        produits: rows,
        total: count,
        page,
        pages: Math.ceil(count / LIMIT)
      };

    } catch (error) {
      logger.error("ERREUR getProduitsByBoutique:", error);
      throw error;
    }
  }
  // ==============================
  // 7. INCRÉMENTER VUES
  // ==============================
  // Conservé pour les versions de l'application qui l'appellent encore. La
  // vue est comptée à l'ouverture de la fiche (GET /catalogue/produits/:id) :
  // l'application appelait les deux, et chaque ouverture comptait double.
  static async incrementerVues() {
    return { message: 'Vue enregistrée' };
  }

  // ==============================
  // 8. DÉTAIL PRODUIT
  // ==============================
  static async getDetailProduit(produitId) {
    const now = new Date();
    // `findOne` avec le filtre, et non `findByPk` : c'est la route par laquelle
    // un produit retiré restait consultable par son identifiant, alors même
    // qu'il avait disparu de toutes les listes.
    const produit = await Produit.findOne({
      where: { id: produitId, ...PRODUIT_VISIBLE },
      include: [
        { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
        {
          model: Boutique,
          as: 'boutiques',
          attributes: ['id', 'nom', 'logo', 'localisation'],
        },
        {
          model: Promotion,
          as: 'promotions',
          required: false,
          where: { dateFin: { [Op.gte]: now } },
        },
        { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
      ]
    });
    if (!produit) throw new NotFoundError('Produit introuvable');
    return { produit };
  }

  // ==============================
  // 9. DÉTAIL BOUTIQUE
  // ==============================
  static async getDetailBoutique(boutiqueId) {
    const boutique = await Boutique.findByPk(boutiqueId, {
      include: [
        { model: Utilisateur, as: 'vendeur', attributes: ['id', 'nom', 'prenom', 'photoProfil', 'telephone', 'verifie'] },
        {
          model: Produit,
          as: 'produits',
          where: { ...PRODUIT_VISIBLE, disponible: true },
          required: false,
          attributes: ['id', 'nom', 'prix', 'prix_promo', 'image', 'vues', 'marque', 'statut'],
          include: [{ model: Categorie, as: 'categorie', attributes: ['id', 'nom'] }]
        },
        { model: Favori, as: 'favoris', attributes: ['id'] }
      ]
    });
    if (!boutique) throw new NotFoundError('Boutique introuvable');

    // La réputation s'AJOUTE à la réponse : aucun champ existant ne change de
    // sens ni ne disparaît. `null` quand la boutique n'a pas encore été
    // évaluée — l'application n'affiche alors rien, plutôt que des zéros.
    //
    // Lue dans la table de réputation, donc une requête sur un index unique,
    // et non les quatre agrégations du calcul : celui-ci tourne la nuit.
    const reputation = await ReputationService.pourBoutique(boutique.id);

    return {
      boutique,
      reputation,
      nombreFavoris: boutique.favoris.length,
      nombreAbonnes: boutique.favoris.length,
    };
  }

  // ==============================
  // LISTE PRODUITS AVEC FILTRES AVANCÉS
  // ==============================
  static async listerProduitsAvecFiltres({ categorieId, prixMin, prixMax, tri, disponible, q, marque, enPromo, acheteurId, page = 1 }) {
    const { limit, offset } = paginate(page);
    const where = { ...PRODUIT_VISIBLE };

    // Ne montre que les produits des boutiques suivies
    const vendeurIds = await this._vendeurIdsSuivis(acheteurId);
    where.vendeurId = { [Op.in]: vendeurIds };

    if (disponible !== undefined) where.disponible = disponible === 'true' || disponible === true;
    else where.quantite = { [Op.gt]: 0 };

    if (categorieId) where.categorieId = categorieId;
    if (q) where.nom = { [Op.iLike]: `%${q}%` };
    if (marque) where.marque = { [Op.iLike]: `%${marque}%` };
    if (enPromo === 'true' || enPromo === true) where.prix_promo = { [Op.ne]: null };
    if (prixMin || prixMax) {
      where.prix = {};
      if (prixMin) where.prix[Op.gte] = parseFloat(prixMin);
      if (prixMax) where.prix[Op.lte] = parseFloat(prixMax);
    }

    const order =
      tri === 'prix_asc'   ? [['prix', 'ASC']] :
      tri === 'prix_desc'  ? [['prix', 'DESC']] :
      tri === 'populaire'  ? [['vues', 'DESC']] :
      tri === 'ventes'     ? [['nombre_ventes', 'DESC']] :
                             [['createdAt', 'DESC']];

    const { rows, count } = await Produit.findAndCountAll({
      where,
      limit,
      offset,
      distinct: true,
      include: [
        { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
        includeVendeurActif(),
        { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
      ],
      order
    });

    return { produits: rows, total: count, page: parseInt(page), pages: Math.ceil(count / LIMIT) };
  }

  // ==============================
  // PRODUITS TENDANCE
  // ==============================
  static async produitsTendance(acheteurId, limite = 10) {
    const dateDebut = new Date();
    dateDebut.setDate(dateDebut.getDate() - 7);

    const vendeurIds = await this._vendeurIdsSuivis(acheteurId);

    const produits = await Produit.findAll({
      where: { ...PRODUIT_VISIBLE, disponible: true, vues: { [Op.gt]: 0 }, vendeurId: { [Op.in]: vendeurIds } },
      include: [
        { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
        includeVendeurActif(),
        { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
      ],
      order: [['vues', 'DESC']],
      limit: parseInt(limite)
    });
    return { produits };
  }

  // ==============================
  // DÉCOUVERTE (NON scopé aux abonnements)
  // Amorce un nouvel utilisateur : produits populaires + nouvelles boutiques,
  // toutes boutiques confondues, afin de trouver qui suivre.
  // ==============================
  static async decouverte({ page = 1 } = {}) {
    const { limit, offset } = paginate(page);

    const [produits, nouvellesBoutiques] = await Promise.all([
      Produit.findAndCountAll({
        where: { ...PRODUIT_VISIBLE, disponible: true, quantite: { [Op.gt]: 0 } },
        include: [
          { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
          includeVendeurActif(),
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        order: [['nombre_ventes', 'DESC'], ['vues', 'DESC']],
        distinct: true,
        limit,
        offset,
      }),
      Boutique.findAll({
        where: { statut: 'actif' },
        include: [includeVendeurActif()],
        order: [['createdAt', 'DESC']],
        limit: 10,
      }),
    ]);

    return {
      produitsPopulaires: produits.rows,
      total: produits.count,
      page: parseInt(page),
      pages: Math.ceil(produits.count / LIMIT),
      nouvellesBoutiques,
    };
  }

  // ==============================
  // NOUVELLES BOUTIQUES
  // ==============================
  static async nouvellesBoutiques(limite = 10) {
    const il_y_a_30_jours = new Date();
    il_y_a_30_jours.setDate(il_y_a_30_jours.getDate() - 30);

    const boutiques = await Boutique.findAll({
      where: { createdAt: { [Op.gte]: il_y_a_30_jours } },
      include: [includeVendeurActif()],
      order: [['createdAt', 'DESC']],
      limit: parseInt(limite)
    });
    return { boutiques };
  }

  // ==============================
  // BOUTIQUES VÉRIFIÉES
  // ==============================
  static async boutiquesVerifiees(page = 1) {
    const { limit, offset } = paginate(page);
    const { rows, count } = await Boutique.findAndCountAll({
      include: [{
        model: Utilisateur, as: 'vendeur',
        where: { verifie: true, statut: 'actif' },
        attributes: { exclude: ['mot_de_passe'] }
      }],
      order: [['createdAt', 'DESC']],
      limit,
      offset
    });
    return { boutiques: rows, total: count, page: parseInt(page), pages: Math.ceil(count / LIMIT) };
  }

  // ==============================
  // PROMOTIONS ACTIVES (VUE ACHETEUR)
  // ==============================
  static async promotionsActives(acheteurId, page = 1) {
    const { limit, offset } = paginate(page);
    const now = new Date();
    const vendeurIds = await this._vendeurIdsSuivis(acheteurId);
    const { rows, count } = await Promotion.findAndCountAll({
      where: { active: true, dateFin: { [Op.gte]: now }, vendeurId: { [Op.in]: vendeurIds } },
      include: [
        {
          model: Produit,
          // `required: true` avec le filtre : une promotion dont le produit a
          // été retiré par la modération ne s'affiche plus, au lieu de
          // s'afficher avec un produit vide.
          required: true,
          where: PRODUIT_VISIBLE,
          attributes: ['id', 'nom', 'prix', 'image'],
          include: [
            { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
            includeVendeurActif()
          ]
        },
        { model: Utilisateur, as: 'vendeur', attributes: ['id', 'nom', 'prenom'],
          include: [{ model: Boutique, as: 'boutiques', attributes: ['id', 'nom', 'logo', 'localisation'] }]
        }
      ],
      order: [['dateFin', 'ASC']],
      limit,
      offset
    });
    return { promotions: rows, total: count, page: parseInt(page), pages: Math.ceil(count / LIMIT) };
  }

  // ==============================
  // RECHERCHE GLOBALE (produits + boutiques)
  // ==============================
  // Les produits sont limités aux boutiques suivies ; la recherche de boutiques
  // reste globale pour permettre la découverte et l'abonnement.
  static async rechercheGlobale(acheteurId, q, page = 1) {
    if (!q || !q.trim()) return { produits: [], boutiques: [], total: 0 };
    const term = `%${q.trim()}%`;
    const { limit, offset } = paginate(page);
    const vendeurIds = await this._vendeurIdsSuivis(acheteurId);

    const [produits, boutiques] = await Promise.all([
      Produit.findAll({
        where: {
          ...PRODUIT_VISIBLE,
          disponible: true,
          vendeurId: { [Op.in]: vendeurIds },
          [Op.or]: [
            { nom: { [Op.iLike]: term } },
            { description: { [Op.iLike]: term } },
            { '$categorie.nom$': { [Op.iLike]: term } }
          ]
        },
        include: [
          { model: Categorie, as: 'categorie', attributes: ['id', 'nom'] },
          includeVendeurActif(),
          { model: ProduitImage, as: 'images', attributes: ['id', 'url', 'ordre'] }
        ],
        limit,
        offset,
        order: [['vues', 'DESC']]
      }),
      Boutique.findAll({
        where: {
          [Op.or]: [
            { nom: { [Op.iLike]: term } },
            { description: { [Op.iLike]: term } },
            { localisation: { [Op.iLike]: term } }
          ]
        },
        include: [includeVendeurActif()],
        limit: 5,
        order: [['createdAt', 'DESC']]
      })
    ]);

    return { produits, boutiques, total: produits.length + boutiques.length };
  }

  // ==============================
  // PAGE ACCUEIL (feed en 1 appel)
  // ==============================
  static async accueil(acheteurId) {
    const [tendance, nouvellesBoutiques, promotions, favoris, notifsNonLues, messagesNonLus] = await Promise.all([
      AcheteurService.produitsTendance(acheteurId, 6),
      AcheteurService.nouvellesBoutiques(4),
      AcheteurService.promotionsActives(acheteurId, 1),
      Favori.findAll({
        where: { acheteurId },
        include: [{ model: Boutique, as: 'boutique', attributes: ['id', 'nom', 'logo', 'localisation'] }],
        limit: 5,
        order: [['createdAt', 'DESC']]
      }),
      Notification.count({ where: { utilisateurId: acheteurId, lue: false } }),
      Message.count({ where: { destinataireId: acheteurId, lu: false } })
    ]);

    return {
      produitsTendance: tendance.produits,
      nouvellesBoutiques: nouvellesBoutiques.boutiques,
      promotionsActives: promotions.promotions.slice(0, 4),
      mesFavorisRecents: favoris,
      alertes: {
        notificationsNonLues: notifsNonLues,
        messagesNonLus
      }
    };
  }

  // ==============================
  // MES CONVERSATIONS (vue acheteur)
  // ==============================
  static async mesConversations(acheteurId) {
    const messages = await Message.findAll({
      where: {
        [Op.or]: [
          { expediteurId: acheteurId },
          { destinataireId: acheteurId }
        ]
      },
      include: [
        { model: Utilisateur, as: 'expediteur', attributes: ['id', 'prenom', 'nom', 'photoProfil', 'role'] },
        { model: Utilisateur, as: 'destinataire', attributes: ['id', 'prenom', 'nom', 'photoProfil', 'role'] }
      ],
      order: [['createdAt', 'DESC']]
    });

    const conversationsMap = new Map();
    for (const msg of messages) {
      const interlocuteurId = msg.expediteurId === acheteurId ? msg.destinataireId : msg.expediteurId;
      if (!conversationsMap.has(interlocuteurId)) {
        const interlocuteur = msg.expediteurId === acheteurId ? msg.destinataire : msg.expediteur;
        conversationsMap.set(interlocuteurId, {
          interlocuteur,
          dernierMessage: { contenu: msg.contenu, date: msg.createdAt, lu: msg.lu },
          nonLus: 0
        });
      }
    }

    const nonLusParConv = await Message.findAll({
      where: { destinataireId: acheteurId, lu: false },
      attributes: ['expediteurId', [fn('COUNT', col('id')), 'nonLus']],
      group: ['expediteurId'],
      raw: true
    });

    for (const r of nonLusParConv) {
      if (conversationsMap.has(r.expediteurId)) {
        conversationsMap.get(r.expediteurId).nonLus = parseInt(r.nonLus);
      }
    }

    const conversations = Array.from(conversationsMap.values());
    return { total: conversations.length, conversations };
  }

  // ==============================
  // TABLEAU DE BORD ACHETEUR
  // ==============================
  static async monTableauDeBord(acheteurId) {
    const [nombreFavoris, messagesNonLus, notifsNonLues, favorisRecents] = await Promise.all([
      Favori.count({ where: { acheteurId } }),
      Message.count({ where: { destinataireId: acheteurId, lu: false } }),
      Notification.count({ where: { utilisateurId: acheteurId, lue: false } }),
      Favori.findAll({
        where: { acheteurId },
        include: [{ model: Boutique, as: 'boutique', attributes: ['id', 'nom', 'logo', 'localisation'] }],
        order: [['createdAt', 'DESC']],
        limit: 5
      })
    ]);

    return {
      stats: { nombreFavoris, messagesNonLus, notificationsNonLues: notifsNonLues },
      boutiquesRecentes: favorisRecents.map(f => f.boutique)
    };
  }

  // ==============================
  // 10. BOUTIQUES PROCHES
  // ==============================
  static async boutiquesProches(lat, lng, rayon = 5) {
    // Validation stricte pour éviter l'injection SQL via Sequelize.literal()
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    const rayonKm = parseFloat(rayon);

    if (
      isNaN(latitude) || isNaN(longitude) || isNaN(rayonKm) ||
      latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180 ||
      rayonKm <= 0 || rayonKm > 500
    ) {
      throw new BadRequestError('Coordonnées GPS ou rayon invalides');
    }

    const distance = Sequelize.literal(`
      6371 * acos(
        cos(radians(${latitude})) * cos(radians(CAST(latitude AS float))) *
        cos(radians(CAST(longitude AS float)) - radians(${longitude})) +
        sin(radians(${latitude})) * sin(radians(CAST(latitude AS float)))
      )
    `);

    const boutiques = await Boutique.findAll({
      attributes: { include: [[distance, 'distance']] },
      where: {
        latitude: { [Op.ne]: null },
        longitude: { [Op.ne]: null },
      },
      having: Sequelize.literal(`6371 * acos(
        cos(radians(${latitude})) * cos(radians(CAST(latitude AS float))) *
        cos(radians(CAST(longitude AS float)) - radians(${longitude})) +
        sin(radians(${latitude})) * sin(radians(CAST(latitude AS float)))
      ) <= ${rayonKm}`),
      order: [[Sequelize.literal('distance'), 'ASC']],
      include: [{ model: Utilisateur, as: 'vendeur', attributes: ['nom', 'prenom'] }]
    });

    return { boutiques };
  }
}

module.exports = AcheteurService;