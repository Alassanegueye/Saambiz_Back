/**
 * Le rendu du PDF d'une facture.
 *
 * ── POURQUOI CES TESTS PASSENT PAR UN PROCESSUS NODE ──
 *
 * pdfkit dépend de fontkit, qui est un module ESM. Jest charge ce projet en
 * CommonJS et, sous Node 22, ne sait pas lire un ESM requis depuis du CJS : un
 * `require('../../src/services/facture/facture.render')` ici ferait échouer la
 * suite AU CHARGEMENT, avant le premier test.
 *
 * Plutôt que d'ajouter une transformation Babel sur node_modules pour un seul
 * fichier, chaque vérification est exécutée par un `node` enfant, qui lit
 * l'ESM nativement. Le coût est d'environ une seconde par cas ; en échange, ce
 * qui est testé est EXACTEMENT ce qui tournera en production, sans
 * transpilation intermédiaire.
 */

const { execFileSync } = require('child_process');
const path = require('path');

const RACINE = path.join(__dirname, '..', '..');
const MODULE = path.join(RACINE, 'src', 'services', 'facture', 'facture.render.js');

/** Exécute `code` dans un node enfant ; `rendre` et `donnees` y sont fournis. */
function dansNode(code) {
  const programme = `
    const { rendre, enLettres, argent, ressourcesPretes } = require(${JSON.stringify(MODULE)});
    const crypto = require('crypto');
    const donnees = ${JSON.stringify(donneesExemple())};
    const compterPages = (pdf) =>
      (pdf.toString('latin1').match(/\\/Type\\s*\\/Page[^s]/g) || []).length;
    const empreinte = (pdf) => crypto.createHash('sha256').update(pdf).digest('hex');
    (async () => {
      const resultat = await (async () => { ${code} })();
      process.stdout.write(JSON.stringify(resultat));
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const sortie = execFileSync(process.execPath, ['-e', programme], {
    cwd: RACINE,
    encoding: 'utf8',
    timeout: 30000,
  });
  return JSON.parse(sortie);
}

function donneesExemple() {
  return {
    type: 'facture',
    numero: 'FAC-CHEZ-AWA-2026-0042',
    emiseLe: '2026-12-09T14:32:00.000Z',
    devise: 'XOF',
    paye: true,
    modeLivraison: 'Livraison à domicile',
    modePaiement: 'Paiement en ligne',
    qr: { url: 'https://saambiz.com/b/chez-awa', titre: 'Retrouver la boutique', texte: 'Scannez.' },
    commande: { reference: 'CMD-B1BX-GZVM-Z4YD', passeeLe: '2026-12-07T09:14:00.000Z' },
    vendeur: {
      boutique: 'Chez Awa Couture',
      responsable: 'Awa DIOP',
      adresse: 'Rue 10 x Avenue Bourguiba',
      ville: 'Dakar',
      telephone: '+221 77 123 45 67',
      email: 'chezawa@exemple.sn',
      ninea: '0054789123',
      registreCommerce: 'SN-DKR-2024-A-1234',
    },
    client: {
      nom: 'Moussa NDIAYE',
      telephone: '+221 70 987 65 43',
      adresse: 'Cité Keur Gorgui, villa 12',
      ville: 'Dakar',
      email: null,
    },
    lignes: [
      { nom: 'Ensemble bazin riche', options: 'Taille L · Bleu nuit', qte: 1, pu: 45000, montant: 45000 },
      { nom: 'Foulard en wax', options: null, qte: 2, pu: 3500, montant: 7000 },
    ],
    sousTotal: 52000,
    fraisLivraison: 2000,
    remise: 0,
    total: 54000,
  };
}

describe('Les ressources du rendu', () => {
  test('polices et logo sont présents dans l\'arborescence livrée', () => {
    // Elles vivent sous `src/`, et pas sous `docs/`, que .dockerignore exclut :
    // une image qui part sans ses polices rend un PDF vide en production.
    const presentes = dansNode('return ressourcesPretes();');
    expect(presentes).toBe(true);
  });
});

describe('Le PDF produit', () => {
  test('est un PDF d\'une seule page pour une commande courte', () => {
    const r = dansNode(`
      const pdf = await rendre(donnees, null);
      return { entete: pdf.slice(0, 5).toString(), pages: compterPages(pdf), taille: pdf.length };
    `);
    expect(r.entete).toBe('%PDF-');
    expect(r.pages).toBe(1);
    expect(r.taille).toBeGreaterThan(10000);
  });

  test('pagine au lieu d\'écrire par-dessus le pied de page', () => {
    // Vingt-quatre articles ne tiennent pas sur une page. Sans pagination, le
    // tableau se dessinait par-dessus les mentions et le pied : illisible, et
    // contestable par le client comme par le vendeur.
    const r = dansNode(`
      const lignes = Array.from({ length: 24 }, (_, i) => ({
        nom: 'Article ' + (i + 1), options: i % 3 === 0 ? 'Variante' : null,
        qte: 1, pu: 2500, montant: 2500,
      }));
      const pdf = await rendre({ ...donnees, lignes, sousTotal: 60000, total: 62000 }, null);
      return { pages: compterPages(pdf) };
    `);
    expect(r.pages).toBeGreaterThan(1);
  });

  test('rend deux fois le même fichier pour le même instantané', () => {
    // C'est ce qui rend l'empreinte stockée utile : si le rendu variait d'un
    // appel à l'autre (ne serait-ce que par sa date de création interne),
    // l'empreinte ne prouverait rien et une facture perdue ne pourrait pas
    // être reconstruite à l'identique.
    const r = dansNode(`
      const a = empreinte(await rendre(donnees, null));
      const b = empreinte(await rendre(donnees, null));
      return { a, b };
    `);
    expect(r.a).toBe(r.b);
  });

  test('un instantané différent donne un fichier différent', () => {
    const r = dansNode(`
      const a = empreinte(await rendre(donnees, null));
      const b = empreinte(await rendre({ ...donnees, total: 54500 }, null));
      return { a, b };
    `);
    expect(r.a).not.toBe(r.b);
  });

  test('s\'intitule « REÇU » sans NINEA, « FACTURE » avec', () => {
    // Le titre du document PDF — celui que montre le lecteur et qui sert de
    // nom au fichier enregistré — doit dire ce que la pièce est. Une boutique
    // non immatriculée n'émet pas de facture, et le document ne doit pas
    // prétendre le contraire.
    //
    // pdfkit écrit ce titre en UTF-16BE entre parenthèses ; d'où le retrait
    // des octets nuls avant de le lire. Le reste de la page est compressé,
    // donc seul ce champ est lisible ici — et c'est bien lui qu'on vise.
    const r = dansNode(`
      const titre = (pdf) => {
        const t = pdf.toString('latin1');
        const ref = t.match(/\\/Title (\\d+) 0 R/);
        if (!ref) return '';
        const obj = t.match(new RegExp(ref[1] + ' 0 obj\\\\s*\\\\(([^)]*)\\\\)'));
        // Les titres sans accent sont écrits en ASCII, les autres en UTF-16BE
        // précédé de sa marque d'ordre : on retire les octets nuls et la
        // marque, et il reste le texte dans les deux cas.
        return obj ? obj[1].replace(/\\u0000/g, '').replace(/^\\u00fe\\u00ff/, '') : '';
      };
      const recu = await rendre({
        ...donnees, type: 'recu',
        vendeur: { ...donnees.vendeur, ninea: null, registreCommerce: null },
      }, null);
      const facture = await rendre(donnees, null);
      return { recu: titre(recu), facture: titre(facture) };
    `);
    expect(r.recu).toContain('REÇU');
    expect(r.recu).not.toContain('FACTURE');
    expect(r.facture).toContain('FACTURE');
  });

  test('se rend sans QR comme avec', () => {
    const r = dansNode(`
      const pdf = await rendre({ ...donnees, qr: null }, null);
      return { entete: pdf.slice(0, 5).toString(), pages: compterPages(pdf) };
    `);
    expect(r.entete).toBe('%PDF-');
    expect(r.pages).toBe(1);
  });
});

describe('Le montant en toutes lettres', () => {
  // Sur un reçu papier, la somme écrite est ce qui empêche de transformer un
  // 1 en 7 au stylo. Les pièges sont français : « quatre-vingts » prend un s,
  // « quatre-vingt-un » non ; « soixante-et-onze » prend le « et »,
  // « quatre-vingt-onze » non ; « cent » s'accorde sauf devant un nombre.
  const cas = [
    [0, 'zéro'], [1, 'un'], [16, 'seize'], [17, 'dix-sept'],
    [20, 'vingt'], [21, 'vingt-et-un'], [31, 'trente-et-un'],
    [70, 'soixante-dix'], [71, 'soixante-et-onze'], [72, 'soixante-douze'],
    [79, 'soixante-dix-neuf'], [80, 'quatre-vingts'], [81, 'quatre-vingt-un'],
    [90, 'quatre-vingt-dix'], [91, 'quatre-vingt-onze'], [99, 'quatre-vingt-dix-neuf'],
    [100, 'cent'], [180, 'cent quatre-vingts'], [200, 'deux cents'], [201, 'deux cent un'],
    [1000, 'mille'], [2000, 'deux mille'], [16500, 'seize mille cinq cents'],
    [71500, 'soixante-et-onze mille cinq cents'],
    [1000000, 'un million'], [2000000, 'deux millions'],
  ];

  test('écrit chaque nombre comme le français l\'exige', () => {
    const rendus = dansNode(
      `return ${JSON.stringify(cas.map(([n]) => n))}.map((n) => enLettres(n));`,
    );
    expect(rendus).toEqual(cas.map(([, mot]) => mot));
  });
});

describe('Le formatage des montants', () => {
  test('groupe les milliers sans jamais couper un montant', () => {
    const r = dansNode("return { a: argent(16500), b: argent(0), c: argent(-1500) };");
    // Espace insécable U+00A0, et non la fine U+202F : la police embarquée ne
    // contient pas la seconde, qui se rendait en carré vide dans le PDF.
    expect(r.a).toBe('16 500 FCFA');
    expect(r.b).toBe('0 FCFA');
    expect(r.c).toContain('1 500 FCFA');
  });
});
