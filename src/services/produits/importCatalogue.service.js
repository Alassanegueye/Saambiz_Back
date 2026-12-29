// services/produits/importCatalogue.service.js
//
// L'import d'un catalogue depuis un fichier CSV.
//
// ════════════════════════════════════════════════════════════════════════
//  POURQUOI CETTE FONCTIONNALITÉ EXISTE
// ════════════════════════════════════════════════════════════════════════
//
// Un commerçant qui a deux cents articles ne les saisira jamais un par un sur
// un téléphone. Il essaie, il en entre six, il repose l'appareil, et il ne
// revient pas. Tout le reste de l'application — la vitrine, les promotions,
// les stories — suppose un catalogue rempli ; c'est donc ici que se décide le
// fait qu'il y en ait un.
//
// ════════════════════════════════════════════════════════════════════════
//  LA DÉCISION QUI STRUCTURE TOUT : RÉUSSITE PARTIELLE + ANTI-DOUBLON
// ════════════════════════════════════════════════════════════════════════
//
// Deux façons de traiter un fichier de deux cents lignes dont trois sont
// fautives, et les deux ont l'air raisonnables :
//
//  • TOUT OU RIEN. Propre, et insupportable à l'usage : le vendeur corrige
//    une ligne, renvoie, découvre la deuxième faute, corrige, renvoie…
//  • PARTIEL. On crée les 197 bonnes et on rapporte les 3 autres. Sauf que le
//    vendeur, ensuite, corrige son fichier et renvoie LE FICHIER ENTIER — et
//    se retrouve avec 197 doublons.
//
// La seconde est la bonne, mais seulement accompagnée de la troisième pièce :
// une ligne dont le nom existe déjà dans le catalogue de ce vendeur n'est pas
// recréée. Elle est comptée « déjà présente », pas « en erreur ». Renvoyer le
// même fichier deux fois devient alors sans conséquence, ce qui est
// exactement ce qu'un vendeur va faire.
//
// ════════════════════════════════════════════════════════════════════════
//  CE QUE L'IMPORT NE FAIT PAS
// ════════════════════════════════════════════════════════════════════════
//
// Il ne met AUCUNE photo. Un CSV ne transporte pas d'image, et télécharger
// des fichiers depuis des adresses fournies par un utilisateur ferait du
// serveur un client HTTP dirigé de l'extérieur — c'est-à-dire une porte vers
// le réseau interne de l'hébergeur. Les articles arrivent donc sans photo, et
// le rapport le dit : le vendeur les complète ensuite depuis l'application,
// article par article, mais il n'a plus à retaper ni le nom, ni le prix, ni
// le stock.
const { Produit, Categorie } = require('../../models');
const sequelize = require('../../config/db');
const { analyser, normaliserEntete } = require('../../utils/csv');
const { BadRequestError } = require('../../errors/AppError');
const { tracerAction } = require('../../utils/journalActions');

/**
 * Le plafond de lignes par import.
 *
 * Deux cents, et non deux mille : au-delà, l'import tient la connexion et la
 * transaction trop longtemps, et le vendeur n'a aucun retour entre-temps. Un
 * catalogue plus gros se découpe en plusieurs fichiers — ce que l'anti-doublon
 * rend sans risque.
 */
const MAX_LIGNES = 200;

/**
 * Les intitulés acceptés pour chaque champ, déjà normalisés.
 *
 * Plusieurs par champ, parce que le vendeur n'a pas le modèle sous les yeux
 * quand il nomme ses colonnes : « prix », « prixdevente » et « prixunitaire »
 * veulent tous dire la même chose, et refuser les deux derniers serait une
 * rigueur sans objet.
 */
const COLONNES = {
  nom: ['nom', 'nomduproduit', 'produit', 'article', 'designation', 'libelle'],
  prix: ['prix', 'prixdevente', 'prixunitaire', 'montant'],
  description: ['description', 'descriptif', 'details'],
  categorie: ['categorie', 'rayon', 'famille'],
  quantite: ['quantite', 'quantiteenstock', 'stock', 'qte'],
  marque: ['marque', 'fabricant'],
  codeBarres: ['codebarres', 'codebarre', 'ean', 'ean13', 'upc', 'gencod'],
  prixPromo: ['prixpromo', 'prixpromotionnel', 'prixbarre', 'prixremise'],
};

