/**
 * La vidéo d'un produit : le lien collé, et le fichier déposé.
 *
 * ── CE QUE CES TESTS PROTÈGENT ──
 *
 * Le danger n'est pas qu'une vidéo ne s'affiche pas. C'est qu'un champ
 * d'adresse libre, présenté à l'acheteur sous le mot « Vidéo » avec la
 * crédibilité de SaamBiz derrière, serve à autre chose qu'à une vidéo : une
 * fausse page de paiement Orange Money, par exemple, collée par un vendeur
 * malveillant ou depuis un compte volé. La liste blanche de plateformes est
 * la seule chose entre les deux, et c'est elle que la moitié de ce fichier
 * met à l'épreuve.
 *
 * L'autre moitié garde la porte des FICHIERS : un `.mp4` n'est qu'un nom, et
 * seuls les premiers octets disent ce qu'il y a dedans.
 */

const { validerLienVideo, provenanceVideo, videoPublique } = require('../../src/utils/video');
const upload = require('../../src/middlewares/upload.middleware');

const { detectVideoMimeFromBuffer } = upload;

/** Un en-tête ISO-BMFF : quatre octets de taille, puis la boîte nommée. */
function entete(boite, marque = 'isom') {
  const buffer = Buffer.alloc(32);
  buffer.writeUInt32BE(32, 0);
  buffer.write(boite, 4, 'ascii');
  buffer.write(marque, 8, 'ascii');
  return buffer;
}

describe('Un lien collé par le vendeur', () => {
  test.each([
    ['https://www.youtube.com/watch?v=abc123', 'youtube'],
    ['https://youtu.be/abc123', 'youtube'],
    ['https://m.youtube.com/watch?v=abc123', 'youtube'],
    ['https://www.tiktok.com/@boutique/video/7312345', 'tiktok'],
    ['https://vm.tiktok.com/ZMabc123/', 'tiktok'],
    ['https://www.instagram.com/reel/Cabc123/', 'instagram'],
    ['https://www.facebook.com/boutique/videos/123', 'facebook'],
    ['https://fb.watch/abc123/', 'facebook'],
  ])('%s est accepté (%s)', (lien, plateforme) => {
    const propre = validerLienVideo(lien);
    expect(propre).toBeTruthy();
    expect(provenanceVideo(propre).nom).toBe(plateforme);
  });

  test('les liens de partage courts comptent autant que les longs', () => {
    // C'est ce que le vendeur obtient en touchant « Partager » dans
    // l'application TikTok ou YouTube. Les refuser reviendrait à lui demander
    // d'aller chercher l'adresse longue sur un ordinateur.
    expect(validerLienVideo('https://youtu.be/x')).toBeTruthy();
    expect(validerLienVideo('https://vt.tiktok.com/x/')).toBeTruthy();
  });
});

