const crypto = require('crypto');
const { QueryTypes } = require('sequelize');
const sequelize = require('../../config/db');
const {
  Facture, Commande, LigneCommande, Boutique, Utilisateur,
} = require('../../models');
const r2 = require('../stockage/r2.service');
const { urlLecture } = require('../stockage/upload.service');
const logger = require('../../utils/logger');
const { NotFoundError, ForbiddenError } = require('../../errors/AppError');

/**
 * Le moteur de rendu est chargé à la première facture, pas au démarrage.
 *
 * Deux raisons, et la seconde est la vraie :
 *   - pdfkit tire fontkit et quelques mégaoctets de tables de polices, pour un
 *     module qui ne sert qu'au moment où une commande est payée ;
 *   - fontkit est un module ESM. Jest, qui charge ce fichier en CommonJS par
 *     la chaîne commande.service → facture.service, ne sait pas le lire sous
 *     Node 22 : un `require` en tête de fichier faisait échouer AU CHARGEMENT
 *     vingt-cinq suites de tests qui ne facturent rien du tout.
 *
 * Même motif que le renvoi d'`uuid` dans jest.config.js, résolu ici sans shim.
 */
const rendre = (...args) => require('./facture.render').rendre(...args);

const BASE_PUBLIQUE = () => String(process.env.VITRINE_BASE_URL || 'https://saambiz.com')
  .replace(/\/+$/, '');

/** Durée de vie d'un lien de téléchargement. Dix minutes : le temps d'ouvrir
 *  le PDF, pas celui de le faire circuler. */
const DUREE_LIEN = 600;

// ─────────────────────────────────────────────────────────────────────────────
//  Numérotation
// ─────────────────────────────────────────────────────────────────────────────

/** « Chez Awa Couture » → « CHEZ-AWA ». Deux mots suffisent à reconnaître la
 *  boutique sans allonger un numéro qu'on recopie à la main. */
function trigramme(boutique) {
  const base = String(boutique?.slug || boutique?.nom || 'boutique')
    // NFD sépare « é » en « e » + accent ; on retire ensuite les accents.
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return base.split('-').filter(Boolean).slice(0, 2).join('-').slice(0, 20) || 'BOUTIQUE';
}

/**
 * Alloue le prochain numéro de la boutique pour l'année en cours.
 *
 * ── POURQUOI UN SEUL ORDRE SQL ──
 *
 * `SELECT … puis UPDATE` laisserait deux paiements simultanés lire le même
 * compteur et réclamer le même numéro ; l'unicité de `facture.numero` en
 * ferait échouer un, c'est-à-dire qu'elle ferait échouer un encaissement.
 *
 * `INSERT … ON CONFLICT DO UPDATE` fait l'incrément et la lecture en une
 * instruction : Postgres verrouille la ligne du compteur, le second paiement
 * attend le premier, puis lit la valeur à jour. Et comme tout se passe dans la
 * transaction du paiement, une transaction annulée rend son numéro — la suite
 * reste donc sans trou, ce qu'un contrôle regarde en premier.
 *
 * @returns {Promise<string>} « FAC-CHEZ-AWA-2026-0042 »
 */