/**
 * Les unités monétaires qu'un vendeur colle à l'intitulé de sa colonne.
 *
 * « Prix de vente (FCFA) » se normalise en `prixdeventefcfa`, qui ne
 * ressemble à aucun alias. Énumérer toutes les combinaisons
 * (`prixfcfa`, `prixdeventefcfa`, `prixunitairexof`…) serait sans fin ; on
 * retire plutôt l'unité avant de comparer.
 */
const UNITES = ['fcfa', 'cfa', 'xof', 'franc', 'francs'];

/**
 * L'intitulé réduit à ce qu'il désigne : normalisé, puis débarrassé de son
 * unité finale.
 */
function clefEntete(valeur) {
  const base = normaliserEntete(valeur);
  for (const unite of UNITES) {
    if (base.length > unite.length && base.endsWith(unite)) {
      return base.slice(0, -unite.length);
    }
  }
  return base;
}

/** Les colonnes du modèle à télécharger, dans l'ordre. */
const MODELE_ENTETES = [
  'nom', 'prix', 'quantite', 'categorie', 'description', 'marque',
  'code_barres', 'prix_promo',
];

/**
 * Lit un nombre écrit par un humain.
 *
 * « 12 500 », « 12.500 », « 12,50 », « 12 500 FCFA » : le vendeur écrit comme
 * il parle, et un `Number()` direct rend `NaN` sur chacun de ces quatre
 * exemples. La règle appliquée ici :
 *
 *  • on retire tout ce qui n'est ni chiffre, ni séparateur, ni signe ;
 *  • la VIRGULE est décimale (convention française) ;
 *  • le POINT est décimal lui aussi, SAUF quand il sépare des milliers —
 *    reconnaissable à ce qu'il est suivi d'exactement trois chiffres et
 *    qu'aucune virgule n'est présente. « 12.500 » vaut donc 12500, et
 *    « 12.50 » vaut 12,50.
 *
 * Ce dernier point est une convention, pas une certitude : « 12.500 » peut
 * sincèrement vouloir dire douze et demi. Mais sur un catalogue en francs CFA,
 * où les centimes n'existent pas en pratique, lire 12 500 est juste bien plus
 * souvent — et un prix divisé par mille passerait inaperçu jusqu'à la vente.
 */
function nombreHumain(valeur) {
  const brut = String(valeur ?? '').trim();
  if (!brut) return null;

  const nettoye = brut.replace(/[^\d.,-]/g, '');
  if (!nettoye || !/\d/.test(nettoye)) return null;

  let normalise;
  if (nettoye.includes(',')) {
    // La virgule tranche : tout point présent est alors un séparateur de
    // milliers.
    normalise = nettoye.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(nettoye)) {
    // CHAQUE point suivi d'exactement trois chiffres, du premier au dernier :
    // « 12.500 » et « 1.234.567 » sont des milliers. Tester seulement le
    // dernier groupe laissait « 1.234.567 » passer pour un décimal, donc
    // `Number()` rendait `NaN`, donc le prix devenait illisible.
    normalise = nettoye.replace(/\./g, '');
  } else {
    normalise = nettoye;
  }

  const n = Number(normalise);
  return Number.isFinite(n) ? n : null;
}

/** Garde les chiffres d'un code-barres, au plus 32 caractères. */
function codeBarresPropre(valeur) {
  const chiffres = String(valeur ?? '').replace(/[^0-9]/g, '');
  return chiffres ? chiffres.slice(0, 32) : null;
}

class ImportCatalogueService {
  /**
   * Le fichier modèle, pour que le vendeur parte des bonnes colonnes.
   *
   * ── POURQUOI IL IMPORTE AUTANT QUE L'IMPORT LUI-MÊME ──
   *
   * Sans modèle, le premier essai échoue toujours : le vendeur ne peut pas
   * deviner les intitulés attendus, et un rapport d'erreurs sur un fichier
   * entièrement mal nommé ne lui apprend rien. Le modèle contient une ligne
   * d'exemple pour la même raison — une feuille vide ne montre pas comment
   * écrire un prix.
   *
   * Le point-virgule comme séparateur, et le BOM en tête : c'est ce qu'attend
   * Excel en français, qui est l'outil réel du vendeur. Un fichier à virgules
   * s'ouvrirait chez lui sur une seule colonne.
   */
  static modeleCsv() {
    const lignes = [
      MODELE_ENTETES.join(';'),
      'Robe wax;15000;12;Mode;Robe en tissu wax, coupe droite;Atelier Awa;;12000',
      'Huile Dinor 1L;2500;40;Alimentation;;Dinor;6181100100231;',
    ];
    // Le BOM : sans lui, Excel lit « Robe wax » comme « Robe wax » mais
    // « Catégorie » comme « CatÃ©gorie ».
    return `\uFEFF${lignes.join('\r\n')}\r\n`;
  }

