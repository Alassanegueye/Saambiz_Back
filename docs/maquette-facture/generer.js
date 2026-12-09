/**
 * Maquette de facture SaamBiz, version 2 — deux thèmes.
 *
 *   node facture2.js couleur sortie.pdf
 *   node facture2.js nb      sortie.pdf
 *
 * Rendue avec pdfkit, la bibliothèque proposée dans docs/plan-facturation.md.
 * Données fictives ; seule la mise en forme est à juger.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const sharp = require('sharp');

const THEME = (process.argv[2] || 'couleur').toLowerCase();
const SORTIE = process.argv[3] || `facture-${THEME}.pdf`;
const NB = THEME === 'nb';

// ── Palettes ────────────────────────────────────────────────────────────────
// En couleur : app_color.dart. En noir et blanc : une vraie échelle de gris,
// pas la version couleur désaturée — la hiérarchie passe par la graisse et
// les filets, pas par la teinte.
const C = NB
  ? { encre: '#111111', encreDouce: '#3D3D3D', texte: '#2B2B2B', doux: '#6B6B6B',
      accent: '#111111', accentTexte: '#FFFFFF', surface: '#F4F4F4', pale: '#EDEDED',
      ligne: '#D8D8D8', filetFin: '#E6E6E6', blanc: '#FFFFFF',
      sur: '#111111', surFond: '#EDEDED', bandeauTexteDoux: '#B8B8B8' }
  : { encre: '#01154B', encreDouce: '#2B4A9C', texte: '#2E3A55', doux: '#66708A',
      accent: '#FBB900', accentTexte: '#01154B', surface: '#F5F7FB', pale: '#EDF1FA',
      ligne: '#DAE0EA', filetFin: '#E8ECF3', blanc: '#FFFFFF',
      sur: '#12805C', surFond: '#E2F5EC', bandeauTexteDoux: '#95A4CE' };

// ── Ressources ──────────────────────────────────────────────────────────────
const MOBILE = '/Users/mac/Desktop/Saambiz_Mobile';
const POLICES = path.join(MOBILE, 'assets/fonts');
const LOGO_CLAIR = path.join(MOBILE, 'design/sources-illustrations/logo_clair.png');
const LOGO_BOUTIQUE = path.join(MOBILE, 'test_apercu/images/logo_bissap_house.png');

// ── Données d'exemple ───────────────────────────────────────────────────────
const f = {
  numero: 'FAC-BISSAPHOUSE-2026-0042',
  emiseLe: '25 novembre 2026',
  commande: 'CMD-2026-ZWFWCH',
  commandeeLe: '25 nov. 2026, 14 h 08',
  paye: true,
  modePaiement: 'À la livraison',
  modeLivraison: 'Livraison',
  suivi: 'https://saambiz.com/suivi/CMD-2026-ZWFWCH',
  vendeur: {
    boutique: 'Bissap House',
    responsable: 'Aminata THIAM',
    adresse: 'Sacré Cœur 3, lot 42',
    ville: 'Dakar, Sénégal',
    telephone: '+221 77 123 45 67',
    email: 'contact@bissaphouse.sn',
    ninea: null,
  },
  client: {
    nom: 'Fatou NDIAYE',
    telephone: '+221 78 428 55 68',
    adresse: 'Rufisque HLM, villa 214',
    ville: 'Rufisque, Sénégal',
    email: 'fatou.ndiaye@example.sn',
  },
  lignes: [
    { nom: 'Fondant au chocolat', opt: 'sans sucre ajouté', pu: 2500, qte: 2 },
    { nom: 'Mille-feuille vanille', opt: null, pu: 1500, qte: 3 },
    { nom: 'Jus de bissap 1 L', opt: 'peu sucré · sans glace', pu: 1000, qte: 2 },
    { nom: 'Coffret dégustation', opt: '6 pièces assorties', pu: 4500, qte: 1 },
  ],
  fraisLivraison: 1000,
  remise: 500,
  enLettres: 'seize mille cinq cents francs CFA',
};

const sousTotal = f.lignes.reduce((s, l) => s + l.pu * l.qte, 0);
const total = sousTotal + f.fraisLivraison - f.remise;
const fcfa = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FCFA`;

// ── Mise en page ────────────────────────────────────────────────────────────
const M = 46;
const doc = new PDFDocument({ size: 'A4', margin: M, autoFirstPage: false });
const L = 595.28, HT = 841.89, U = L - M * 2;

doc.addPage({ size: 'A4', margin: M });
doc.page.margins.bottom = 0; // sinon pdfkit ouvre une page pour le pied
doc.pipe(fs.createWriteStream(SORTIE));

for (const [k, v] of Object.entries({
  n: 'Regular', m: 'Medium', d: 'SemiBold', g: 'Bold', x: 'ExtraBold',
})) doc.registerFont(k, path.join(POLICES, `PlusJakartaSans-${v}.ttf`));

/** Intitulé de bloc : petites capitales espacées, le vocabulaire des beaux documents. */
function label(t, x, y, couleur = C.doux, taille = 7.5) {
  doc.font('g').fontSize(taille).fillColor(couleur)
     .text(t.toUpperCase(), x, y, { characterSpacing: 1.1 });
}