describe('Ce qui est refusé, et pourquoi', () => {
  test('UN SITE QUELCONQUE — le cœur de la protection', () => {
    // Le scénario redouté : une fausse page de paiement présentée comme la
    // vidéo du produit.
    expect(() => validerLienVideo('https://orange-money-senegal.co/payer'))
      .toThrow(/YouTube, TikTok, Instagram et Facebook/);
  });

  test('un domaine qui CONTIENT le nom d’une plateforme ne suffit pas', () => {
    // « youtube.com.pirate.sn » finit par `.sn`, pas par `youtube.com` : la
    // comparaison se fait sur la FIN du nom d'hôte, précédée d'un point.
    expect(() => validerLienVideo('https://youtube.com.pirate.sn/video'))
      .toThrow(/YouTube, TikTok/);
    expect(() => validerLienVideo('https://fauxyoutube.com/watch?v=1'))
      .toThrow(/YouTube, TikTok/);
  });

  test('un sous-domaine légitime, lui, passe', () => {
    expect(validerLienVideo('https://www.youtube.com/watch?v=1')).toBeTruthy();
  });

  test('http simple est refusé', () => {
    // Une vidéo en clair dans une page https ferait un avertissement de
    // sécurité sur le site vitrine, et le navigateur refuserait de la jouer.
    expect(() => validerLienVideo('http://www.youtube.com/watch?v=1'))
      .toThrow(/https/);
  });

  test('la page d’accueil d’une plateforme n’est pas une vidéo', () => {
    expect(() => validerLienVideo('https://www.tiktok.com/')).toThrow(/page d’accueil/);
  });

  test('un texte qui n’est pas une adresse', () => {
    expect(() => validerLienVideo('ma super vidéo')).toThrow(/Lien invalide/);
  });

  test('un lien démesuré est écarté avant toute analyse', () => {
    const enorme = `https://www.youtube.com/watch?v=${'a'.repeat(600)}`;
    expect(() => validerLienVideo(enorme)).toThrow(/trop long/);
  });

  test('vide, null et undefined disent « pas de vidéo », pas « erreur »', () => {
    // C'est ainsi que le formulaire retire une vidéo déjà enregistrée.
    expect(validerLienVideo('')).toBeNull();
    expect(validerLienVideo('   ')).toBeNull();
    expect(validerLienVideo(null)).toBeNull();
    expect(validerLienVideo(undefined)).toBeNull();
  });
});

describe('Le pistage est retiré du lien enregistré', () => {
  test('utm_*, fbclid et consorts ne suivent pas l’acheteur', () => {
    const propre = validerLienVideo(
      'https://www.youtube.com/watch?v=abc&utm_source=tiktok&utm_medium=bio&fbclid=XYZ',
    );

    expect(propre).toBe('https://www.youtube.com/watch?v=abc');
  });

  test('le fragment est coupé : il ne désigne jamais la vidéo', () => {
    expect(validerLienVideo('https://youtu.be/abc#t=42')).toBe('https://youtu.be/abc');
  });

  test('ce qui identifie la vidéo est conservé', () => {
    // Retirer `v=` par excès de zèle laisserait un lien qui ne mène nulle part.
    expect(validerLienVideo('https://www.youtube.com/watch?v=abc&list=PL1'))
      .toContain('v=abc');
  });
});

describe('D’où vient une vidéo, relu depuis l’URL', () => {
  test('un fichier que nous hébergeons se reconnaît à son extension', () => {
    const url = 'https://media.saambiz.com/produits/videos/2026/12/17-ab.mp4';

    expect(videoPublique(url)).toEqual({
      url,
      source: 'fichier',
      libelle: 'Vidéo du vendeur',
    });
  });

  test('un lien de réseau social reste un lien, même terminé en .mp4', () => {
    // L'hypothèse de départ — « aucune adresse de réseau social ne finit en
    // .mp4 » — était fausse, et rien n'empêche d'en fabriquer une :
    // `https://www.youtube.com/evil.mp4` passe la liste blanche, son hôte
    // étant bien youtube.com.
    //
    // Jugé sur l'extension, il ressortait en « fichier » : l'application le
    // donnait à son lecteur intégré et la vitrine à une balise `<video>`,
    // qui ne savent jouer que NOS fichiers. Le vendeur voyait un lecteur
    // noir au lieu de voir YouTube s'ouvrir.
    //
    // C'est donc l'hôte qui décide en premier.
    expect(videoPublique('https://youtu.be/abc').source).toBe('youtube');
    expect(videoPublique('https://www.youtube.com/evil.mp4').source).toBe('youtube');
    expect(videoPublique('https://youtu.be/x/piege.mov').source).toBe('youtube');
    expect(videoPublique('https://vt.tiktok.com/a/b.webm').source).toBe('tiktok');
  });

  test('un fichier à nous n’est sur aucun hôte de plateforme', () => {
    // La contrepartie de la règle ci-dessus : passer l'hôte en premier ne
    // retire rien au cas normal, puisque nos fichiers sortent de notre
    // propre hébergeur.
    expect(videoPublique('https://pub-abc.r2.dev/produits/videos/a.mp4').source)
      .toBe('fichier');
  });

  test('une adresse que personne ne reconnaît ne devient pas un bouton', () => {
    // Une valeur écrite à la main en base ne doit pas faire apparaître un
    // « Voir la vidéo » qui mène n'importe où.
    expect(videoPublique('https://ailleurs.example/x')).toBeNull();
    expect(videoPublique(null)).toBeNull();
    expect(videoPublique('')).toBeNull();
  });
});