  /**
   * Analyse le fichier SANS rien écrire, pour l'aperçu avant import.
   *
   * ── POURQUOI UN APERÇU ──
   *
   * Un import est irréversible du point de vue du vendeur : il n'existe pas
   * de « défaire » qui retirerait cent quatre-vingt-dix-sept articles. Lui
   * montrer d'abord ce qui sera créé, et ce qui sera refusé, lui laisse la
   * possibilité de corriger son fichier avant — pas après.
   */
  static async analyserFichier(vendeurId, contenu) {
    const lignes = analyser(contenu);
    if (lignes.length < 2) {
      throw new BadRequestError(
        'Le fichier est vide ou ne contient que ses en-têtes. '
        + 'Téléchargez le modèle pour voir les colonnes attendues.',
      );
    }

    const entetes = lignes[0].map(clefEntete);
    const index = {};
    for (const [champ, alias] of Object.entries(COLONNES)) {
      index[champ] = entetes.findIndex((e) => alias.includes(e));
    }

    if (index.nom < 0 || index.prix < 0) {
      const manquantes = [
        index.nom < 0 ? 'nom' : null,
        index.prix < 0 ? 'prix' : null,
      ].filter(Boolean);
      throw new BadRequestError(
        `Colonne${manquantes.length > 1 ? 's' : ''} obligatoire`
        + `${manquantes.length > 1 ? 's' : ''} introuvable`
        + `${manquantes.length > 1 ? 's' : ''} : ${manquantes.join(', ')}. `
        + 'Téléchargez le modèle pour voir les colonnes attendues.',
      );
    }

    const corps = lignes.slice(1);
    if (corps.length > MAX_LIGNES) {
      throw new BadRequestError(
        `Ce fichier contient ${corps.length} lignes ; le maximum est `
        + `${MAX_LIGNES} par import. Découpez-le en plusieurs fichiers : `
        + 'un article déjà importé ne sera pas créé deux fois.',
      );
    }

    // Les catégories, lues une seule fois et indexées par nom normalisé : une
    // requête par ligne ferait deux cents allers-retours pour un seul import.
    const categories = await Categorie.findAll({ attributes: ['id', 'nom'] });
    const parNom = new Map(categories.map((c) => [normaliserEntete(c.nom), c.id]));

    // Les noms déjà au catalogue de ce vendeur, pour l'anti-doublon. Lus en
    // une fois, pour la même raison.
    const existants = await Produit.findAll({
      where: { vendeurId },
      attributes: ['nom'],
      paranoid: false, // un article en corbeille compte : son nom est pris
    });
    const dejaLa = new Set(existants.map((p) => normaliserEntete(p.nom)));

    const valides = [];
    const erreurs = [];
    const doublons = [];
    // Les doublons À L'INTÉRIEUR du fichier : un export mal filtré répète
    // parfois le même article, et le créer deux fois dans la même passe
    // échapperait à `dejaLa`, qui n'est lu qu'au départ.
    const vusIci = new Set();

    corps.forEach((cellules, i) => {
      // +2 : la ligne 1 est l'en-tête, et les humains comptent à partir de 1.
      // Sans ce décalage, le vendeur cherche l'erreur deux lignes plus haut.
      const numero = i + 2;
      const cellule = (champ) => (index[champ] >= 0 ? (cellules[index[champ]] || '') : '');

      const nom = cellule('nom').trim();
      if (!nom) {
        erreurs.push({ ligne: numero, message: 'Nom manquant.' });
        return;
      }
      if (nom.length > 150) {
        erreurs.push({ ligne: numero, message: 'Nom trop long (150 caractères maximum).' });
        return;
      }

      const prix = nombreHumain(cellule('prix'));
      if (prix === null) {
        erreurs.push({
          ligne: numero,
          message: `« ${nom} » : prix illisible (« ${cellule('prix')} »).`,
        });
        return;
      }
      if (prix <= 0) {
        erreurs.push({ ligne: numero, message: `« ${nom} » : le prix doit être supérieur à 0.` });
        return;
      }

      const cle = normaliserEntete(nom);
      if (dejaLa.has(cle) || vusIci.has(cle)) {
        // Ni créé, ni compté en erreur : c'est ce qui rend un second envoi du
        // même fichier sans conséquence.
        doublons.push({ ligne: numero, nom });
        return;
      }
      vusIci.add(cle);

      let categorieId = null;
      const nomCategorie = cellule('categorie').trim();
      if (nomCategorie) {
        categorieId = parNom.get(normaliserEntete(nomCategorie)) || null;
        if (!categorieId) {
          erreurs.push({
            ligne: numero,
            message: `« ${nom} » : catégorie « ${nomCategorie} » inconnue.`,
          });
          return;
        }
      }

      const quantite = nombreHumain(cellule('quantite'));
      const prixPromo = nombreHumain(cellule('prixPromo'));
      // Un prix barré qui n'est pas au-dessus du prix de vente n'est pas une
      // promotion : il afficherait une remise négative sur la fiche. On
      // l'écarte sans refuser la ligne — l'article est bon, c'est la remise
      // qui ne l'est pas.
      const promoRetenue = prixPromo !== null && prixPromo > prix ? null : prixPromo;

      valides.push({
        ligne: numero,
        nom,
        description: cellule('description').trim() || null,
        prix,
        // `prix_promo` porte le prix À PAYER, et la colonne du vendeur le prix
        // BARRÉ : dans un fichier, « prix_promo » plus haut que « prix » veut
        // dire « prix barré », et c'est alors `prix` qui est le prix promu.
        prix_promo: promoRetenue === null ? null : Math.min(prix, promoRetenue),
        quantite: quantite === null ? 0 : Math.max(0, Math.round(quantite)),
        marque: cellule('marque').trim() || null,
        code_barres: codeBarresPropre(cellule('codeBarres')),
        categorieId,
      });
    });

    return {
      total: corps.length,
      aCreer: valides,
      doublons,
      erreurs,
      // Dit tout de suite ce qui restera à faire, pour que le vendeur ne
      // découvre pas après coup un catalogue sans photos.
      avertissement: valides.length
        ? 'Les articles seront créés sans photo : ajoutez-les ensuite depuis '
          + 'la fiche de chaque article.'
        : null,
    };
  }