async function allouerNumero(boutique, prefixe, transaction) {
  const annee = new Date().getUTCFullYear();
  const [ligne] = await sequelize.query(
    `INSERT INTO compteur_facture (vendeur_id, annee, dernier)
          VALUES (:vendeurId, :annee, 1)
     ON CONFLICT (vendeur_id, annee)
       DO UPDATE SET dernier = compteur_facture.dernier + 1
       RETURNING dernier`,
    {
      replacements: { vendeurId: boutique.vendeurId, annee },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const rang = String(ligne.dernier).padStart(4, '0');
  return `${prefixe}-${trigramme(boutique)}-${annee}-${rang}`;
}

// ─────────────────────────────────────────────────────────────────────────────
//  L'instantané
// ─────────────────────────────────────────────────────────────────────────────

const nombre = (v) => Math.round(Number(v) || 0);
const texte = (v) => {
  const s = String(v ?? '').trim();
  return s || null;
};

/**
 * Tout ce qu'il faut pour reconstruire le PDF, et rien qui doive être relu
 * ailleurs : le document ne changera plus, même si le produit est renommé,
 * si la boutique déménage ou si le client supprime son compte.
 */
function construireDonnees({ commande, boutique, vendeur, acheteur, numero, type }) {
  const lignes = (commande.lignes || []).map((l) => ({
    nom: texte(l.nomProduit) || 'Article',
    options: texte(typeof l.options === 'string' ? l.options
      : Object.entries(l.options || {}).map(([k, v]) => `${k} : ${v}`).join(' · ')),
    qte: Number(l.quantite) || 1,
    pu: nombre(l.prixUnitaire),
    montant: nombre(l.sousTotal),
  }));

  const nomClient = texte([commande.clientPrenom, commande.clientNom].filter(Boolean).join(' '))
    || texte([acheteur?.prenom, acheteur?.nom].filter(Boolean).join(' '))
    || 'Client';

  // Le QR mène à la boutique, et nulle part ailleurs.
  //
  // Un lien de suivi serait tentant, mais c'est un jeton au porteur qui expire
  // au bout de quinze jours : imprimé dans un document définitif, il finirait
  // par ne plus rien ouvrir, et entre-temps quiconque voit la facture verrait
  // la commande. L'adresse de la vitrine, elle, ne périme pas, n'ouvre rien de
  // privé, et ramène le client chez le vendeur.
  const qr = boutique?.slug
    ? {
      url: `${BASE_PUBLIQUE()}/b/${boutique.slug}`,
      titre: 'Retrouver la boutique',
      texte: 'Scannez ce code pour revenir sur la boutique en ligne.',
    }
    : null;

  return {
    type,
    numero,
    emiseLe: new Date().toISOString(),
    devise: 'XOF',
    paye: commande.statutPaiement === 'paye',
    modeLivraison: commande.modeLivraison === 'retrait' ? 'Retrait en boutique' : 'Livraison à domicile',
    modePaiement: commande.modePaiement === 'en_ligne' ? 'Paiement en ligne' : 'À la réception',
    qr,
    commande: {
      reference: commande.referenceCommande,
      passeeLe: new Date(commande.createdAt).toISOString(),
    },
    vendeur: {
      boutique: texte(boutique?.nom) || 'Boutique',
      responsable: texte([vendeur?.prenom, vendeur?.nom].filter(Boolean).join(' ')),
      adresse: texte(boutique?.localisation),
      ville: texte(boutique?.ville),
      telephone: texte(boutique?.telephone) || texte(vendeur?.telephone),
      email: texte(vendeur?.email),
      ninea: texte(boutique?.ninea),
      registreCommerce: texte(boutique?.registreCommerce),
      logo: texte(boutique?.logo),
    },
    client: {
      nom: nomClient,
      telephone: texte(commande.numeroTelephone) || texte(commande.clientTelephone)
        || texte(acheteur?.telephone),
      adresse: texte(commande.adresseLivraison),
      ville: null,
      email: texte(commande.clientEmail) || texte(acheteur?.email),
    },
    lignes,
    sousTotal: nombre(commande.montantProduits),
    fraisLivraison: nombre(commande.fraisLivraison),
    remise: 0,
    total: nombre(commande.montantTotal),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Émission
// ─────────────────────────────────────────────────────────────────────────────

class FactureService {
  /**
   * Émet la pièce d'une commande payée. À appeler DANS la transaction du
   * paiement : le numéro et l'encaissement sont validés ou annulés ensemble.
   *
   * Ne rend PAS le PDF — voir `rendreEtStocker`, qui s'exécute après le
   * commit. Rendre ici ferait annuler un encaissement réel parce qu'une
   * écriture de fichier a échoué.
   *
   * Idempotent : une commande déjà facturée rend sa facture, sans en créer une
   * seconde ni consommer un numéro.
   *
   * @returns {Promise<Facture|null>} null si rien ne doit être émis
   */
  static async emettre(commandeId, transaction) {
    const existante = await Facture.findOne({ where: { commandeId }, transaction });
    if (existante) return existante;

    const commande = await Commande.findByPk(commandeId, {
      include: [{ model: LigneCommande, as: 'lignes' }],
      transaction,
    });
    if (!commande) throw new NotFoundError('Commande introuvable');
    if (commande.statutPaiement !== 'paye') return null;

    // Un paiement arrivé APRÈS une annulation est encaissé et remboursé — il
    // n'y a pas de vente à facturer. Émettre ici obligerait à produire aussitôt
    // l'avoir qui l'annule, et les avoirs ne sont pas de cette version. La
    // commande garde son paiement enregistré ; elle n'a simplement pas de
    // pièce, ce qui est la situation exacte.
    if (['annulee', 'rejetee'].includes(commande.statut)) return null;

    const [boutique, vendeur, acheteur] = await Promise.all([
      Boutique.findOne({ where: { vendeurId: commande.vendeurId }, transaction }),
      Utilisateur.findByPk(commande.vendeurId, { transaction }),
      commande.acheteurId
        ? Utilisateur.findByPk(commande.acheteurId, { transaction })
        : Promise.resolve(null),
    ]);

    // Pas de NINEA, pas de facture : un document intitulé « facture » émis par
    // une boutique non immatriculée n'en est pas une. Le reçu, lui, dit
    // exactement ce qu'il est — et le vendeur passe de l'un à l'autre le jour
    // où il renseigne son NINEA, sans que ses pièces passées ne changent.
    const type = boutique?.ninea ? 'facture' : 'recu';
    const numero = await allouerNumero(
      boutique || { vendeurId: commande.vendeurId, nom: 'boutique' },
      type === 'facture' ? 'FAC' : 'REC',
      transaction,
    );

    const donnees = construireDonnees({
      commande, boutique, vendeur, acheteur, numero, type,
    });

    return Facture.create({
      numero,
      commandeId: commande.id,
      vendeurId: commande.vendeurId,
      acheteurId: commande.acheteurId || null,
      emiseLe: donnees.emiseLe,
      montantTotal: donnees.total,
      devise: donnees.devise,
      statut: 'emise',
      fichier: null,
      empreinte: null,
      donnees,
    }, { transaction });
  }

  /**
   * Rend le PDF et le range sur R2. À appeler APRÈS le commit, et sans
   * attendre : un échec ici laisse `fichier` à null, et la première
   * consultation réessaiera (voir `pourCommande`).
   *
   * @returns {Promise<Facture>} la facture, `fichier` renseigné si tout va bien
   */
  static async rendreEtStocker(facture) {
    if (facture.fichier) return facture;

    const donnees = facture.donnees || {};
    const logo = await FactureService._logoBoutique(donnees.vendeur?.logo);
    const pdf = await rendre(donnees, logo);
    const empreinte = crypto.createHash('sha256').update(pdf).digest('hex');

    const annee = new Date(facture.emiseLe).getUTCFullYear();
    const cle = `factures/${facture.vendeurId}/${annee}/${facture.numero}.pdf`;

    if (!r2.priveConfigure()) {
      // Sans espace privé configuré, le PDF n'est pas écrit du tout. Le ranger
      // dans le bucket public donnerait une adresse devinable à une pièce qui
      // porte le nom, le téléphone et l'adresse du client.
      logger.warn('[facture] R2_PRIVATE_BUCKET_NAME absent : PDF non stocké', {
        numero: facture.numero,
      });
      return facture;
    }

    await r2.envoyer(pdf, cle, { prive: true, type: 'application/pdf' });
    facture.fichier = `prive:${cle}`;
    facture.empreinte = empreinte;
    await facture.save();
    return facture;
  }

  /**
   * Le logo de la boutique, en octets, pour l'embarquer dans le PDF.
   *
   * Tolérant par construction : un logo introuvable, trop lourd ou dans un
   * format que pdfkit ne lit pas (SVG, WebP) ne doit pas empêcher d'émettre la
   * pièce — le rendu retombe sur une pastille à l'initiale.
   */
  static async _logoBoutique(valeur) {
    if (!valeur) return null;
    try {
      const url = await urlLecture(valeur, 120);
      if (!url || !/^https?:\/\//.test(url)) return null;
      const reponse = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!reponse.ok) return null;
      const buffer = Buffer.from(await reponse.arrayBuffer());
      // pdfkit ne sait lire que JPEG et PNG. Les signatures valent mieux que
      // l'extension : beaucoup de logos sont servis sans nom de fichier.
      const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
      const png = buffer[0] === 0x89 && buffer[1] === 0x50;
      if (!jpeg && !png) return null;
      if (buffer.length > 3 * 1024 * 1024) return null;
      return buffer;
    } catch (err) {
      logger.warn('[facture] logo de boutique illisible', { message: err.message });
      return null;
    }
  }

  /**
   * La facture d'une commande, telle que l'application doit l'afficher.
   *
   * Rend les métadonnées et un lien signé de dix minutes — jamais les octets :
   * le serveur n'a pas à relayer un fichier que R2 sait servir, et un lien
   * court se partage moins facilement qu'une URL permanente.
   *
   * Répare au passage : si le rendu a échoué au moment du paiement, il a lieu
   * ici, à la première consultation.
   */
  static async pourCommande(commandeId, demandeur) {
    const facture = await Facture.findOne({ where: { commandeId } });
    if (!facture) throw new NotFoundError('Aucune facture pour cette commande.');

    FactureService._verifierAcces(facture, demandeur);

    if (!facture.fichier) {
      await FactureService.rendreEtStocker(facture);
    }

    const url = facture.fichier ? await urlLecture(facture.fichier, DUREE_LIEN) : null;
    return {
      numero: facture.numero,
      type: facture.donnees?.type === 'facture' ? 'facture' : 'recu',
      emiseLe: facture.emiseLe,
      montantTotal: Number(facture.montantTotal),
      devise: facture.devise,
      statut: facture.statut,
      url,
      expireDansSecondes: url ? DUREE_LIEN : null,
    };
  }

  /**
   * Qui a le droit de lire cette pièce.
   *
   * Trois personnes, et c'est tout : l'acheteur qui l'a réglée, le vendeur qui
   * l'a émise, un administrateur. La facture porte le nom, le téléphone et
   * l'adresse du client — elle ne se consulte pas sur simple possession d'un
   * identifiant de commande.
   *
   * `demandeur.accesVitrine` est le cas du client sans compte : la vitrine a
   * déjà vérifié référence ET téléphone avant d'arriver ici (voir
   * `vitrine.service.js`), et porte la commande qu'elle a validée.
   */
  static _verifierAcces(facture, demandeur = {}) {
    if (demandeur.role === 'admin' || demandeur.role === 'superadmin') return;
    if (demandeur.accesVitrine === facture.commandeId) return;
    if (demandeur.id && demandeur.id === facture.vendeurId) return;
    if (demandeur.id && facture.acheteurId && demandeur.id === facture.acheteurId) return;
    throw new ForbiddenError('Cette facture ne vous appartient pas.');
  }

  /**
   * Émission + rendu, tels que les deux chemins de paiement les appellent.
   *
   * L'émission est dans la transaction, le rendu après le commit : le PDF
   * n'est jamais sur le chemin critique d'un encaissement. Un échec de rendu
   * est journalisé et rien de plus — la facture existe, son PDF se fabriquera
   * à la première consultation.
   */
  static async emettreApresPaiement(commandeId, transaction) {
    let facture;
    try {
      facture = await FactureService.emettre(commandeId, transaction);
    } catch (err) {
      // Volontairement non bloquant : une facture manquante se rattrape, un
      // paiement annulé parce que la facturation a échoué, non.
      logger.error('[facture] émission impossible', { commandeId, message: err.message });
      return null;
    }
    if (!facture) return null;

    transaction.afterCommit(() => {
      FactureService.rendreEtStocker(facture).catch((err) => {
        logger.warn('[facture] rendu différé', { numero: facture.numero, message: err.message });
      });
    });
    return facture;
  }
}

module.exports = FactureService;
module.exports.allouerNumero = allouerNumero;
module.exports.construireDonnees = construireDonnees;
module.exports.trigramme = trigramme;
