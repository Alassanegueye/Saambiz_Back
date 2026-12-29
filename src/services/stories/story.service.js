// services/stories/story.service.js
const { Op } = require('sequelize');
const { Story, StoryVue, Boutique, Produit } = require('../../models');
const { uploadImage, uploadVideo, deleteImage } = require('../stockage/upload.service');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../errors/AppError');
const { tracerAction } = require('../../utils/journalActions');
const echecIgnore = require('../../utils/echecIgnore');

/**
 * Les stories de boutique : une image ou une vidéo, visible 24 heures.
 *
 * ── LA RÈGLE QUI GOUVERNE TOUT CE FICHIER ──
 *
 * Une story est vivante tant que `expireLe > maintenant`. Cette comparaison
 * est faite À CHAQUE LECTURE, jamais déléguée au travail de ménage. Voir
 * l'en-tête de `story.model.js` : c'est ce qui garantit que « ça disparaît au
 * bout de 24 heures » reste vrai même si plus aucun cron ne tourne.
 *
 * Toute nouvelle lecture ajoutée ici DOIT passer par `vivantes()`.
 */

/** 24 heures, la durée de vie d'une story. Une seule définition. */
const DUREE_HEURES = Number(process.env.STORY_DUREE_HEURES) || 24;

/**
 * Combien de stories vivantes une boutique peut tenir en même temps.
 *
 * Sans plafond, un vendeur peut publier cent stories et occuper le lecteur
 * de l'acheteur pendant huit minutes — après quoi l'acheteur n'ouvrira plus
 * jamais une story, de personne. Le plafond protège le bandeau tout entier,
 * pas le serveur.
 */
const PLAFOND_PAR_BOUTIQUE = Number(process.env.STORY_PLAFOND) || 10;

/** Combien de boutiques le bandeau rend au plus. */
const PLAFOND_BANDEAU = 30;

/**
 * La clause « encore vivante ». Le seul endroit où cette comparaison est
 * écrite : elle est fausse partout ailleurs.
 */
function vivantes(extra = {}) {
  return { ...extra, expireLe: { [Op.gt]: new Date() } };
}

/** Ce que l'application reçoit. Jamais l'instance Sequelize brute. */
function presenter(story, { vue = false } = {}) {
  return {
    id: story.id,
    boutiqueId: story.boutiqueId,
    type: story.type,
    mediaUrl: story.mediaUrl,
    texte: story.texte || null,
    textePosition: story.textePosition,
    produitId: story.produitId || null,
    vues: story.vues,
    expireLe: story.expireLe,
    creeeLe: story.createdAt,
    vue,
  };
}

class StoryService {
  // ════════════════════════════════════════════════════════════════════
  //  CÔTÉ VENDEUR
  // ════════════════════════════════════════════════════════════════════

  /**
   * La boutique du vendeur, si elle a le droit de publier.
   *
   * Les mêmes conditions que le rappel de fin de promotion : une boutique
   * suspendue ou en pause ne doit pas apparaître dans le bandeau des
   * acheteurs. Le contrôle est fait à la PUBLICATION et refait à la LECTURE
   * (voir `bandeau`) : une boutique mise en pause après coup doit disparaître
   * du bandeau sans qu'on ait à supprimer ses stories, qui reviendront si
   * elle rouvre avant leur expiration.
   */
  static async _boutiquePubliante(vendeurId) {
    const boutique = await Boutique.findOne({
      where: { vendeurId },
      attributes: ['id', 'nom', 'logo', 'statut', 'enPause', 'vendeurId'],
    });
    if (!boutique) throw new NotFoundError('Vous n’avez pas encore de boutique.');
    if (boutique.statut !== 'actif') {
      throw new ForbiddenError('Votre boutique n’est pas active : vous ne pouvez pas publier de story.');
    }
    if (boutique.enPause) {
      throw new ForbiddenError('Votre boutique est en pause : réactivez-la pour publier une story.');
    }
    return boutique;
  }

