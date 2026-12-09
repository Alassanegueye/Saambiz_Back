const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');

/**
 * Rendu du PDF d'une facture.
 *
 * ── FONCTION PURE, ET C'EST LE POINT ──
 *
 * Ce module ne lit aucune table, n'appelle aucun réseau, ne connaît ni
 * Sequelize ni R2. Il reçoit l'instantané (`donnees`) et les octets d'un logo
 * déjà téléchargé, il rend un Buffer. Rien d'autre.
 *
 * Deux conséquences qui valent la contrainte :
 *   - il se teste sans base et sans Internet, donc en intégration continue ;
 *   - le MÊME instantané rend TOUJOURS le même PDF. C'est ce qui permet de
 *     vérifier par empreinte qu'une facture n'a pas bougé, et de la
 *     reconstruire à l'identique si le stockage est perdu.
 *
 * Seules exceptions au « rien d'autre » : les polices et le logo SaamBiz,
 * lus dans `src/assets/facture/`. Ils sont embarqués dans l'image Docker
 * (`COPY . .`), versionnés, et ne changent pas sans commit.
 */

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'facture');

// Palette de l'application — lib/core/theme/app_color.dart côté mobile.
const C = {
  encre: '#01154B',        // kPrimary
  encreDouce: '#2B4A9C',   // kPrimaryMedium
  texte: '#2E3A55',        // kGrayscale80
  doux: '#66708A',         // kGrayscale40
  accent: '#FBB900',       // kSecondary
  surface: '#F5F7FB',      // kSurface
  pale: '#EDF1FA',         // kPrimaryLight
  ligne: '#DAE0EA',        // kGrayscale20
  filet: '#E8ECF3',        // kLine
  blanc: '#FFFFFF',
  succes: '#12805C',       // kSucces
  succesPale: '#E2F5EC',   // kSuccesLight
  attente: '#8A5F00',      // kSecondaryDark
  attentePale: '#FFF5D6',  // kSecondaryLight
  bandeauDoux: '#95A4CE',
};

const POLICES = {
  n: 'PlusJakartaSans-Regular.ttf',
  m: 'PlusJakartaSans-Medium.ttf',
  d: 'PlusJakartaSans-SemiBold.ttf',
  g: 'PlusJakartaSans-Bold.ttf',
  x: 'PlusJakartaSans-ExtraBold.ttf',
};

const A4 = { l: 595.28, h: 841.89 };
const M = 46;
const U = A4.l - M * 2;

// ─────────────────────────────────────────────────────────────────────────────
//  Montant en toutes lettres
//
//  Sur un reçu papier, c'est ce qui empêche de transformer un 1 en 7 au stylo.
//  Écrit ici plutôt qu'ajouté en dépendance : les règles françaises de
//  « quatre-vingts » et de « cent » tiennent en trente lignes, et une
//  bibliothèque de plus dans l'image se justifie mal pour ça.
// ─────────────────────────────────────────────────────────────────────────────
const UNITES = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit',
  'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
const DIZAINES = [, , 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante',
  'quatre-vingt', 'quatre-vingt'];

function sousCent(n) {
  if (n <= 16) return UNITES[n];
  if (n < 20) return `dix-${UNITES[n - 10]}`;
  const d = Math.floor(n / 10);
  const u = n % 10;
  // 70-79 et 90-99 se disent « soixante-dix-neuf », « quatre-vingt-onze » :
  // la dizaine porte déjà un nombre, le reste se compte à partir de dix.
  if (d === 7 || d === 9) {
    // « soixante-et-onze » prend le « et » ; « quatre-vingt-onze » non.
    const liaison = d === 7 && u === 1 ? '-et-' : '-';
    return `${DIZAINES[d]}${liaison}${sousCent(10 + u)}`;
  }
  if (u === 0) return DIZAINES[d] + (d === 8 ? 's' : '');
  // « vingt-et-un » … « soixante-et-un », mais « quatre-vingt-un ».
  if (u === 1 && d !== 8) return `${DIZAINES[d]}-et-un`;
  return `${DIZAINES[d]}-${UNITES[u]}`;
}