  /**
   * Analyse puis crée. Rend le même rapport que l'aperçu, complété du
   * nombre réellement créé.
   *
   * ── POURQUOI UNE SEULE TRANSACTION POUR TOUTES LES LIGNES VALIDES ──
   *
   * Non pour l'atomicité — les lignes fautives sont déjà écartées avant —
   * mais pour le coût : deux cents `INSERT` autonomes, c'est deux cents
   * allers-retours et autant de validations de connexion. En une
   * transaction, c'est un seul.
   *
   * Si l'insertion échoue malgré tout (une contrainte imprévue), rien n'est
   * créé et le vendeur peut renvoyer son fichier tel quel. Un demi-import
   * silencieux serait pire : il ne saurait pas où reprendre.
   */
  static async importer(vendeurId, contenu) {
    const rapport = await ImportCatalogueService.analyserFichier(vendeurId, contenu);

    if (!rapport.aCreer.length) {
      return { ...rapport, crees: 0, aCreer: undefined };
    }

    const lignes = rapport.aCreer.map((p) => ({
      nom: p.nom,
      description: p.description,
      prix: p.prix,
      prix_promo: p.prix_promo,
      quantite: p.quantite,
      marque: p.marque,
      code_barres: p.code_barres,
      categorieId: p.categorieId,
      vendeurId,
      // Sans photo et sans stock déclaré, l'article est créé indisponible :
      // le publier tel quel le ferait apparaître en boutique comme une carte
      // vide, et le premier acheteur à cliquer n'y trouverait rien.
      disponible: p.quantite > 0,
    }));

    const crees = await sequelize.transaction(async (t) => {
      // `individualHooks` : la majuscule initiale du nom est posée par un
      // hook du modèle (voir `utils/formatNoms`). Sans ce drapeau,
      // `bulkCreate` saute les hooks et l'import écrirait « robe wax » à
      // côté des « Robe wax » saisies à la main.
      const faits = await Produit.bulkCreate(lignes, {
        transaction: t,
        individualHooks: true,
        validate: true,
      });
      return faits.length;
    });

    tracerAction('catalogue.importe', {
      vendeurId,
      lignes: rapport.total,
      crees,
      doublons: rapport.doublons.length,
      erreurs: rapport.erreurs.length,
    });

    return {
      total: rapport.total,
      crees,
      doublons: rapport.doublons,
      erreurs: rapport.erreurs,
      avertissement: rapport.avertissement,
    };
  }
}

module.exports = ImportCatalogueService;
module.exports.MAX_LIGNES = MAX_LIGNES;
module.exports.nombreHumain = nombreHumain;