  /**
   * Le produit mis en avant doit appartenir au vendeur.
   *
   * Sans ce contrôle, n'importe quel vendeur pourrait publier une story qui
   * renvoie vers le produit d'un concurrent — ou vers un produit retiré.
   */
  static async _produitDuVendeur(produitId, vendeurId) {
    if (!produitId) return null;
    const produit = await Produit.findOne({
      where: { id: produitId, vendeurId },
      attributes: ['id'],
    });
    if (!produit) {
      throw new BadRequestError('Ce produit n’est pas dans votre boutique.');
    }
    return produit.id;
  }

  /** Dépose le média et rend son adresse publique. */
  static async _deposerMedia(fichier, type) {
    if (!fichier?.buffer) {
      throw new BadRequestError('Aucun fichier reçu.');
    }
    return type === 'video'
      ? uploadVideo(fichier.buffer, 'stories', fichier.mimetype)
      : uploadImage(fichier.buffer, 'stories');
  }

  /**
   * Publie une story.
   *
   * `expireLe` est calculée ICI, à partir de l'heure du SERVEUR. Si elle
   * venait du téléphone, un appareil mal réglé — ou un client modifié —
   * publierait une story qui ne disparaît jamais.
   */
  static async creer(vendeurId, { type, fichier, texte, textePosition, produitId }) {
    if (!['image', 'video'].includes(type)) {
      throw new BadRequestError('Type de story inconnu.');
    }

    const boutique = await StoryService._boutiquePubliante(vendeurId);

    const vivantesDejaLa = await Story.count({
      where: vivantes({ boutiqueId: boutique.id }),
    });
    if (vivantesDejaLa >= PLAFOND_PAR_BOUTIQUE) {
      throw new BadRequestError(
        `Vous avez déjà ${PLAFOND_PAR_BOUTIQUE} stories en ligne. Supprimez-en une avant d’en publier une autre.`,
      );
    }

    const produitVerifie = await StoryService._produitDuVendeur(produitId, vendeurId);
    const mediaUrl = await StoryService._deposerMedia(fichier, type);

    const story = await Story.create({
      boutiqueId: boutique.id,
      vendeurId,
      type,
      mediaUrl,
      texte: StoryService._texteValide(texte),
      textePosition: StoryService._positionValide(textePosition),
      produitId: produitVerifie,
      expireLe: new Date(Date.now() + DUREE_HEURES * 60 * 60 * 1000),
    });

    tracerAction('story.publiee', {
      storyId: story.id,
      boutiqueId: boutique.id,
      vendeurId,
      type,
      avecProduit: Boolean(produitVerifie),
    });

    return presenter(story);
  }

  static _texteValide(texte) {
    const propre = String(texte ?? '').trim();
    if (!propre) return null;
    if (propre.length > 120) {
      throw new BadRequestError('Le texte d’une story tient en 120 caractères.');
    }
    return propre;
  }

