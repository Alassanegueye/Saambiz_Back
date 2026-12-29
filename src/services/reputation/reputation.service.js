// services/reputation/reputation.service.js
//
// La réputation d'une boutique : score de fiabilité et badge « Top Vendeur ».
//
// ════════════════════════════════════════════════════════════════════════
//  CE QUI EST MESURÉ, ET AVEC QUOI
// ════════════════════════════════════════════════════════════════════════
//
// Rien de neuf n'est collecté. Tout se lit dans ce que la base enregistre
// déjà depuis le premier jour :
//
//   • le taux d'annulation   ← `historique_commande.auteur_role`
//   • le délai de préparation ← les horodatages de `historique_commande`
//   • le délai de réponse     ← `message.created_at`
//   • la note                 ← `avis.note`
//
// `historique_commande` est immuable (pas d'`updatedAt`, aucune route
// d'écriture) : c'est ce qui rend ces chiffres opposables à un vendeur qui
// conteste son score.
//
// ════════════════════════════════════════════════════════════════════════
//  POURQUOI UN BADGE ET NON UN CLASSEMENT
// ════════════════════════════════════════════════════════════════════════
//
// La tentation est de couronner les dix plus gros vendeurs. Ce serait le
// piège : sur une place de marché jeune, un palmarès au volume récompense
// ceux qui sont arrivés les premiers et le reste ne les rattrape jamais —
// les nouveaux comprennent vite que le badge ne leur est pas destiné et
// cessent d'essayer. Le badge devient un privilège d'ancienneté, pas un
// signal de qualité, et il cesse d'aider l'acheteur.
//
// Ici le volume n'est qu'un PLANCHER : dix commandes livrées, le minimum
// pour que les taux veuillent dire quelque chose. Au-delà, tout est affaire
// de TAUX — fiabilité, note, annulations. Une boutique ouverte le mois
// dernier qui travaille bien l'obtient ; une grosse boutique qui se relâche
// le perd. C'est exactement l'inverse d'un palmarès, et c'est voulu.
//
// ════════════════════════════════════════════════════════════════════════
//  POURQUOI LE SCORE PEUT VALOIR `null`
// ════════════════════════════════════════════════════════════════════════
//
// Un score de zéro et un score inconnu sont deux choses opposées, et
// l'acheteur ne lit pas la différence : il lit « mauvais vendeur » dans les
// deux cas. Sous le seuil de volume, on n'affiche donc rien du tout.
//
// Même principe à l'intérieur du calcul : une boutique à qui personne n'a
// écrit n'a pas de délai de réponse. Lui compter zéro sur ce critère la
// punirait de n'avoir pas encore eu de clients. Le poids du critère absent
// est donc REDISTRIBUÉ sur les critères mesurables (voir `_composer`).
const { Op, QueryTypes } = require('sequelize');
const sequelize = require('../../config/db');
const {
  Boutique, ReputationBoutique, Utilisateur, Avis,
} = require('../../models');

// ── LES SEUILS ────────────────────────────────────────────────────────────
//
// En dur, et non dans `config_app`. Ce ne sont pas des réglages de gestion
// comme le prix d'un abonnement : les changer déplace le sens du badge pour
// toute la place d'un coup, sans trace. Si cela doit bouger un jour, ce sera
// par un déploiement, donc avec un commit qui dit pourquoi.

/// La fenêtre glissante. Voir l'en-tête du modèle pour le « pourquoi 90 ».
const FENETRE_JOURS = 90;

/// En dessous, aucun score n'est publié : trois commandes dont une annulée
/// donneraient 33 % — exact et trompeur.
const SEUIL_COMMANDES = 5;

/// Le plancher du badge. Pas un classement : un minimum de matière.
const BADGE_LIVREES_MIN = 10;
const BADGE_SCORE_MIN = 75;
const BADGE_NOTE_MIN = 4.0;
const BADGE_AVIS_MIN = 3;
const BADGE_ANNULATION_MAX = 10; // en pourcentage

