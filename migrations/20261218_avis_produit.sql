-- Les avis sur un produit, et plus seulement sur la boutique.
--
-- ── CE QUE CE FICHIER FAIT ──
--
-- `avis."produitId"` : un avis peut désormais porter sur un article. Nul =
-- avis de boutique, comme avant. Aucun avis existant n'est modifié : ils
-- gardent `produitId` à NULL et restent des avis de boutique.
--
-- Les deux notes restent séparées. La note de la boutique ne doit pas
-- changer de sens du jour au lendemain, et un article décevant ne doit pas
-- faire tomber un commerçant qui livre bien.
--
-- ── POURQUOI DEUX INDEX UNIQUES, ET PAS UN ──
--
-- L'ancien index garantissait un avis par couple (acheteur, boutique). Le
-- remplacer par (acheteur, boutique, produit) ne marcherait pas : en SQL,
-- deux lignes dont `produitId` est NULL ne sont jamais vues comme un
-- doublon, et un client pourrait noter la même boutique autant de fois qu'il
-- veut. Il faut donc un index partiel par cas — l'un ne regardant que les
-- avis sans produit, l'autre que ceux qui en ont un.
--
-- Rejouer ce fichier ne fait rien de plus : tout y est conditionnel.

BEGIN;

ALTER TABLE avis
  ADD COLUMN IF NOT EXISTS "produitId" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'avis_produit_id_fkey'
  ) THEN
    ALTER TABLE avis
      ADD CONSTRAINT avis_produit_id_fkey
      FOREIGN KEY ("produitId") REFERENCES produit(id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;
END $$;

-- L'ancien index unique (acheteurId, boutiqueId) interdirait à un client qui
-- a noté la boutique de noter ensuite un de ses produits. Il est remplacé par
-- sa version partielle, qui dit la même chose pour les seuls avis de
-- boutique. Sequelize nomme ses index d'après la table et les colonnes.
DROP INDEX IF EXISTS avis_acheteur_id_boutique_id;

CREATE UNIQUE INDEX IF NOT EXISTS avis_unique_boutique
  ON avis ("acheteurId", "boutiqueId")
  WHERE "produitId" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS avis_unique_produit
  ON avis ("acheteurId", "produitId")
  WHERE "produitId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS avis_produit_id
  ON avis ("produitId");

COMMIT;