function sousMille(n) {
  if (n < 100) return sousCent(n);
  const c = Math.floor(n / 100);
  const r = n % 100;
  const tete = c === 1 ? 'cent' : `${UNITES[c]} cent`;
  if (r === 0) return c === 1 ? 'cent' : `${tete}s`;
  return `${tete} ${sousCent(r)}`;
}

/** « 16500 » → « seize mille cinq cents ». Entiers positifs, jusqu'au milliard. */
function enLettres(montant) {
  const n = Math.round(Math.abs(Number(montant) || 0));
  if (n === 0) return 'zéro';
  const tranches = [
    [1e9, 'milliard'], [1e6, 'million'], [1e3, 'mille'],
  ];
  let reste = n;
  const mots = [];
  for (const [valeur, nom] of tranches) {
    const q = Math.floor(reste / valeur);
    if (q === 0) continue;
    reste -= q * valeur;
    if (nom === 'mille') mots.push(q === 1 ? 'mille' : `${sousMille(q)} mille`);
    else mots.push(`${sousMille(q)} ${nom}${q > 1 ? 's' : ''}`);
  }
  if (reste > 0) mots.push(sousMille(reste));
  return mots.join(' ');
}

// ─────────────────────────────────────────────────────────────────────────────
//  Utilitaires d'affichage
// ─────────────────────────────────────────────────────────────────────────────

/** 16500 → « 16 500 FCFA ».
 *
 *  Le séparateur de milliers est une espace insécable U+00A0, et non la fine
 *  U+202F que la typographie française préfère : Plus Jakarta Sans ne contient
 *  pas cette dernière, et pdfkit la rendait en carré vide — « 45□000 FCFA ».
 *  Insécable quand même, pour qu'un montant ne se coupe jamais en fin de ligne. */
function argent(n, devise = 'XOF') {
  const entier = Math.round(Number(n) || 0);
  const signe = entier < 0 ? '− ' : '';
  const corps = String(Math.abs(entier)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${signe}${corps} ${devise === 'XOF' ? 'FCFA' : devise}`;
}

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet',
  'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** ISO → « 25 novembre 2026 ». Pas de `toLocaleDateString` : il dépend de l'ICU
 *  embarqué dans l'image Node, qui n'est pas le même partout. Un document
 *  comptable ne change pas de langue selon la machine qui l'a produit. */
function dateLongue(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getUTCDate()} ${MOIS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function dateCourte(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mn = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MOIS[d.getUTCMonth()].slice(0, 4)}. ${d.getUTCFullYear()}, ${h} h ${mn}`;
}

/** Teinte stable tirée du nom, pour la pastille à l'initiale. Mêmes bleus que
 *  l'application : une boutique sans logo garde une identité reconnaissable. */
function teinteDepuisNom(nom) {
  const palette = ['#2B4A9C', '#01154B', '#3E5C9A', '#1D3270', '#4A6BB5'];
  let somme = 0;
  for (const c of String(nom || '?')) somme = (somme + c.codePointAt(0)) % 9973;
  return palette[somme % palette.length];
}

// ─────────────────────────────────────────────────────────────────────────────
//  Rendu
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} donnees            instantané, voir `facture.service.js`
 * @param {Buffer|null} logoBoutique  déjà téléchargé, ou null
 * @returns {Promise<Buffer>}         le PDF
 */
