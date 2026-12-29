const { BadRequestError } = require('../errors/AppError');

/**
 * La vidéo d'un produit : un lien vers un réseau, ou un fichier déposé ici.
 *
 * ── POURQUOI UNE LISTE BLANCHE, ET PAS « UNE URL » ──
 *
 * Un champ texte libre affiché sur une fiche produit sous le mot « Vidéo »,
 * c'est une porte d'hameçonnage grande ouverte : un vendeur malveillant — ou
 * un compte volé — y colle l'adresse d'une fausse page Orange Money, et
 * l'application la présente elle-même à l'acheteur, avec la crédibilité de
 * SaamBiz derrière. Le lien n'est donc accepté que s'il mène à une plateforme
 * vidéo connue. C'est contraignant, et c'est le but.
 *
 * Le second usage, le fichier déposé depuis la galerie du vendeur, se
 * reconnaît à son extension : nos vidéos sont rangées sur R2 en `.mp4`, et
 * aucune adresse YouTube ou TikTok ne finit ainsi. Une seule colonne en base
 * (`produit.video_url`) suffit donc pour les deux cas : la provenance se
 * relit, elle ne se stocke pas, et ne peut pas se désynchroniser de l'URL.
 */

/** Longueur maximale d'un lien accepté. Au-delà, c'est tout sauf une vidéo. */
const LONGUEUR_MAX = 500;

/**
 * Les plateformes acceptées, et leurs domaines.
 *
 * Les sous-domaines courts comptent : `youtu.be` est le lien de partage de
 * YouTube, `vm.tiktok.com` celui de TikTok depuis l'application. Un vendeur
 * qui touche « Partager » obtient l'un de ceux-là, jamais l'adresse longue.
 */
