/**
 * Les plafonds et les formats acceptés à l'envoi de fichiers.
 *
 * ── POURQUOI CE FICHIER EXISTE À PART ──
 *
 * Ces réglages vivaient dans `config/security.js`, qui REFUSE de se charger
 * quand les secrets JWT manquent ou que la configuration de production est
 * incomplète — et c'est très bien ainsi pour un module de sécurité. Mais le
 * gestionnaire d'erreurs a besoin des plafonds pour écrire « 25 Mo maximum »
 * plutôt qu'un chiffre en dur, et il doit pouvoir se charger n'importe où,
 * y compris dans un test qui bascule `NODE_ENV` à « production » sans
 * renseigner tout un serveur.
 *
 * D'où ce module, sans effet de bord et sans dépendance. `config/security.js`
 * continue de l'exporter sous le même nom : rien de ce qui l'importait n'a
 * besoin de changer.
 */
const uploadConfig = {
  maxFileSize: 5 * 1024 * 1024,
  allowedMimeTypes: ['application/pdf', 'image/png', 'image/jpeg'],

  /**
   * LA VIDÉO A SON PROPRE PLAFOND, ET C'EST VOLONTAIRE.
   *
   * Relever `maxFileSize` pour laisser passer une vidéo l'aurait relevé pour
   * TOUT : les photos, les pièces d'identité, chaque envoi de l'application.
   * Un seul réglage trop large, et n'importe quel compte peut déposer 25 Mo à
   * chaque requête sur n'importe quelle route. Le plafond vidéo ne vaut donc
   * que pour la route vidéo (`upload.video`, dans upload.middleware.js).
   *
   * 25 Mo = une quinzaine de secondes filmées au téléphone sans compression.
   * L'application limite déjà la DURÉE à la prise ; cette borne est le
   * garde-fou du serveur, pas la règle de l'utilisateur.
   */
  maxVideoSize: (Number(process.env.UPLOAD_VIDEO_MAX_MO) || 25) * 1024 * 1024,
  allowedVideoMimeTypes: ['video/mp4', 'video/quicktime', 'video/webm'],
};

module.exports = { uploadConfig };
