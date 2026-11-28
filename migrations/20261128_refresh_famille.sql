-- Famille d'un jeton de rafraîchissement : la chaîne de rotations issue d'une
-- même connexion. Une connexion ouvre une famille, chaque rotation reste
-- dedans.
--
-- À quoi ça sert : un jeton déjà consommé qui revient veut dire qu'une COPIE
-- circule. Le refuser ne suffit pas — le voleur garde sa propre session. Il
-- faut révoquer toute la chaîne. Sans cette colonne, le seul moyen était de
-- révoquer TOUTES les sessions du compte, donc de déconnecter aussi les
-- appareils qui n'ont rien à voir.
ALTER TABLE refresh_token ADD COLUMN IF NOT EXISTS famille UUID;

-- Les lignes déjà en base deviennent chacune sa propre racine : les sessions
-- ouvertes avant ce déploiement ne sont pas coupées, elles forment seulement
-- des familles d'un seul membre jusqu'à leur prochaine rotation.
UPDATE refresh_token SET famille = id WHERE famille IS NULL;

-- Révocation de la famille entière : une seule requête par rejeu détecté.
CREATE INDEX IF NOT EXISTS refresh_token_famille_idx ON refresh_token (famille);