const PLATEFORMES = [
  {
    nom: 'youtube',
    libelle: 'YouTube',
    hotes: ['youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'youtu.be'],
  },
  {
    nom: 'tiktok',
    libelle: 'TikTok',
    hotes: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  },
  {
    nom: 'instagram',
    libelle: 'Instagram',
    hotes: ['instagram.com'],
  },
  {
    nom: 'facebook',
    libelle: 'Facebook',
    hotes: ['facebook.com', 'fb.watch'],
  },
];

/** Extensions des fichiers que nous hébergeons nous-mêmes. */
const EXTENSIONS_FICHIER = ['.mp4', '.mov', '.webm', '.m4v'];

/**
 * Paramètres de pistage retirés du lien enregistré.
 *
 * Ils n'ajoutent rien à la vidéo et suivent l'acheteur jusque chez le réseau
 * social. `utm_*` est traité à part, par préfixe.
 */
const PISTAGE = ['fbclid', 'gclid', 'igshid', 'si', 'ref_src', 'ref_url'];

/** Le nom d'hôte, sans « www. », ou null si ce n'est pas une URL lisible. */
function hoteDe(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** La plateforme dont relève cet hôte, sous-domaines compris. */
function plateformeDeHote(hote) {
  if (!hote) return null;
  return PLATEFORMES.find((p) => p.hotes.some(
    (h) => hote === h || hote.endsWith(`.${h}`),
  )) || null;
}

/**
 * D'où vient cette vidéo, telle qu'elle est enregistrée.
 *
 * @returns {{ nom: string, libelle: string }|null}
 *   `{ nom: 'fichier' }` pour une vidéo déposée ici, la plateforme pour un
 *   lien, `null` quand l'URL n'est ni l'un ni l'autre (une valeur ancienne ou
 *   écrite à la main en base : l'affichage doit pouvoir s'en passer).
 */
function provenanceVideo(url) {
  if (!url) return null;
  const propre = String(url).trim();

  // L'HÔTE D'ABORD, l'extension ensuite — et l'ordre inverse était un bug.
  //
  // Un lien de plateforme peut parfaitement finir par `.mp4` :
  // `https://www.youtube.com/evil.mp4` passe la liste blanche, puisque son
  // hôte est bien youtube.com. Jugé d'abord sur l'extension, il ressortait
  // en « fichier », donc en « Vidéo du vendeur » : l'application le
  // confiait alors à son lecteur intégré et la vitrine à une balise
  // `<video src>`, qui ne jouent que nos propres fichiers. Résultat, un
  // lecteur noir au lieu d'une ouverture de YouTube.
  //
  // Aucun de NOS fichiers n'est servi depuis un hôte de plateforme : passer
  // l'hôte en premier ne retire donc rien au cas normal.
  const plateforme = plateformeDeHote(hoteDe(propre));
  if (plateforme) return { nom: plateforme.nom, libelle: plateforme.libelle };

  const chemin = (() => {
    try { return new URL(propre).pathname.toLowerCase(); } catch { return ''; }
  })();
  if (EXTENSIONS_FICHIER.some((ext) => chemin.endsWith(ext))) {
    return { nom: 'fichier', libelle: 'Vidéo du vendeur' };
  }
  return null;
}

/**
 * Nettoie et vérifie un lien collé par le vendeur.
 *
 * @param {*} valeur ce que le client a envoyé
 * @returns {string|null} le lien à enregistrer, ou `null` pour « aucune vidéo »
 *   (chaîne vide et `null` disent tous deux « retire la vidéo »)
 * @throws {BadRequestError} message écrit pour le vendeur, pas pour un journal
 */
function validerLienVideo(valeur) {
  if (valeur === null || valeur === undefined) return null;
  const brut = String(valeur).trim();
  if (!brut) return null;

  if (brut.length > LONGUEUR_MAX) {
    throw new BadRequestError('Ce lien est trop long pour être une adresse de vidéo.');
  }

  let url;
  try {
    url = new URL(brut);
  } catch {
    throw new BadRequestError(
      'Lien invalide. Copiez l’adresse de votre vidéo depuis YouTube, TikTok, Instagram ou Facebook.',
    );
  }

  // `https` seul : une vidéo chargée en clair ferait un avertissement de
  // sécurité sur le site vitrine du vendeur, et le navigateur refuserait de
  // la jouer dans une page en https.
  if (url.protocol !== 'https:') {
    throw new BadRequestError('Le lien doit commencer par https://');
  }

  const plateforme = plateformeDeHote(url.hostname.toLowerCase().replace(/^www\./, ''));
  if (!plateforme) {
    throw new BadRequestError(
      'Seuls les liens YouTube, TikTok, Instagram et Facebook sont acceptés.',
    );
  }

  // Un lien de partage sans rien derrière le domaine ne mène à aucune vidéo.
  if (url.pathname === '/' || url.pathname === '') {
    throw new BadRequestError('Ce lien mène à la page d’accueil, pas à une vidéo.');
  }

  for (const cle of [...url.searchParams.keys()]) {
    if (PISTAGE.includes(cle) || cle.startsWith('utm_')) url.searchParams.delete(cle);
  }
  // Le fragment ne sert qu'au navigateur et ne désigne jamais la vidéo.
  url.hash = '';

  return url.toString();
}

/**
 * La vidéo telle que l'application et le site vitrine la reçoivent.
 *
 * `source` vaut `fichier` quand la vidéo se joue directement dans un lecteur,
 * et le nom du réseau (`youtube`, `tiktok`…) quand il faut ouvrir le lien
 * au-dehors — c'est cette distinction, et elle seule, qui décide de ce que
 * l'écran affiche.
 *
 * Une URL que personne ne reconnaît rend `null` : une valeur écrite à la main
 * en base ne doit pas faire apparaître un bouton « Voir la vidéo » qui mène
 * n'importe où.
 */
function videoPublique(url) {
  const provenance = provenanceVideo(url);
  if (!provenance) return null;
  return {
    url: String(url).trim(),
    source: provenance.nom,
    libelle: provenance.libelle,
  };
}

module.exports = {
  validerLienVideo,
  provenanceVideo,
  videoPublique,
  PLATEFORMES,
  EXTENSIONS_FICHIER,
  LONGUEUR_MAX,
};