  static _positionValide(valeur) {
    if (valeur === undefined || valeur === null || valeur === '') return 80;
    const n = Number(valeur);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      throw new BadRequestError('La position du texte va de 0 à 100.');
    }
    return Math.round(n);
  }

  /** La story du vendeur, encore vivante et modifiable. */
  static async _sienneVivante(storyId, vendeurId) {
    const story = await Story.findByPk(storyId);
    if (!story) throw new NotFoundError('Story introuvable.');
    if (story.vendeurId !== vendeurId) {
      throw new ForbiddenError('Cette story ne vous appartient pas.');
    }
    // EXPIRÉE = DISPARUE, même pour son auteur. Laisser le vendeur modifier
    // une story que plus personne ne peut voir n'aurait aucun effet visible
    // et laisserait croire le contraire.
    if (new Date(story.expireLe) <= new Date()) {
      throw new NotFoundError('Cette story a expiré.');
    }
    return story;
  }

  /**
   * Modifie le texte, sa position, ou le produit lié.
   *
   * CE QUI NE CHANGE PAS ICI : le média, ni l'échéance. Remplacer l'image
   * passe par `remplacerMedia`, qui a ses propres conséquences ; et la durée
   * de vie court depuis la publication, sinon une story éditée toutes les
   * vingt-trois heures serait éternelle.
   */
  static async modifier(storyId, vendeurId, donnees = {}) {
    const story = await StoryService._sienneVivante(storyId, vendeurId);

    const champs = {};
    if ('texte' in donnees) champs.texte = StoryService._texteValide(donnees.texte);
    if ('textePosition' in donnees) champs.textePosition = StoryService._positionValide(donnees.textePosition);
    if ('produitId' in donnees) {
      champs.produitId = donnees.produitId
        ? await StoryService._produitDuVendeur(donnees.produitId, vendeurId)
        : null;
    }

    if (Object.keys(champs).length) await story.update(champs);

    tracerAction('story.modifiee', {
      storyId: story.id,
      vendeurId,
      champs: Object.keys(champs).join(',') || 'aucun',
    });

    return presenter(story);
  }

  /**
   * Remplace l'image ou la vidéo d'une story déjà publiée.
   *
   * ── POURQUOI LE COMPTEUR DE VUES REPART DE ZÉRO ──
   *
   * Les gens qui ont déjà ouvert cette story ont vu AUTRE CHOSE. Garder leurs
   * vues ferait dire au compteur « 142 personnes ont vu cette image » alors
   * que 142 personnes ont vu l'image précédente : le vendeur prendrait une
   * décision commerciale sur un chiffre faux.
   *
   * Les lignes de `story_vue` sont donc effacées, ce qui a un second effet,
   * voulu : la story redevient « non vue » pour tout le monde, l'anneau du
   * bandeau repasse au vert et elle remonte en tête. C'est le comportement
   * juste — c'est une nouvelle image, elle mérite d'être revue — et c'est
   * aussi ce qui rend ce geste coûteux pour qui voudrait en abuser.
   *
   * L'ancien fichier est supprimé du stockage, au mieux : une story qui
   * s'affiche vaut mieux qu'un octet économisé.
   */
  static async remplacerMedia(storyId, vendeurId, { type, fichier }) {
    if (!['image', 'video'].includes(type)) {
      throw new BadRequestError('Type de story inconnu.');
    }
    const story = await StoryService._sienneVivante(storyId, vendeurId);

    const ancienMedia = story.mediaUrl;
    const mediaUrl = await StoryService._deposerMedia(fichier, type);

    await story.update({ type, mediaUrl, vues: 0 });
    await StoryVue.destroy({ where: { storyId: story.id } });

    if (ancienMedia && ancienMedia !== mediaUrl) {
      Promise.resolve(deleteImage(ancienMedia)).catch(echecIgnore('ancien média de story'));
    }

    tracerAction('story.media_remplace', {
      storyId: story.id,
      vendeurId,
      type,
      vuesPerdues: true,
    });

    return presenter(story);
  }

  /** Supprime une story avant son terme. */
  static async supprimer(storyId, vendeurId) {
    const story = await Story.findByPk(storyId);
    if (!story) throw new NotFoundError('Story introuvable.');
    if (story.vendeurId !== vendeurId) {
      throw new ForbiddenError('Cette story ne vous appartient pas.');
    }

    const media = story.mediaUrl;
    // La ligne part d'abord : les vues suivent par la clé étrangère.
    await story.destroy();
    if (media) Promise.resolve(deleteImage(media)).catch(echecIgnore('média de story supprimée'));

    tracerAction('story.supprimee', { storyId, vendeurId, parQui: 'vendeur' });

    return { success: true, message: 'Story supprimée.' };
  }

  /**
   * Les stories du vendeur, de la plus récente à la plus ancienne.
   *
   * Seulement les vivantes : l'écran s'appelle « Mes stories », pas
   * « Historique ». Montrer les expirées obligerait à expliquer pourquoi
   * elles ne sont plus visibles, et à les distinguer visuellement.
   */
  static async mesStories(vendeurId) {
    const lignes = await Story.findAll({
      where: vivantes({ vendeurId }),
      order: [['createdAt', 'DESC']],
      include: [{ model: Produit, as: 'produit', attributes: ['id', 'nom', 'image'], required: false }],
    });

    return lignes.map((s) => ({
      ...presenter(s),
      produit: s.produit
        ? { id: s.produit.id, nom: s.produit.nom, image: s.produit.image }
        : null,
    }));
  }

  // ════════════════════════════════════════════════════════════════════
  //  CÔTÉ ACHETEUR
  // ════════════════════════════════════════════════════════════════════

  /**
   * Le bandeau de l'accueil : une entrée par boutique ayant au moins une
   * story vivante.
   *
   * ── L'ORDRE EST LA FONCTIONNALITÉ ──
   *
   * Les boutiques dont il reste quelque chose à voir passent devant. Sans
   * cela, l'acheteur qui a déjà tout vu retrouve le même bandeau figé et
   * cesse de l'ouvrir au bout de trois jours.
   *
   * Dans chaque boutique, les stories vont de la plus ANCIENNE à la plus
   * récente : c'est l'ordre de lecture, celui de WhatsApp. Le lecteur
   * déroule une histoire, il ne remonte pas le temps.
   */
  static async bandeau(utilisateurId) {
    const lignes = await Story.findAll({
      where: vivantes(),
      order: [['createdAt', 'ASC']],
      include: [{
        model: Boutique,
        as: 'boutique',
        // La boutique est refiltrée ICI, et pas seulement à la publication :
        // une boutique mise en pause ou suspendue après coup doit quitter le
        // bandeau sans qu'on touche à ses stories.
        where: { statut: 'actif', enPause: false },
        attributes: ['id', 'nom', 'logo', 'slug'],
        required: true,
      }],
    });

    if (!lignes.length) return [];

    const dejaVues = await StoryService._dejaVues(utilisateurId, lignes.map((s) => s.id));

    const parBoutique = new Map();
    for (const story of lignes) {
      const cle = story.boutiqueId;
      if (!parBoutique.has(cle)) {
        parBoutique.set(cle, {
          boutiqueId: story.boutique.id,
          nom: story.boutique.nom,
          logo: story.boutique.logo,
          slug: story.boutique.slug,
          stories: [],
          toutesVues: true,
        });
      }
      const entree = parBoutique.get(cle);
      const vue = dejaVues.has(story.id);
      if (!vue) entree.toutesVues = false;
      entree.stories.push(presenter(story, { vue }));
    }

    return [...parBoutique.values()]
      .sort((a, b) => {
        // Les non vues d'abord ; à égalité, la boutique dont la story la
        // plus récente est la plus fraîche.
        if (a.toutesVues !== b.toutesVues) return a.toutesVues ? 1 : -1;
        const derniere = (e) => e.stories[e.stories.length - 1].creeeLe;
        return new Date(derniere(b)) - new Date(derniere(a));
      })
      .slice(0, PLAFOND_BANDEAU);
  }

  /** Les identifiants, parmi ceux-ci, que cette personne a déjà vus. */
  static async _dejaVues(utilisateurId, storyIds) {
    if (!utilisateurId || !storyIds.length) return new Set();
    const vues = await StoryVue.findAll({
      where: { utilisateurId, storyId: { [Op.in]: storyIds } },
      attributes: ['storyId'],
      raw: true,
    });
    return new Set(vues.map((v) => v.storyId));
  }

  /**
   * Marque une story comme vue.
   *
   * ── POURQUOI CE CHEMIN NE LÈVE JAMAIS ──
   *
   * Il est appelé à chaque image qui défile, au fil du doigt. Une erreur ici
   * n'apporterait rien à personne : l'acheteur ne peut rien y faire, et
   * interrompre sa lecture pour lui annoncer qu'un compteur n'a pas bougé
   * serait absurde. Perdre une vue est sans conséquence ; c'est le compromis
   * que prennent toutes les applications qui ont ce bandeau.
   *
   * L'unicité est tenue par l'index de `story_vue`, pas par le `findOrCreate`
   * : deux appels simultanés sur la même story passent tous les deux le
   * `find`, l'un des deux `create` échoue sur l'index — et c'est le `catch`
   * ci-dessous qui en fait un non-événement. Sans l'index, les deux
   * passeraient et le compteur monterait de deux.
   */
  static async marquerVue(storyId, utilisateurId) {
    if (!utilisateurId) return { success: true };
    try {
      const [, cree] = await StoryVue.findOrCreate({
        where: { storyId, utilisateurId },
        defaults: { storyId, utilisateurId },
      });
      // Le compteur ne bouge que la PREMIÈRE fois : c'est tout l'intérêt de
      // passer par une ligne plutôt que par un `increment` direct.
      if (cree) {
        await Story.increment('vues', { by: 1, where: { id: storyId } });
      }
    } catch (_) {
      // Story déjà expirée et supprimée entre-temps, ou doublon exact :
      // dans les deux cas il n'y a rien à faire ni à dire.
    }
    return { success: true };
  }

  /** Les stories d'une boutique, pour ouvrir le lecteur depuis sa page. */
  static async parBoutique(boutiqueId, utilisateurId) {
    const lignes = await Story.findAll({
      where: vivantes({ boutiqueId }),
      order: [['createdAt', 'ASC']],
    });
    if (!lignes.length) return [];
    const dejaVues = await StoryService._dejaVues(utilisateurId, lignes.map((s) => s.id));
    return lignes.map((s) => presenter(s, { vue: dejaVues.has(s.id) }));
  }

  // ════════════════════════════════════════════════════════════════════
  //  MÉNAGE
  // ════════════════════════════════════════════════════════════════════

  /**
   * Supprime les stories expirées et leurs fichiers.
   *
   * CE TRAVAIL N'EST PAS CE QUI FAIT DISPARAÎTRE LES STORIES — les lectures
   * s'en chargent, à la seconde près. Il ne fait que ramasser les octets.
   * S'il ne tourne pas pendant une semaine, aucun acheteur ne voit la
   * différence : il reste seulement des lignes et des fichiers à nettoyer.
   *
   * Borné par lot : une panne de plusieurs jours ne doit pas produire une
   * requête qui supprime trente mille lignes d'un coup.
   */
  static async nettoyerExpirees(lot = 500) {
    const expirees = await Story.findAll({
      where: { expireLe: { [Op.lte]: new Date() } },
      attributes: ['id', 'mediaUrl'],
      limit: lot,
      order: [['expireLe', 'ASC']],
    });
    if (!expirees.length) return { supprimees: 0 };

    await Story.destroy({ where: { id: { [Op.in]: expirees.map((s) => s.id) } } });

    // Les fichiers après la base : une suppression de fichier qui échoue ne
    // doit pas laisser en place une story que les lectures écartent déjà.
    for (const story of expirees) {
      if (story.mediaUrl) {
        await Promise.resolve(deleteImage(story.mediaUrl)).catch(echecIgnore('média de story expirée'));
      }
    }

    return { supprimees: expirees.length };
  }

  /** Pour les tests et le journal de démarrage. */
  static reglages() {
    return { DUREE_HEURES, PLAFOND_PAR_BOUTIQUE, PLAFOND_BANDEAU };
  }
}

module.exports = StoryService;
module.exports.vivantes = vivantes;
module.exports.presenter = presenter;