async function rendre(donnees, logoBoutique = null) {
  const d = donnees;
  const estFacture = d.type === 'facture';
  const titre = estFacture ? 'FACTURE' : 'REÇU';
  const devise = d.devise || 'XOF';

  // Le QR est facultatif, et son contenu est décidé par le service, pas ici :
  // un PDF est définitif, il ne doit donc porter qu'une adresse qui ne périme
  // pas et qui ne donne accès à rien par elle-même. Voir `facture.service.js`.
  const qr = d.qr && d.qr.url
    ? await QRCode.toBuffer(d.qr.url, {
      margin: 0, width: 300, errorCorrectionLevel: 'M',
      color: { dark: C.encre, light: C.blanc },
    })
    : null;

  // `CreationDate` est prise dans l'instantané, pas à `Date.now()`. Sans cela
  // deux rendus du même instantané donneraient deux fichiers différents, et
  // l'empreinte stockée ne prouverait plus rien : elle changerait à chaque
  // régénération. Avec cela, le PDF est reconstructible à l'octet près.
  const emise = new Date(d.emiseLe);
  const doc = new PDFDocument({
    size: 'A4',
    margin: M,
    autoFirstPage: false,
    // Les pages restent en mémoire jusqu'à `end()`. Nécessaire pour écrire
    // « Page 2 / 3 » : le nombre total n'est connu qu'une fois tout dessiné.
    bufferPages: true,
    info: {
      Title: `${titre} ${d.numero}`,
      Author: d.vendeur.boutique || 'SaamBiz',
      Subject: `Commande ${d.commande.reference}`,
      Creator: 'SaamBiz',
      CreationDate: emise,
      ModDate: emise,
    },
  });
  const morceaux = [];
  doc.on('data', (c) => morceaux.push(c));
  const fini = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(morceaux)));
    doc.on('error', reject);
  });

  for (const [cle, fichier] of Object.entries(POLICES)) {
    doc.registerFont(cle, path.join(ASSETS, fichier));
  }

  const label = (t, x, y, couleur = C.doux, taille = 7.5) => doc
    .font('g').fontSize(taille).fillColor(couleur)
    .text(String(t).toUpperCase(), x, y, { characterSpacing: 1.1 });

  const PIED = A4.h - 52;

  /**
   * Ouvre une page.
   *
   * `margins.bottom = 0` à chaque fois, et pas une seule fois au début :
   * autrement pdfkit juge que le pied de page déborde de la marge basse et
   * ouvre de lui-même une page de plus, vide. Le même oubli sur une page de
   * suite rouvrirait le même problème.
   */
  const ouvrirPage = () => {
    doc.addPage({ size: 'A4', margin: M });
    doc.page.margins.bottom = 0;
  };

  /** Bandeau allégé des pages de suite : on y retrouve le numéro, pas plus. */
  const enTeteSuite = () => {
    const h = 56;
    doc.rect(0, 0, A4.l, h).fill(C.encre);
    doc.rect(0, h, A4.l, 3).fill(C.accent);
    doc.image(path.join(ASSETS, 'saambiz-clair.png'), M, 18, { width: 92 });
    doc.font('d').fontSize(9.5).fillColor(C.accent)
      .text(`${titre} ${d.numero}`, M, 24, { width: U, align: 'right' });
    return h + 3 + 26;
  };

  ouvrirPage();

  // ── 1. Bandeau ────────────────────────────────────────────────────────────
  const H = 148;
  doc.rect(0, 0, A4.l, H).fill(C.encre);
  doc.rect(0, H, A4.l, 4).fill(C.accent);

  doc.image(path.join(ASSETS, 'saambiz-clair.png'), M, 34, { width: 142 });
  doc.font('n').fontSize(8).fillColor(C.bandeauDoux)
    .text('La marketplace mobile du Sénégal', M + 2, 74);

  doc.font('x').fontSize(27).fillColor(C.blanc)
    .text(titre, M, 32, { width: U, align: 'right', characterSpacing: 1 });
  doc.font('d').fontSize(10.5).fillColor(C.accent)
    .text(d.numero, M, 66, { width: U, align: 'right' });

  doc.moveTo(M, 100).lineTo(M + U, 100).lineWidth(0.7).stroke(C.encreDouce);
  [['Commande', d.commande.reference],
    ['Passée le', dateCourte(d.commande.passeeLe)],
    ['Émise le', dateLongue(d.emiseLe)]].forEach(([l, v], i) => {
    const x = M + (U / 3) * i;
    doc.font('n').fontSize(7.5).fillColor(C.bandeauDoux)
      .text(l.toUpperCase(), x, 113, { characterSpacing: 0.9 });
    doc.font('d').fontSize(10).fillColor(C.blanc).text(v, x, 125, { width: U / 3 - 10 });
  });

  // ── 2. Émetteur / client ──────────────────────────────────────────────────
  let y = H + 38;
  const colL = (U - 26) / 2;
  const x2 = M + colL + 26;

  label('Émetteur — le vendeur', M, y);
  label('Facturé à', x2, y);
  y += 18;

  // Logo de la boutique, ou pastille à l'initiale.
  if (logoBoutique) {
    // `fit` et non `width`+`height` : un logo large forcé dans un carré est
    // écrasé, et une boutique ne se reconnaît pas dans son logo déformé. Il est
    // posé à l'échelle, centré, sur un fond clair qui comble ce qui reste.
    doc.save().roundedRect(M, y, 54, 54, 14).clip();
    doc.rect(M, y, 54, 54).fill(C.blanc);
    doc.image(logoBoutique, M + 4, y + 4, {
      fit: [46, 46], align: 'center', valign: 'center',
    });
    doc.restore();
  } else {
    doc.roundedRect(M, y, 54, 54, 14).fill(teinteDepuisNom(d.vendeur.boutique));
    doc.font('x').fontSize(24).fillColor(C.blanc)
      .text(String(d.vendeur.boutique || '?').trim().charAt(0).toUpperCase(),
        M, y + 15, { width: 54, align: 'center' });
  }
  doc.roundedRect(M, y, 54, 54, 14).lineWidth(0.8).stroke(C.ligne);

  const xi = M + 68;
  doc.font('g').fontSize(14).fillColor(C.encre)
    .text(d.vendeur.boutique || '—', xi, y + 2, { width: colL - 68, ellipsis: true, height: 18 });
  if (d.vendeur.responsable) {
    doc.font('m').fontSize(9.5).fillColor(C.texte)
      .text(d.vendeur.responsable, xi, y + 21, { width: colL - 68 });
  }
  const lieuV = [d.vendeur.adresse, d.vendeur.ville].filter(Boolean).join(' — ');
  if (lieuV) {
    doc.font('n').fontSize(9).fillColor(C.doux)
      .text(lieuV, xi, y + 35, { width: colL - 68, height: 20, ellipsis: true });
  }

  let yv = y + 64;
  for (const ligne of [d.vendeur.telephone, d.vendeur.email].filter(Boolean)) {
    doc.font('n').fontSize(9).fillColor(C.doux).text(ligne, M, yv, { width: colL });
    yv += 13;
  }
  const fiscal = [
    d.vendeur.ninea ? `NINEA ${d.vendeur.ninea}` : null,
    d.vendeur.registreCommerce ? `RC ${d.vendeur.registreCommerce}` : null,
  ].filter(Boolean).join('  ·  ');
  doc.font('n').fontSize(8).fillColor(C.doux)
    .text(fiscal || 'NINEA non renseigné', M, yv + 2, { width: colL });

  doc.font('g').fontSize(14).fillColor(C.encre)
    .text(d.client.nom || 'Client', x2, y + 2, { width: colL, ellipsis: true, height: 18 });
  let yc = y + 23;
  for (const ligne of [d.client.telephone, d.client.adresse, d.client.ville, d.client.email]
    .filter(Boolean)) {
    doc.font('n').fontSize(9).fillColor(C.texte).text(ligne, x2, yc, { width: colL });
    yc += 14;
  }

  // ── 3. Réception / paiement / état ────────────────────────────────────────
  y += 118;
  doc.roundedRect(M, y, U, 50, 12).fill(C.surface);
  [['Réception', d.modeLivraison], ['Paiement', d.modePaiement]].forEach(([l, v], i) => {
    const x = M + 20 + i * 165;
    doc.font('g').fontSize(7.5).fillColor(C.doux).text(l.toUpperCase(), x, y + 13, { characterSpacing: 1 });
    doc.font('d').fontSize(10.5).fillColor(C.texte).text(v || '—', x, y + 26, { width: 155 });
  });

  const etat = d.paye ? 'PAYÉE' : 'À RÉGLER';
  const le = doc.font('g').fontSize(9).widthOfString(etat) + 34;
  doc.roundedRect(M + U - 20 - le, y + 13, le, 24, 12)
    .fill(d.paye ? C.succesPale : C.attentePale);
  doc.font('g').fontSize(9).fillColor(d.paye ? C.succes : C.attente)
    .text(etat, M + U - 20 - le, y + 20, { width: le, align: 'center', characterSpacing: 1 });

  // ── 4. Tableau ────────────────────────────────────────────────────────────
  y += 72;
  const cQ = 46, cP = 96, cT = 104;
  const cN = U - cQ - cP - cT;
  const xQ = M + cN, xP = xQ + cQ, xT = xP + cP;

  /** La barre de titres du tableau. Redessinée en haut de chaque page de
   *  suite : une colonne de chiffres sans en-tête ne se lit pas. */
  const enTeteTableau = (yy) => {
    doc.rect(M, yy, U, 26).fill(C.encre);
    doc.font('g').fontSize(7.5).fillColor(C.blanc);
    doc.text('DÉSIGNATION', M + 16, yy + 9.5, { characterSpacing: 1 });
    doc.text('QTÉ', xQ, yy + 9.5, { width: cQ, align: 'center', characterSpacing: 1 });
    doc.text('PRIX UNITAIRE', xP, yy + 9.5, { width: cP, align: 'right', characterSpacing: 1 });
    doc.text('MONTANT', xT, yy + 9.5, { width: cT - 16, align: 'right', characterSpacing: 1 });
    return yy + 26;
  };

  y = enTeteTableau(y);

  // Au-delà, une ligne mordrait sur le pied de page. Une commande de vingt
  // articles passe alors à la page suivante au lieu d'écrire par-dessus.
  const BAS_TABLEAU = PIED - 18;

  for (const l of d.lignes) {
    const h = l.options ? 40 : 30;
    if (y + h > BAS_TABLEAU) {
      ouvrirPage();
      y = enTeteTableau(enTeteSuite());
    }
    doc.font('d').fontSize(10).fillColor(C.texte)
      .text(l.nom, M + 16, y + 9, { width: cN - 24, height: 14, ellipsis: true });
    if (l.options) {
      doc.font('n').fontSize(8).fillColor(C.doux)
        .text(l.options, M + 16, y + 23, { width: cN - 24, height: 12, ellipsis: true });
    }
    doc.font('n').fontSize(10).fillColor(C.texte)
      .text(String(l.qte), xQ, y + 9, { width: cQ, align: 'center' });
    doc.font('n').fontSize(10).fillColor(C.doux)
      .text(argent(l.pu, devise), xP, y + 9, { width: cP, align: 'right' });
    doc.font('d').fontSize(10).fillColor(C.texte)
      .text(argent(l.montant, devise), xT, y + 9, { width: cT - 16, align: 'right' });
    y += h;
    doc.moveTo(M + 16, y).lineTo(M + U - 16, y).lineWidth(0.6).stroke(C.filet);
  }

  // ── 5. Totaux, QR, montant en lettres ─────────────────────────────────────
  //
  // Ce bloc ne se coupe pas : des totaux séparés de leur tableau, ou un
  // « TOTAL PAYÉ » seul en haut d'une page, se lisent mal et se contestent
  // facilement. S'il ne tient pas sous la dernière ligne, il part entier à la
  // page suivante. 242 pt = totaux (118) + mentions (86) + les deux écarts.
  const HAUTEUR_FIN = 22 + 118 + 16 + 86;
  if (y + HAUTEUR_FIN > PIED - 10) {
    ouvrirPage();
    y = enTeteSuite() - 22;
  }

  const yb = y + 22;
  const lgT = 246;
  const xTot = M + U - lgT;

  const lt = (lib, val, yy) => {
    doc.font('n').fontSize(9.5).fillColor(C.doux).text(lib, xTot, yy, { width: 140 });
    doc.font('m').fontSize(9.5).fillColor(C.texte)
      .text(val, xTot, yy, { width: lgT - 16, align: 'right' });
  };
  let yl = yb;
  lt('Sous-total produits', argent(d.sousTotal, devise), yl); yl += 18;
  if (Number(d.fraisLivraison) > 0) { lt('Frais de livraison', argent(d.fraisLivraison, devise), yl); yl += 18; }
  if (Number(d.remise) > 0) { lt('Remise', argent(-d.remise, devise), yl); yl += 18; }
  doc.moveTo(xTot, yl).lineTo(M + U - 16, yl).lineWidth(0.6).stroke(C.ligne);

  const yT = yl + 10;
  doc.roundedRect(xTot, yT, lgT, 48, 12).fill(C.accent);
  doc.font('g').fontSize(9).fillColor(C.encre)
    .text(d.paye ? 'TOTAL PAYÉ' : 'TOTAL À PAYER', xTot + 18, yT + 19, { characterSpacing: 1 });
  doc.font('x').fontSize(16).fillColor(C.encre)
    .text(argent(d.total, devise), xTot, yT + 15, { width: lgT - 18, align: 'right' });

  if (qr) {
    doc.image(qr, M, yb + 2, { width: 68 });
    doc.font('g').fontSize(7.5).fillColor(C.doux)
      .text(String(d.qr.titre || '').toUpperCase(), M + 80, yb + 14, { characterSpacing: 1 });
    doc.font('n').fontSize(8.5).fillColor(C.doux)
      .text(d.qr.texte || '', M + 80, yb + 26, { width: U - lgT - 100 });
  }
  // Sous le QR quand il y en a un, sinon à sa place : sans ce décalage, une
  // facture sans QR laisserait un blanc de 80 pt au milieu du document.
  doc.font('n').fontSize(8.5).fillColor(C.doux)
    .text(`Arrêtée à la somme de ${enLettres(d.total)} francs CFA.`,
      M, qr ? yb + 80 : yb + 2, { width: U - lgT - 24 });

  // ── 6. Mentions ───────────────────────────────────────────────────────────
  const yN = Math.max(yT + 48 + 26, PIED - 26 - 86);
  doc.roundedRect(M, yN, U, 86, 12).fill(C.pale);
  label('À savoir', M + 18, yN + 15);
  doc.font('n').fontSize(8.5).fillColor(C.texte).text(
    'La vente est conclue entre le client et la boutique. SaamBiz est la place de marché qui '
    + 'héberge la boutique et transmet la commande ; elle n\'est pas partie au contrat de vente. '
    + (estFacture
      ? 'Montants exprimés en francs CFA, toutes taxes comprises le cas échéant.'
      : 'Ce document est un reçu : la boutique n\'a pas renseigné de NINEA, aucune TVA n\'est facturée.'),
    M + 18, yN + 31, { width: U - 36, lineGap: 1.8, height: 48, ellipsis: true },
  );

  // ── 7. Pied, sur toutes les pages ─────────────────────────────────────────
  //
  // Écrit à la fin, et seulement à la fin : « Page 2 / 3 » suppose de savoir
  // combien il y en a, ce que seul le dernier trait dessiné décide.
  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(pages.start + i);
    doc.page.margins.bottom = 0;
    doc.moveTo(M, PIED).lineTo(M + U, PIED).lineWidth(0.6).stroke(C.ligne);
    doc.font('n').fontSize(7.5).fillColor(C.doux)
      .text(`${d.numero}  ·  ${d.commande.reference}  ·  saambiz.com`, M, PIED + 13);
    doc.font('n').fontSize(7.5).fillColor(C.doux)
      .text(`Page ${i + 1} / ${pages.count}`, M, PIED + 13, { width: U, align: 'right' });
    doc.rect(0, A4.h - 5, A4.l, 5).fill(C.encre);
  }

  doc.end();
  return fini;
}

/** Vrai si les ressources nécessaires au rendu sont présentes dans l'image. */
function ressourcesPretes() {
  const requis = [...Object.values(POLICES), 'saambiz-clair.png'];
  return requis.every((f) => fs.existsSync(path.join(ASSETS, f)));
}

module.exports = { rendre, enLettres, argent, dateLongue, ressourcesPretes, ASSETS };