async function dessiner() {
  // ── Images, préparées d'abord (le thème NB les désature) ──────────────────
  const prep = async (src, largeur) => {
    let img = sharp(src).resize({ width: largeur * 3, withoutEnlargement: false });
    if (NB) img = img.grayscale();
    return img.png().toBuffer();
  };
  const logoSaamBiz = await prep(LOGO_CLAIR, 150);
  const logoBoutique = await prep(LOGO_BOUTIQUE, 54);
  const qr = await QRCode.toBuffer(f.suivi, {
    margin: 0, width: 300, errorCorrectionLevel: 'M',
    color: { dark: NB ? '#111111' : '#01154B', light: '#FFFFFF' },
  });

  // ── 1. Bandeau d'en-tête ────────────────────────────────────────────────
  const H = 148;
  doc.rect(0, 0, L, H).fill(C.encre);
  doc.rect(0, H, L, 4).fill(C.accent);

  doc.image(logoSaamBiz, M, 34, { width: 142 });
  doc.font('n').fontSize(8).fillColor(C.bandeauTexteDoux)
     .text('La marketplace mobile du Sénégal', M + 2, 74);

  doc.font('x').fontSize(27).fillColor(C.blanc)
     .text('FACTURE', M, 32, { width: U, align: 'right', characterSpacing: 1 });
  doc.font('d').fontSize(10.5).fillColor(NB ? C.blanc : C.accent)
     .text(f.numero, M, 66, { width: U, align: 'right' });

  // Filet discret, puis la ligne d'identification de la commande.
  doc.moveTo(M, 100).lineTo(M + U, 100).lineWidth(0.7).stroke(C.encreDouce);
  const cel = [
    ['Commande', f.commande],
    ['Passée le', f.commandeeLe],
    ['Émise le', f.emiseLe],
  ];
  cel.forEach(([l, v], i) => {
    const x = M + (U / 3) * i;
    doc.font('n').fontSize(7.5).fillColor(C.bandeauTexteDoux).text(l.toUpperCase(), x, 113, { characterSpacing: 0.9 });
    doc.font('d').fontSize(10).fillColor(C.blanc).text(v, x, 125);
  });

  // ── 2. Émetteur / Client ─────────────────────────────────────────────────
  let y = H + 38;
  const colL = (U - 26) / 2;
  const x2 = M + colL + 26;

  label('Émetteur — le vendeur', M, y);
  label('Facturé à', x2, y);
  y += 18;

  // Logo de la boutique, en pastille arrondie. Sans logo : la pastille porte
  // l'initiale, comme dans l'application.
  doc.save().roundedRect(M, y, 54, 54, 14).clip();
  doc.image(logoBoutique, M, y, { width: 54, height: 54 });
  doc.restore();
  doc.roundedRect(M, y, 54, 54, 14).lineWidth(0.8).stroke(C.ligne);

  const xi = M + 68;
  doc.font('g').fontSize(14).fillColor(C.encre).text(f.vendeur.boutique, xi, y + 2, { width: colL - 68 });
  doc.font('m').fontSize(9.5).fillColor(C.texte).text(f.vendeur.responsable, xi, y + 21, { width: colL - 68 });
  doc.font('n').fontSize(9).fillColor(C.doux)
     .text(`${f.vendeur.adresse} — ${f.vendeur.ville}`, xi, y + 35, { width: colL - 68 });

  doc.font('n').fontSize(9).fillColor(C.doux)
     .text(f.vendeur.telephone, M, y + 64, { width: colL })
     .text(f.vendeur.email, M, y + 77, { width: colL });
  doc.font('n').fontSize(8).fillColor(C.doux)
     .text(f.vendeur.ninea ? `NINEA ${f.vendeur.ninea}` : 'NINEA non renseigné', M, y + 92, { width: colL });

  doc.font('g').fontSize(14).fillColor(C.encre).text(f.client.nom, x2, y + 2, { width: colL });
  doc.font('n').fontSize(9).fillColor(C.texte)
     .text(f.client.telephone, x2, y + 23, { width: colL })
     .text(f.client.adresse, x2, y + 37, { width: colL })
     .text(f.client.ville, x2, y + 51, { width: colL })
     .text(f.client.email, x2, y + 65, { width: colL });

  // ── 3. Bande « réception / paiement / état » ─────────────────────────────
  y += 118;
  doc.roundedRect(M, y, U, 50, 12).fill(C.surface);
  const info = [['Réception', f.modeLivraison], ['Paiement', f.modePaiement]];
  info.forEach(([l, v], i) => {
    const x = M + 20 + i * 165;
    doc.font('g').fontSize(7.5).fillColor(C.doux).text(l.toUpperCase(), x, y + 13, { characterSpacing: 1 });
    doc.font('d').fontSize(10.5).fillColor(C.texte).text(v, x, y + 26);
  });

  const et = f.paye ? 'PAYÉE' : 'À RÉGLER';
  const le = doc.font('g').fontSize(9).widthOfString(et) + 34;
  if (NB) {
    doc.roundedRect(M + U - 20 - le, y + 13, le, 24, 12).lineWidth(1.2).stroke(C.encre);
    doc.font('g').fontSize(9).fillColor(C.encre)
       .text(et, M + U - 20 - le, y + 20, { width: le, align: 'center', characterSpacing: 1 });
  } else {
    doc.roundedRect(M + U - 20 - le, y + 13, le, 24, 12).fill(C.surFond);
    doc.font('g').fontSize(9).fillColor(C.sur)
       .text(et, M + U - 20 - le, y + 20, { width: le, align: 'center', characterSpacing: 1 });
  }

  // ── 4. Tableau ───────────────────────────────────────────────────────────
  y += 72;
  const cQ = 46, cP = 96, cT = 104;
  const cN = U - cQ - cP - cT;
  const xQ = M + cN, xP = xQ + cQ, xT = xP + cP;

  doc.rect(M, y, U, 26).fill(C.encre);
  doc.font('g').fontSize(7.5).fillColor(C.blanc);
  doc.text('DÉSIGNATION', M + 16, y + 9.5, { characterSpacing: 1 });
  doc.text('QTÉ', xQ, y + 9.5, { width: cQ, align: 'center', characterSpacing: 1 });
  doc.text('PRIX UNITAIRE', xP, y + 9.5, { width: cP, align: 'right', characterSpacing: 1 });
  doc.text('MONTANT', xT, y + 9.5, { width: cT - 16, align: 'right', characterSpacing: 1 });
  y += 26;

  f.lignes.forEach((l) => {
    const h = l.opt ? 40 : 30;
    doc.font('d').fontSize(10).fillColor(C.texte).text(l.nom, M + 16, y + 9, { width: cN - 24 });
    if (l.opt) doc.font('n').fontSize(8).fillColor(C.doux).text(l.opt, M + 16, y + 23, { width: cN - 24 });
    doc.font('n').fontSize(10).fillColor(C.texte).text(String(l.qte), xQ, y + 9, { width: cQ, align: 'center' });
    doc.font('n').fontSize(10).fillColor(C.doux).text(fcfa(l.pu), xP, y + 9, { width: cP, align: 'right' });
    doc.font('d').fontSize(10).fillColor(C.texte).text(fcfa(l.pu * l.qte), xT, y + 9, { width: cT - 16, align: 'right' });
    y += h;
    doc.moveTo(M + 16, y).lineTo(M + U - 16, y).lineWidth(0.6).stroke(C.filetFin);
  });

  // ── 5. Totaux, QR et montant en lettres ──────────────────────────────────
  const yBas = y + 22;
  const lgT = 246, xTot = M + U - lgT;

  const lt = (lib, val, yy, doux = true) => {
    doc.font('n').fontSize(9.5).fillColor(C.doux).text(lib, xTot, yy, { width: 140 });
    doc.font(doux ? 'm' : 'd').fontSize(9.5).fillColor(C.texte)
       .text(val, xTot, yy, { width: lgT - 16, align: 'right' });
  };
  lt('Sous-total produits', fcfa(sousTotal), yBas);
  lt('Frais de livraison', fcfa(f.fraisLivraison), yBas + 18);
  lt('Remise', `− ${fcfa(f.remise)}`, yBas + 36);
  doc.moveTo(xTot, yBas + 54).lineTo(M + U - 16, yBas + 54).lineWidth(0.6).stroke(C.ligne);

  const yT = yBas + 64;
  doc.roundedRect(xTot, yT, lgT, 48, 12).fill(NB ? C.encre : C.accent);
  doc.font('g').fontSize(9).fillColor(NB ? C.blanc : C.accentTexte)
     .text('TOTAL À PAYER', xTot + 18, yT + 19, { characterSpacing: 1 });
  doc.font('x').fontSize(16).fillColor(NB ? C.blanc : C.accentTexte)
     .text(fcfa(total), xTot, yT + 15, { width: lgT - 18, align: 'right' });

  // QR à gauche : suivre la commande sans retaper la référence.
  doc.image(qr, M, yBas + 2, { width: 68 });
  doc.font('g').fontSize(7.5).fillColor(C.doux)
     .text('SUIVRE LA COMMANDE', M + 80, yBas + 14, { characterSpacing: 1 });
  doc.font('n').fontSize(8.5).fillColor(C.doux)
     .text('Scannez ce code pour voir l\'avancement en direct.', M + 80, yBas + 26, { width: U - lgT - 100 });
  doc.font('n').fontSize(8.5).fillColor(C.doux)
     .text(`Arrêtée à la somme de ${f.enLettres}.`, M, yBas + 80, { width: U - lgT - 24 });

  // ── 6. Mentions ──────────────────────────────────────────────────────────
  // Le bloc de mentions est ancré au BAS de la page, pas à la suite des
  // totaux : sinon il chevauchait le pied dès qu'une ligne s'ajoutait au
  // tableau. Le vide éventuel se place au-dessus de lui, là où il ne gêne pas.
  const yN = Math.max(yT + 48 + 26, HT - 52 - 26 - 66);
  doc.roundedRect(M, yN, U, 66, 12).fill(C.pale);
  label('À savoir', M + 18, yN + 14, C.doux);
  doc.font('n').fontSize(8.5).fillColor(C.texte).text(
    'La vente est conclue entre le client et la boutique. SaamBiz est la place de marché qui héberge '
    + 'la boutique et transmet la commande ; elle n\'est pas partie au contrat de vente. Document '
    + 'délivré sans TVA : la boutique n\'a pas renseigné de NINEA.',
    M + 18, yN + 29, { width: U - 36, lineGap: 1.6 });

  // ── 7. Pied de page ──────────────────────────────────────────────────────
  const p = HT - 52;
  doc.moveTo(M, p).lineTo(M + U, p).lineWidth(0.6).stroke(C.ligne);
  doc.font('n').fontSize(7.5).fillColor(C.doux)
     .text(`${f.numero}  ·  ${f.commande}  ·  saambiz.com`, M, p + 13);
  doc.font('n').fontSize(7.5).fillColor(C.doux)
     .text('Page 1 / 1', M, p + 13, { width: U, align: 'right' });
  doc.rect(0, HT - 5, L, 5).fill(C.encre);

  doc.end();
}

dessiner().catch((e) => { console.error(e); process.exit(1); });
