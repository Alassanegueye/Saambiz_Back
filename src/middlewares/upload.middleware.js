const multer = require('multer');
const { uploadConfig } = require('../config/security');
const { BadRequestError } = require('../errors/AppError');

// ──────────────────────────────────────────────────────────────────────────────
// Vérification des magic bytes réels (pas du Content-Type client)
// ──────────────────────────────────────────────────────────────────────────────
function detectMimeFromBuffer(buffer) {
  if (!buffer || buffer.length < 4) return null;

  // PNG : 89 50 4E 47 0D 0A 1A 0A
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
    return 'image/png';
  }
  // JPEG : FF D8 FF
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
    return 'image/jpeg';
  }
  // PDF : %PDF (25 50 44 46)
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return 'application/pdf';
  }
  return null;
}

// Filtre Multer — premier contrôle sur le Content-Type déclaré
// « application/octet-stream » est accepté ici : c'est ce qu'envoient par
// défaut les applications mobiles (Dio). Le vrai type est de toute façon
// contrôlé sur le contenu par `verifyMagicBytes`. Un refus est une erreur
// 400 lisible, et non plus une erreur 500 « Erreur serveur interne ».
const fileFilter = (req, file, cb) => {
  if (uploadConfig.allowedMimeTypes.includes(file.mimetype) || file.mimetype === 'application/octet-stream') {
    cb(null, true);
  } else {
    cb(new BadRequestError('Format de fichier non accepté : envoyez une photo JPEG ou PNG.'), false);
  }
};

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: { fileSize: uploadConfig.maxFileSize },
  fileFilter,
});

// ──────────────────────────────────────────────────────────────────────────────
// Middleware de vérification des magic bytes — à chaîner après upload.single/fields
// Vérifie chaque fichier uploadé contre son contenu réel
// ──────────────────────────────────────────────────────────────────────────────
upload.verifyMagicBytes = (req, res, next) => {
  const files = req.files
    ? (Array.isArray(req.files) ? req.files : Object.values(req.files).flat())
    : (req.file ? [req.file] : []);

  for (const file of files) {
    const realMime = detectMimeFromBuffer(file.buffer);
    if (!realMime || !uploadConfig.allowedMimeTypes.includes(realMime)) {
      return res.status(400).json({
        success: false,
        message: 'Format de photo non accepté : envoyez une image JPEG ou PNG.',
      });
    }
    // Corriger le mimetype avec la valeur réelle
    file.mimetype = realMime;
  }
  next();
};

// ──────────────────────────────────────────────────────────────────────────────
//  VIDÉO — un transport à part, avec son plafond et ses signatures
//
//  Rien de tout ceci ne touche aux routes existantes : les photos gardent
//  leurs 5 Mo et leur liste de trois types. Une vidéo passe par
//  `upload.video.single('video')` puis `upload.verifierOctetsVideo`, et par
//  elles seules.
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Le type réel d'une vidéo, lu dans ses premiers octets.
 *
 * MP4 et MOV sont tous deux du ISO-BMFF : une suite de « boîtes », chacune
 * précédée de sa taille sur quatre octets, puis de son nom sur quatre autres.
 * La première est presque toujours `ftyp` — d'où la lecture à l'OFFSET 4 et
 * non au début du fichier, qui ne contient qu'une longueur.
 *
 * Les QuickTime plus anciens, eux, ouvrent directement sur `moov`, `mdat`,
 * `wide`, `free` ou `skip` : un iPhone en produit encore, et les refuser
 * donnerait au vendeur un « format non accepté » sur une vidéo parfaitement
 * lisible.
 */
const BOITES_VIDEO = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'];

function detectVideoMimeFromBuffer(buffer) {
  if (!buffer || buffer.length < 12) return null;

  // WebM / Matroska : en-tête EBML, lui, au tout début.
  if (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) {
    return 'video/webm';
  }

  const boite = buffer.toString('ascii', 4, 8);
  if (!BOITES_VIDEO.includes(boite)) return null;
  if (boite !== 'ftyp') return 'video/quicktime';

  // La « marque » qui suit dit la famille : `qt  ` pour QuickTime, tout le
  // reste (isom, mp42, M4V , 3gp…) se joue comme du MP4.
  const marque = buffer.toString('ascii', 8, 12);
  return marque.startsWith('qt') ? 'video/quicktime' : 'video/mp4';
}