describe('Le fichier déposé : ce sont les octets qui décident', () => {
  test('un MP4 de téléphone est reconnu', () => {
    expect(detectVideoMimeFromBuffer(entete('ftyp', 'mp42'))).toBe('video/mp4');
    expect(detectVideoMimeFromBuffer(entete('ftyp', 'isom'))).toBe('video/mp4');
  });

  test('un QuickTime d’iPhone aussi, sous ses deux formes', () => {
    // Les plus récents annoncent `ftyp` + marque `qt  ` ; les plus anciens
    // ouvrent directement sur une boîte `moov` ou `mdat`. Refuser ces
    // dernières donnerait « format non accepté » sur une vidéo très lisible.
    expect(detectVideoMimeFromBuffer(entete('ftyp', 'qt  '))).toBe('video/quicktime');
    expect(detectVideoMimeFromBuffer(entete('moov'))).toBe('video/quicktime');
    expect(detectVideoMimeFromBuffer(entete('mdat'))).toBe('video/quicktime');
  });

  test('un WebM est reconnu par son en-tête EBML, au tout début', () => {
    const webm = Buffer.alloc(16);
    webm.writeUInt32BE(0x1A45DFA3, 0);

    expect(detectVideoMimeFromBuffer(webm)).toBe('video/webm');
  });

  test('UNE IMAGE RENOMMÉE EN .MP4 EST REFUSÉE', () => {
    // Le nom du fichier et le type annoncé par le client ne valent rien :
    // seuls les octets comptent.
    const jpeg = Buffer.alloc(32);
    jpeg.writeUInt8(0xFF, 0); jpeg.writeUInt8(0xD8, 1); jpeg.writeUInt8(0xFF, 2);

    expect(detectVideoMimeFromBuffer(jpeg)).toBeNull();
  });

  test('un exécutable, un PDF, un fichier vide : refusés', () => {
    expect(detectVideoMimeFromBuffer(Buffer.from('MZ\x90\x00 programme'))).toBeNull();
    expect(detectVideoMimeFromBuffer(Buffer.from('%PDF-1.7 document'))).toBeNull();
    expect(detectVideoMimeFromBuffer(Buffer.alloc(0))).toBeNull();
    expect(detectVideoMimeFromBuffer(null)).toBeNull();
  });

  test('un fichier trop court pour porter une signature', () => {
    expect(detectVideoMimeFromBuffer(Buffer.alloc(8))).toBeNull();
  });
});

describe('Le transport de la vidéo est séparé de celui des photos', () => {
  test('la vidéo a son propre plafond, nettement plus haut', () => {
    const { uploadConfig } = require('../../src/config/upload');

    // Si ces deux plafonds devenaient égaux, c'est que quelqu'un aurait
    // relevé celui des PHOTOS pour faire passer une vidéo — et toutes les
    // routes de l'application accepteraient alors 25 Mo par requête.
    expect(uploadConfig.maxVideoSize).toBeGreaterThan(uploadConfig.maxFileSize);
    expect(uploadConfig.maxFileSize).toBe(5 * 1024 * 1024);
  });

  test('aucun format vidéo n’a été glissé dans la liste des photos', () => {
    const { uploadConfig } = require('../../src/config/upload');

    expect(uploadConfig.allowedMimeTypes).toEqual(
      ['application/pdf', 'image/png', 'image/jpeg'],
    );
  });

  test('les deux intergiciels existent et sont distincts', () => {
    expect(typeof upload.video.single).toBe('function');
    expect(upload.verifierOctetsVideo).not.toBe(upload.verifyMagicBytes);
  });
});
