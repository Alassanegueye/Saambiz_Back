-- Le stock par déclinaison : une taille, une couleur, un compteur.
--
-- ── CE QUE CE FICHIER FAIT ──
--
-- 1. La table `variante_produit` : le stock d'une déclinaison précise
--    (« Boubou wax, M, Écru : 4 »). `produit.quantite` ne disparaît pas — il
--    reste ce que lisent le catalogue, les filtres « en stock », la vitrine
--    et les tableaux de bord, et il devient la SOMME des variantes dès qu'un
--    produit en a. Rien dans l'existant n'a donc à être réécrit, et un
--    produit sans variante se comporte exactement comme avant ce fichier.
--
-- 2. `ligne_commande.variante_id` : la déclinaison dont la ligne a sorti le
--    stock. `options` dit ce que le client a choisi ; cette colonne dit à
--    quel compteur la vente a été imputée, pour savoir à qui rendre le stock
--    si la commande est annulée.
--
-- ── CE QU'IL NE CHANGE PAS ──
--
-- Aucune ligne de `produit` n'est touchée : pas une variante n'est créée
-- pour l'existant. Un vendeur déclare les siennes quand il repasse sur sa
-- fiche, et tant qu'il ne le fait pas son stock reste celui qu'il a saisi.
--
-- Rejouer ce fichier ne fait rien de plus : tout y est conditionnel.

BEGIN;

-- ─────────────────────────────── 1. VARIANTES ───────────────────────────────

CREATE TABLE IF NOT EXISTS variante_produit (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  produit_id    UUID NOT NULL REFERENCES produit(id) ON UPDATE CASCADE ON DELETE CASCADE,
  -- { "tailles": "M", "couleurs": "Écru" }
  combinaison   JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Les valeurs de la combinaison, normalisées et triées : « ecru|m ».
  -- Stockée, et pas seulement calculée, parce que c'est elle qui porte
  -- l'unicité et qui permet de retrouver la variante d'une commande sans
  -- traîner les libellés de la catégorie jusque dans la transaction.
  signature     VARCHAR(255) NOT NULL,
  quantite      INTEGER NOT NULL DEFAULT 0 CHECK (quantite >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS variante_produit_produit_id_signature
  ON variante_produit (produit_id, signature);

CREATE INDEX IF NOT EXISTS variante_produit_produit_id
  ON variante_produit (produit_id);

-- ──────────────────────── 2. LIGNE DE COMMANDE ────────────────────────

ALTER TABLE ligne_commande
  ADD COLUMN IF NOT EXISTS variante_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ligne_commande_variante_id_fkey'
  ) THEN
    ALTER TABLE ligne_commande
      ADD CONSTRAINT ligne_commande_variante_id_fkey
      FOREIGN KEY (variante_id) REFERENCES variante_produit(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ligne_commande_variante_id
  ON ligne_commande (variante_id);

COMMIT;
