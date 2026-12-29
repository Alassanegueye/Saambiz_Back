-- Les stories de boutique : une image ou une vidéo, visible 24 heures.
--
-- ── POURQUOI CE FICHIER EXISTE ALORS QUE `sync()` CRÉE LES TABLES ──
--
-- `bootstrap.js` appelle `sync({ force: false })` AVANT `migrate()`, et
-- `sync` crée bien les tables manquantes. Ce fichier n'est donc pas ce qui
-- fait naître `story` en pratique — il est là pour deux raisons :
--
--  1. LES INDEX COMPOSÉS ci-dessous, qui portent la lecture la plus fréquente
--     de toute la fonctionnalité : « les stories encore vivantes, par
--     boutique ». Le modèle ne déclare que des index simples — le filet de
--     sécurité si ce fichier n'a jamais tourné.
--  2. Une base restaurée, ou montée par un autre chemin que `bootstrap`,
--     retrouve ici la structure exacte, sans dépendre de l'ordre des appels
--     au démarrage.
--
-- Tout est en `IF NOT EXISTS` : le fichier passe sur une base où `sync` a
-- déjà tout créé, comme sur une base vierge.
--
-- ── ATTENTION AUX NOMS DE COLONNES ──
--
-- `story` et `story_vue` ne sont PAS `underscored` : leurs colonnes sont en
-- camelCase, donc entre guillemets en SQL — "boutiqueId", "expireLe",
-- "mediaUrl". C'est la convention de `favori` et `avis`, les modèles les
-- plus proches. Écrire `expire_le` ici ne lèverait aucune erreur visible :
-- Sequelize chercherait "expireLe", ne la trouverait pas, et les stories
-- n'expireraient jamais — ou n'apparaîtraient jamais.

BEGIN;

CREATE TABLE IF NOT EXISTS story (
  id              UUID PRIMARY KEY,
  "boutiqueId"    UUID NOT NULL REFERENCES boutique(id) ON UPDATE CASCADE ON DELETE CASCADE,
  "vendeurId"     UUID NOT NULL REFERENCES utilisateur(id) ON UPDATE CASCADE ON DELETE CASCADE,
  type            VARCHAR(10) NOT NULL,
  "mediaUrl"      VARCHAR(500) NOT NULL,
  texte           VARCHAR(120),
  "textePosition" INTEGER NOT NULL DEFAULT 80,
  -- SET NULL et non CASCADE : un produit supprimé ne doit pas emporter la
  -- story, qui garde son image et son texte. Elle cesse seulement de mener
  -- quelque part.
  "produitId"     UUID REFERENCES produit(id) ON UPDATE CASCADE ON DELETE SET NULL,
  "expireLe"      TIMESTAMPTZ NOT NULL,
  vues            INTEGER NOT NULL DEFAULT 0,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS story_vue (
  id              UUID PRIMARY KEY,
  "storyId"       UUID NOT NULL REFERENCES story(id) ON UPDATE CASCADE ON DELETE CASCADE,
  "utilisateurId" UUID NOT NULL REFERENCES utilisateur(id) ON UPDATE CASCADE ON DELETE CASCADE,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- L'index qui empêche de compter deux fois la même personne. Sans lui, le
-- compteur de vues monterait à chaque réouverture et ne voudrait plus rien
-- dire — et l'anneau du bandeau se fierait à des doublons.
CREATE UNIQUE INDEX IF NOT EXISTS story_vue_unique_idx
  ON story_vue ("storyId", "utilisateurId");

-- Le bandeau part de l'utilisateur : « quelles stories celle-ci a-t-elle
-- déjà vues ? ». Sans cet index, la question se pose par un parcours complet
-- de la table des vues à chaque ouverture de l'accueil.
CREATE INDEX IF NOT EXISTS story_vue_utilisateur_idx
  ON story_vue ("utilisateurId");

-- ── L'INDEX QUI PORTE TOUT ──
--
-- La lecture du bandeau est « les stories dont "expireLe" est encore dans le
-- futur, par boutique ». Cet index la sert entièrement.
--
-- ON AURAIT VOULU UN INDEX PARTIEL, limité aux stories encore visibles : il
-- serait resté minuscule pour toujours, quel que soit le succès de la
-- fonctionnalité. PostgreSQL le refuse — `now()` n'est pas immuable et n'a pas
-- sa place dans la clause d'un index. La borne est donc posée par la requête,
-- qui compare "expireLe" à l'instant courant.
--
-- Ce n'est pas grave ici, et c'est le ménage qui en répond : `stories.job.js`
-- supprime les lignes expirées toutes les trente minutes, donc la table — et
-- cet index avec elle — ne contient jamais que quelques heures de
-- publications. C'est l'autre raison d'être de ce travail de ménage, au-delà
-- des fichiers.
CREATE INDEX IF NOT EXISTS story_vivantes_idx
  ON story ("boutiqueId", "expireLe" DESC);

-- Le ménage et l'écran « Mes stories » partent tous deux du vendeur.
CREATE INDEX IF NOT EXISTS story_vendeur_idx
  ON story ("vendeurId", "expireLe" DESC);

COMMIT;
