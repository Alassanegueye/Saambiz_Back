-- Le code-barres d'un article.
--
-- ── POURQUOI CETTE MIGRATION EXISTE ──
--
-- `bootstrap.js` appelle `sync({ force: false })` avant `migrate()`. `sync`
-- crée les tables qui manquent, mais n'ajoute JAMAIS une colonne à une table
-- existante. Sans ce fichier, `produit.code_barres` serait déclaré dans le
-- modèle et absent de la base : Sequelize ne lèverait aucune erreur, il
-- rendrait simplement `undefined` à chaque lecture, et l'import comme le scan
-- échoueraient en silence.
--
-- ── POURQUOI PAS D'UNICITÉ ──
--
-- Un code-barres identifie le produit d'un FABRICANT, pas l'article d'un
-- commerçant. Deux boutiques qui vendent la même bouteille d'huile portent le
-- même code, et c'est normal. Une contrainte d'unicité réserverait chaque
-- référence du monde au premier vendeur qui l'a saisie — et le second
-- verrait son import échouer sans comprendre pourquoi.
--
-- ── POURQUOI L'INDEX EST ICI ET NON DANS LE MODÈLE ──
--
-- Même raison que pour `avis.produit_id` : un index déclaré dans le modèle
-- est posé par `sync`, donc AVANT que cette migration n'ajoute la colonne.
-- PostgreSQL refuse, et le serveur ne démarre pas.
--
-- L'index est PARTIEL : la très grande majorité des articles n'ont pas de
-- code-barres (artisanat, vêtements cousus sur place, produits frais). Les
-- indexer tous ferait un index aux trois quarts rempli de NULL, pour une
-- recherche qui ne porte jamais sur NULL.

BEGIN;

ALTER TABLE "produit"
  ADD COLUMN IF NOT EXISTS "code_barres" VARCHAR(32);

CREATE INDEX IF NOT EXISTS "produit_code_barres_idx"
  ON "produit" ("code_barres")
  WHERE "code_barres" IS NOT NULL;

COMMIT;