/// Les bornes de chaque critère : à partir d'où c'est parfait, à partir d'où
/// c'est nul. Entre les deux, la note descend en ligne droite.
const BORNES = {
  // 0 % d'annulation → tous les points ; 20 % → aucun. Au-delà de 20 % le
  // vendeur annule une commande sur cinq : il n'y a plus de nuance à faire.
  annulation: { parfait: 0, nul: 20, poids: 40 },
  // Préparer en moins de six heures, c'est le même jour. Au-delà de trois
  // jours, l'acheteur a eu le temps d'acheter ailleurs.
  preparation: { parfait: 6, nul: 72, poids: 30 },
  // Répondre en deux heures, c'est être joignable. Deux jours, c'est ne pas
  // l'être.
  reponse: { parfait: 2, nul: 48, poids: 30 },
};

/** Arrondi à deux décimales, ou `null` si la valeur n'existe pas. */
function deuxDecimales(valeur) {
  if (valeur === null || valeur === undefined) return null;
  const n = Number(valeur);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

class ReputationService {
  // ══════════════════════════════════════════════════════════════════════
  //  LE CALCUL D'UN SCORE
  // ══════════════════════════════════════════════════════════════════════

  /**
   * Note un critère de 0 à 1 selon sa distance aux bornes.
   *
   * `null` quand la mesure n'existe pas — ce n'est PAS zéro, et c'est toute
   * la différence : `_composer` écartera ce critère au lieu de le compter
   * contre le vendeur.
   */
  static _noter(mesure, { parfait, nul }) {
    if (mesure === null || mesure === undefined) return null;
    const v = Number(mesure);
    if (!Number.isFinite(v)) return null;
    if (v <= parfait) return 1;
    if (v >= nul) return 0;
    return (nul - v) / (nul - parfait);
  }

  /**
   * Assemble les critères mesurables en un score sur 100.
   *
   * ── POURQUOI LES POIDS SONT REDISTRIBUÉS ──
   *
   * Si l'on divisait toujours par 100, une boutique sans message et sans
   * commande préparée plafonnerait à 40 — le poids du seul critère qu'elle
   * renseigne. Elle serait affichée « peu fiable » pour n'avoir rien fait de
   * mal. On divise donc par la somme des poids RÉELLEMENT mesurés : le score
   * répond alors à « sur ce qu'on sait d'elle, est-elle fiable ? », qui est
   * la seule question à laquelle on puisse répondre honnêtement.
   *
   * Tout inconnu → `null`, et rien ne s'affiche.
   */
  static _composer(mesures) {
    let points = 0;
    let poidsUtiles = 0;

    for (const [critere, bornes] of Object.entries(BORNES)) {
      const note = ReputationService._noter(mesures[critere], bornes);
      if (note === null) continue;
      points += note * bornes.poids;
      poidsUtiles += bornes.poids;
    }

    if (poidsUtiles === 0) return null;
    return Math.round((points / poidsUtiles) * 100);
  }

  /**
   * Le badge. Toutes les conditions, sans exception.
   *
   * `statutValidation === 'approuve'` en fait partie : le badge engage la
   * plateforme devant l'acheteur, et elle ne peut l'accorder qu'à un
   * commerçant dont elle a vu les papiers. Un vendeur irréprochable mais non
   * validé reste sans badge — et son score de fiabilité, lui, s'affiche.
   */
  static _meriteBadge({
    commandesLivrees, scoreFiabilite, noteMoyenne, nombreAvis,
    tauxAnnulation, statutValidation, boutiqueActive,
  }) {
    return Boolean(
      boutiqueActive
      && statutValidation === 'approuve'
      && commandesLivrees >= BADGE_LIVREES_MIN
      && scoreFiabilite !== null && scoreFiabilite >= BADGE_SCORE_MIN
      && nombreAvis >= BADGE_AVIS_MIN
      && noteMoyenne !== null && Number(noteMoyenne) >= BADGE_NOTE_MIN
      && tauxAnnulation !== null && Number(tauxAnnulation) <= BADGE_ANNULATION_MAX,
    );
  }

  // ══════════════════════════════════════════════════════════════════════
  //  LES MESURES, PRISES POUR TOUTE LA PLACE EN UNE FOIS
  // ══════════════════════════════════════════════════════════════════════
  //
  // Chaque méthode rend une Map `vendeurId -> mesure`. Une requête groupée
  // pour toutes les boutiques, et non une requête par boutique : à deux mille
  // boutiques, la seconde forme ferait dix mille allers-retours chaque nuit.

  static _debutFenetre() {
    return new Date(Date.now() - FENETRE_JOURS * 24 * 60 * 60 * 1000);
  }

  /**
   * Commandes arrivées à un état définitif, et combien ont été livrées.
   *
   * Les commandes en cours sont exclues : elles n'ont encore rien prouvé. Les
   * compter comme « non livrées » ferait chuter le score d'une boutique qui
   * vend beaucoup, simplement parce qu'elle a du travail en cours.
   */
  static async _commandes(depuis) {
    const lignes = await sequelize.query(`
      SELECT vendeur_id AS "vendeurId",
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE statut = 'livree')::int AS livrees
        FROM commande
       WHERE created_at >= :depuis
         AND statut IN ('livree', 'annulee', 'rejetee')
       GROUP BY vendeur_id
    `, { replacements: { depuis }, type: QueryTypes.SELECT });

    return new Map(lignes.map((l) => [l.vendeurId, l]));
  }

  /**
   * Annulations et rejets DONT LE VENDEUR EST L'AUTEUR.
   *
   * `auteur_role = 'vendeur'` est tout l'intérêt de la mesure. Une commande
   * annulée par l'acheteur qui a changé d'avis, ou par un administrateur,
   * ne dit rien du commerçant. Compter toutes les annulations reviendrait à
   * noter les vendeurs sur l'humeur de leurs clients.
   *
   * `COUNT(DISTINCT)` : une commande annulée puis re-journalisée ne doit
   * compter qu'une fois.
   */
  static async _annulationsVendeur(depuis) {
    const lignes = await sequelize.query(`
      SELECT c.vendeur_id AS "vendeurId",
             COUNT(DISTINCT c.id)::int AS annulations
        FROM commande c
        JOIN historique_commande h ON h.commande_id = c.id
       WHERE c.created_at >= :depuis
         AND h.auteur_role = 'vendeur'
         AND h.operation IN ('annulation', 'rejet')
       GROUP BY c.vendeur_id
    `, { replacements: { depuis }, type: QueryTypes.SELECT });

    return new Map(lignes.map((l) => [l.vendeurId, l.annulations]));
  }

  /**
   * Délai moyen entre « la commande est confirmée » et « elle est prête ».
   *
   * ── POURQUOI `livree` FIGURE DANS LES ÉTATS D'ARRIVÉE ──
   *
   * Beaucoup de vendeurs sautent `prete` et `en_livraison` : ils remettent
   * la commande en main propre et la passent directement à `livree`. Sans
   * cet état dans la borne d'arrivée, leur délai de préparation serait
   * introuvable et la moitié de la place n'aurait pas de mesure.
   *
   * `fin > debut` : un historique incohérent (deux lignes à la même seconde,
   * une reprise manuelle) donnerait un délai négatif qui tirerait la moyenne
   * vers le bas sans rien signifier.
   */
  static async _delaiPreparation(depuis) {
    const lignes = await sequelize.query(`
      WITH etapes AS (
        SELECT c.vendeur_id AS vendeur_id,
               c.id          AS commande_id,
               MIN(h.created_at) FILTER (
                 WHERE h.statut_apres IN ('payee', 'confirmee')) AS debut,
               MIN(h.created_at) FILTER (
                 WHERE h.statut_apres IN ('prete', 'en_livraison', 'livree')) AS fin
          FROM commande c
          JOIN historique_commande h ON h.commande_id = c.id
         WHERE c.created_at >= :depuis
         GROUP BY c.vendeur_id, c.id
      )
      SELECT vendeur_id AS "vendeurId",
             AVG(EXTRACT(EPOCH FROM (fin - debut)) / 3600.0) AS heures
        FROM etapes
       WHERE debut IS NOT NULL AND fin IS NOT NULL AND fin > debut
       GROUP BY vendeur_id
    `, { replacements: { depuis }, type: QueryTypes.SELECT });

    return new Map(lignes.map((l) => [l.vendeurId, deuxDecimales(l.heures)]));
  }

  /**
   * Délai moyen de première réponse à un acheteur.
   *
   * ── POURQUOI LA RÉPONSE, ET NON LA LECTURE ──
   *
   * `message.lu` est un booléen, pas une date : l'heure à laquelle un vendeur
   * a ouvert un message n'existe nulle part. On mesure donc ce qui est
   * horodaté — et c'est d'ailleurs ce qui intéresse l'acheteur : une lecture
   * sans réponse ne lui sert à rien.
   *
   * ── POURQUOI SEULEMENT LE PREMIER MESSAGE D'UNE SALVE ──
   *
   * Un acheteur qui écrit « bonjour », puis « vous avez du 42 ? », puis
   * « c'est urgent » a envoyé trois messages et attend UNE réponse. Compter
   * les trois ferait croire à trois attentes et multiplierait le délai par
   * trois. `LAG` ne retient donc que le message qui ouvre la salve : celui
   * dont le précédent, dans la même conversation, venait du vendeur.
   *
   * `message` n'est pas `underscored` : ses colonnes sont en camelCase, d'où
   * les guillemets. Les écrire en snake_case ici ne lèverait aucune erreur
   * visible — la requête échouerait, et le délai de réponse serait
   * silencieusement absent pour toute la place.
   */
  static async _delaiReponse(depuis) {
    const lignes = await sequelize.query(`
      WITH conversation AS (
        SELECT m.id,
               m."expediteurId"  AS expediteur,
               m."destinataireId" AS destinataire,
               m."createdAt"     AS envoye_le,
               u.role            AS role_expediteur,
               LEAST(m."expediteurId", m."destinataireId") AS pair_a,
               GREATEST(m."expediteurId", m."destinataireId") AS pair_b
          FROM message m
          JOIN utilisateur u ON u.id = m."expediteurId"
         WHERE m."createdAt" >= :depuis
      ),
      salves AS (
        SELECT *,
               LAG(role_expediteur) OVER (
                 PARTITION BY pair_a, pair_b ORDER BY envoye_le) AS role_precedent,
               LEAD(envoye_le) OVER (
                 PARTITION BY pair_a, pair_b ORDER BY envoye_le) AS suivant_le,
               LEAD(role_expediteur) OVER (
                 PARTITION BY pair_a, pair_b ORDER BY envoye_le) AS role_suivant,
               LEAD(expediteur) OVER (
                 PARTITION BY pair_a, pair_b ORDER BY envoye_le) AS repondant
          FROM conversation
      )
      SELECT repondant AS "vendeurId",
             AVG(EXTRACT(EPOCH FROM (suivant_le - envoye_le)) / 3600.0) AS heures
        FROM salves
       WHERE role_expediteur = 'Acheteur'
         AND (role_precedent IS NULL OR role_precedent <> 'Acheteur')
         AND role_suivant = 'Vendeur'
         AND suivant_le > envoye_le
       GROUP BY repondant
    `, { replacements: { depuis }, type: QueryTypes.SELECT });

    return new Map(lignes.map((l) => [l.vendeurId, deuxDecimales(l.heures)]));
  }

  /**
   * Note moyenne et nombre d'avis, par boutique.
   *
   * `produitId IS NULL` : seuls les avis sur la BOUTIQUE comptent, comme
   * partout ailleurs dans l'application (voir `AvisService.statsBoutique`).
   * Un article raté ne doit pas faire tomber le badge d'un commerçant qui
   * livre bien — ce sont deux jugements différents.
   */
  static async _avis() {
    const lignes = await Avis.findAll({
      attributes: [
        'boutiqueId',
        [sequelize.fn('AVG', sequelize.col('note')), 'moyenne'],
        [sequelize.fn('COUNT', sequelize.col('id')), 'total'],
      ],
      where: { produitId: null },
      group: ['boutiqueId'],
      raw: true,
    });

    return new Map(lignes.map((l) => [l.boutiqueId, {
      moyenne: Math.round(parseFloat(l.moyenne) * 10) / 10,
      total: parseInt(l.total, 10),
    }]));
  }

  // ══════════════════════════════════════════════════════════════════════
  //  LA PASSE COMPLÈTE
  // ══════════════════════════════════════════════════════════════════════

  /**
   * Recalcule la réputation de toutes les boutiques.
   *
   * Appelée par le travail nocturne. Idempotente : la relancer deux fois de
   * suite donne deux fois le même résultat.
   *
   * ── POURQUOI UNE PASSE NOCTURNE ET NON UN CALCUL À LA VOLÉE ──
   *
   * Ces chiffres se lisent sur chaque fiche boutique, c'est-à-dire des
   * milliers de fois par jour, et chacun coûte quatre agrégations sur des
   * tables qui grossissent. Les recalculer à chaque affichage mettrait la
   * base à genoux pour un score qui ne bouge pas d'une heure à l'autre : une
   * fiabilité calculée sur 90 jours ne change pas entre midi et minuit.
   */
  static async recalculerTout() {
    const depuis = ReputationService._debutFenetre();

    const boutiques = await Boutique.findAll({
      attributes: ['id', 'vendeurId', 'statut', 'enPause'],
      include: [{
        model: Utilisateur,
        as: 'vendeur',
        attributes: ['id', 'statutValidation'],
        required: true,
      }],
    });
    if (boutiques.length === 0) return { boutiques: 0, badges: 0 };

    const [commandes, annulations, preparation, reponse, avis] = await Promise.all([
      ReputationService._commandes(depuis),
      ReputationService._annulationsVendeur(depuis),
      ReputationService._delaiPreparation(depuis),
      ReputationService._delaiReponse(depuis),
      ReputationService._avis(),
    ]);

    const lignes = boutiques.map((b) => ReputationService._ligne(b, {
      commandes, annulations, preparation, reponse, avis,
    }));

    // `updateOnDuplicate` plutôt que « vider puis réécrire » : la table est
    // lue par les fiches boutique pendant que la passe tourne. Un TRUNCATE
    // ferait disparaître tous les badges de la place le temps du recalcul.
    await ReputationBoutique.bulkCreate(lignes, {
      updateOnDuplicate: [
        'vendeurId', 'commandesTotal', 'commandesLivrees', 'annulationsVendeur',
        'tauxAnnulation', 'delaiPreparationHeures', 'delaiReponseHeures',
        'noteMoyenne', 'nombreAvis', 'scoreFiabilite', 'topVendeur',
        'calculeLe', 'updatedAt',
      ],
    });

    const badges = lignes.filter((l) => l.topVendeur).length;
    return { boutiques: lignes.length, badges };
  }

  /** La ligne d'une boutique, à partir des mesures de toute la place. */
  static _ligne(boutique, { commandes, annulations, preparation, reponse, avis }) {
    const vendeurId = boutique.vendeurId;
    const cmd = commandes.get(vendeurId) || { total: 0, livrees: 0 };
    const annulees = annulations.get(vendeurId) || 0;
    const note = avis.get(boutique.id) || { moyenne: null, total: 0 };

    // Sous le seuil, le taux n'est pas publié : avec trois commandes, une
    // annulation vaut 33 % et le chiffre ment par exactitude.
    const assezDeVolume = cmd.total >= SEUIL_COMMANDES;
    const tauxAnnulation = assezDeVolume
      ? deuxDecimales((annulees / cmd.total) * 100)
      : null;

    const delaiPreparation = preparation.get(vendeurId) ?? null;
    const delaiReponse = reponse.get(vendeurId) ?? null;

    const scoreFiabilite = assezDeVolume
      ? ReputationService._composer({
        annulation: tauxAnnulation,
        preparation: delaiPreparation,
        reponse: delaiReponse,
      })
      : null;

    return {
      boutiqueId: boutique.id,
      vendeurId,
      commandesTotal: cmd.total,
      commandesLivrees: cmd.livrees,
      annulationsVendeur: annulees,
      tauxAnnulation,
      delaiPreparationHeures: delaiPreparation,
      delaiReponseHeures: delaiReponse,
      noteMoyenne: note.moyenne,
      nombreAvis: note.total,
      scoreFiabilite,
      topVendeur: ReputationService._meriteBadge({
        commandesLivrees: cmd.livrees,
        scoreFiabilite,
        noteMoyenne: note.moyenne,
        nombreAvis: note.total,
        tauxAnnulation,
        statutValidation: boutique.vendeur?.statutValidation,
        boutiqueActive: boutique.statut === 'actif' && !boutique.enPause,
      }),
      calculeLe: new Date(),
    };
  }

  // ══════════════════════════════════════════════════════════════════════
  //  LA LECTURE
  // ══════════════════════════════════════════════════════════════════════

  /**
   * Ce qu'une fiche boutique affiche. `null` quand la boutique n'a pas
   * encore été évaluée — l'appelant n'affiche alors aucune section plutôt
   * que des zéros.
   */
  static async pourBoutique(boutiqueId) {
    const r = await ReputationBoutique.findOne({ where: { boutiqueId } });
    return ReputationService.presenter(r);
  }

  /**
   * Met la ligne en forme pour l'application.
   *
   * Les délais sont rendus en heures ET en texte prêt à afficher : la mise
   * en forme d'une durée (« moins d'une heure », « 2 jours ») se fait au
   * même endroit pour tout le monde, sinon chaque écran la refait un peu
   * différemment.
   */
  static presenter(r) {
    if (!r) return null;
    return {
      scoreFiabilite: r.scoreFiabilite,
      topVendeur: r.topVendeur,
      tauxAnnulation: r.tauxAnnulation === null ? null : Number(r.tauxAnnulation),
      delaiPreparationHeures: r.delaiPreparationHeures === null
        ? null : Number(r.delaiPreparationHeures),
      delaiPreparationTexte: ReputationService.formaterDuree(r.delaiPreparationHeures),
      delaiReponseHeures: r.delaiReponseHeures === null
        ? null : Number(r.delaiReponseHeures),
      delaiReponseTexte: ReputationService.formaterDuree(r.delaiReponseHeures),
      commandesLivrees: r.commandesLivrees,
      calculeLe: r.calculeLe,
    };
  }

  /** « moins d'une heure », « 3 h », « 2 jours ». */
  static formaterDuree(heures) {
    if (heures === null || heures === undefined) return null;
    const h = Number(heures);
    if (!Number.isFinite(h)) return null;
    if (h < 1) return "moins d'une heure";
    if (h < 24) return `${Math.round(h)} h`;
    const jours = Math.round(h / 24);
    return jours <= 1 ? '1 jour' : `${jours} jours`;
  }

  /**
   * Les boutiques qui portent le badge, les mieux notées d'abord.
   *
   * Sert la section « Top Vendeurs » de l'accueil. Le tri est au score, pas
   * au volume : un palmarès au volume est précisément ce que ce badge
   * refuse d'être.
   */
  static async topVendeurs({ limit = 10 } = {}) {
    const lignes = await ReputationBoutique.findAll({
      where: { topVendeur: true },
      include: [{
        model: Boutique,
        as: 'boutique',
        attributes: ['id', 'nom', 'slug', 'banniere', 'ville', 'categorie'],
        required: true,
        where: { statut: 'actif', enPause: false },
      }],
      order: [['scoreFiabilite', 'DESC'], ['noteMoyenne', 'DESC']],
      limit: Math.min(Number(limit) || 10, 50),
    });

    return lignes.map((l) => ({
      boutique: l.boutique,
      ...ReputationService.presenter(l),
      noteMoyenne: l.noteMoyenne === null ? null : Number(l.noteMoyenne),
      nombreAvis: l.nombreAvis,
    }));
  }

  /**
   * Ce que le vendeur voit de sa propre réputation, avec de quoi la
   * comprendre : les seuils manquants, et non seulement le verdict.
   *
   * Un badge refusé sans explication se vit comme une sanction arbitraire.
   * Dire « il vous manque quatre commandes livrées » en fait un objectif.
   */
  static async pourVendeur(vendeurId) {
    const boutique = await Boutique.findOne({
      where: { vendeurId },
      attributes: ['id'],
    });
    if (!boutique) return null;

    const r = await ReputationBoutique.findOne({
      where: { boutiqueId: boutique.id },
    });
    if (!r) {
      return {
        evalue: false,
        message: 'Votre réputation sera calculée après vos premières commandes.',
        seuils: ReputationService.seuils(),
      };
    }

    const manquants = [];
    if (r.commandesLivrees < BADGE_LIVREES_MIN) {
      manquants.push(
        `${BADGE_LIVREES_MIN - r.commandesLivrees} commande(s) livrée(s) de plus`,
      );
    }
    if (r.nombreAvis < BADGE_AVIS_MIN) {
      manquants.push(`${BADGE_AVIS_MIN - r.nombreAvis} avis de plus`);
    }
    if (r.noteMoyenne !== null && Number(r.noteMoyenne) < BADGE_NOTE_MIN) {
      manquants.push(`une note d'au moins ${BADGE_NOTE_MIN} sur 5`);
    }
    if (r.scoreFiabilite !== null && r.scoreFiabilite < BADGE_SCORE_MIN) {
      manquants.push(`un score de fiabilité d'au moins ${BADGE_SCORE_MIN}`);
    }
    if (r.tauxAnnulation !== null && Number(r.tauxAnnulation) > BADGE_ANNULATION_MAX) {
      manquants.push(`un taux d'annulation sous ${BADGE_ANNULATION_MAX} %`);
    }

    return {
      evalue: true,
      ...ReputationService.presenter(r),
      noteMoyenne: r.noteMoyenne === null ? null : Number(r.noteMoyenne),
      nombreAvis: r.nombreAvis,
      commandesTotal: r.commandesTotal,
      annulationsVendeur: r.annulationsVendeur,
      // Vide quand le badge est acquis — ou quand il ne manque que la
      // validation du compte, que le vendeur règle ailleurs.
      pourObtenirLeBadge: r.topVendeur ? [] : manquants,
      seuils: ReputationService.seuils(),
    };
  }

  /** Les seuils, pour que l'application affiche les mêmes que le serveur. */
  static seuils() {
    return {
      fenetreJours: FENETRE_JOURS,
      commandesLivrees: BADGE_LIVREES_MIN,
      scoreFiabilite: BADGE_SCORE_MIN,
      noteMoyenne: BADGE_NOTE_MIN,
      nombreAvis: BADGE_AVIS_MIN,
      tauxAnnulationMax: BADGE_ANNULATION_MAX,
    };
  }

  /**
   * Les réputations de plusieurs boutiques d'un coup.
   *
   * Pour les listes : sans cela, afficher le badge sur une page de vingt
   * boutiques ferait vingt requêtes.
   */
  static async pourBoutiques(boutiqueIds) {
    if (!Array.isArray(boutiqueIds) || boutiqueIds.length === 0) return new Map();
    const lignes = await ReputationBoutique.findAll({
      where: { boutiqueId: { [Op.in]: boutiqueIds } },
    });
    return new Map(lignes.map((l) => [l.boutiqueId, ReputationService.presenter(l)]));
  }
}

module.exports = ReputationService;