const videoFileFilter = (req, file, cb) => {
  // Même tolérance que pour les photos : Dio envoie « application/octet-stream »
  // par défaut depuis le téléphone. Le contenu est contrôlé juste après.
  if (uploadConfig.allowedVideoMimeTypes.includes(file.mimetype)
    || file.mimetype === 'application/octet-stream') {
    cb(null, true);
  } else {
    cb(new BadRequestError('Format de vidéo non accepté : envoyez un fichier MP4.'), false);
  }
};

upload.video = multer({
  storage,
  limits: { fileSize: uploadConfig.maxVideoSize },
  fileFilter: videoFileFilter,
});

upload.verifierOctetsVideo = (req, res, next) => {
  const fichiers = req.file ? [req.file] : [];
  for (const fichier of fichiers) {
    const type = detectVideoMimeFromBuffer(fichier.buffer);
    if (!type) {
      return res.status(400).json({
        success: false,
        message: 'Ce fichier n’est pas une vidéo lisible. Envoyez un MP4.',
      });
    }
    fichier.mimetype = type;
  }
  next();
};

// Exporté pour les tests : c'est la seule barrière entre « un fichier nommé
// .mp4 » et « une vidéo », et elle mérite d'être figée.
upload.detectVideoMimeFromBuffer = detectVideoMimeFromBuffer;

// ════════════════════════════════════════════════════════════════════════
//  LE TUYAU DES FICHIERS TABLEURS (import du catalogue)
// ════════════════════════════════════════════════════════════════════════
//
// ── POURQUOI UN TROISIÈME TUYAU, ET NON LE PREMIER ──
//
// `upload.single` plafonne à 5 Mo et contrôle les signatures JPEG/PNG/PDF.
// Un CSV n'a PAS de signature : c'est du texte, n'importe quel texte. Le
// faire passer par `verifyMagicBytes` le refuserait toujours ; retirer ce
// contrôle pour l'accepter ouvrirait la porte des photos à n'importe quoi.
//
// ── CE QUI REMPLACE LA SIGNATURE ──
//
// Rien, côté middleware — et c'est volontaire. Un CSV ne se reconnaît qu'en
// le lisant, donc c'est l'analyseur (`importCatalogue.service`) qui refuse ce
// qui n'a pas les colonnes attendues. Le middleware ne garde que ce qu'il
// peut garder honnêtement : la TAILLE, seule défense qui compte ici, puisque
// le contenu finit de toute façon en mémoire.
//
// Un mégaoctet : à peu près dix mille lignes de catalogue. Au-delà, ce n'est
// plus un import de boutique, et le nombre de lignes est de toute façon
// plafonné plus loin.
const MAX_TABLEUR = 1024 * 1024;

const TYPES_TABLEUR = [
  'text/csv',
  'text/plain',
  'application/csv',
  'application/vnd.ms-excel', // ce que Windows attache à un .csv
  // Le téléphone envoie souvent ceci faute de mieux ; le contenu décide.
  'application/octet-stream',
];

upload.tableur = multer({
  storage,
  limits: { fileSize: MAX_TABLEUR },
  fileFilter: (req, file, cb) => {
    const nom = String(file.originalname || '').toLowerCase();
    // Le nom ET le type : un `.xlsx` annoncé « text/csv » n'est pas lisible
    // par un analyseur de CSV, et le vendeur doit l'apprendre tout de suite
    // plutôt qu'au milieu d'un rapport d'erreurs incompréhensible.
    if (nom.endsWith('.xlsx') || nom.endsWith('.xls')) {
      return cb(new BadRequestError(
        'Les fichiers Excel ne sont pas acceptés. Depuis Excel, choisissez '
        + '« Enregistrer sous » puis le format CSV.',
      ), false);
    }
    if (TYPES_TABLEUR.includes(file.mimetype) || nom.endsWith('.csv')) {
      return cb(null, true);
    }
    return cb(new BadRequestError(
      'Envoyez un fichier CSV (.csv).',
    ), false);
  },
});

upload.MAX_TABLEUR = MAX_TABLEUR;

module.exports = upload;
