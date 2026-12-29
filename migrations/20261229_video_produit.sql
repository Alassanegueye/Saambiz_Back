-- La vidéo d'un produit.
--
-- Deux provenances, UNE colonne :
--   - un lien vers YouTube, TikTok, Instagram ou Facebook, collé par le
--     vendeur (beaucoup filment déjà leurs produits pour leurs réseaux) ;
--   - l'adresse d'un fichier choisi dans la galerie du téléphone, rangé dans
--     le bucket public R2 comme les photos, donc en `.mp4`.
--
-- La provenance n'est PAS stockée : elle se relit depuis l'URL
-- (`src/utils/video.js` — extension pour un fichier, domaine pour un lien).
-- Deux colonnes à tenir d'accord finiraient par se contredire, et ce serait
-- l'affichage qui mentirait à l'acheteur.
--
-- 600 caractères : les liens de partage TikTok et Facebook traînent une
-- longue suite de paramètres. Le serveur en retire le pistage avant
-- d'enregistrer, mais la marge coûte zéro et évite une troncature silencieuse.

ALTER TABLE produit
  ADD COLUMN IF NOT EXISTS video_url VARCHAR(600);
