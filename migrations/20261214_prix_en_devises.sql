-- Prix d'affichage dans d'autres devises, sur un produit.
--
-- ── CE QUE CE FICHIER FAIT, ET POURQUOI IL EXISTE ──
--
-- `bootstrap.js` appelle `sequelize.sync({ force: false })` AVANT
-- `migrate()`, et `sync` ne crée que les tables MANQUANTES : une colonne
-- ajoutée à une table qui existe déjà lui échappe. `produit` est en place
-- depuis le premier jour, donc la colonne s'ajoute ici.
--
-- ── CE QU'ELLE CONTIENT ──
--
-- Un tableau JSON : [{"devise": "EUR", "prix": 12.5}, ...]. Les codes
-- suivent la norme ISO 4217 et sont vérifiés à l'écriture contre la liste
-- fermée de `src/utils/devises.js` — rien n'oblige la base à les connaître.
--
-- ── CE QU'ELLE NE CHANGE PAS ──
--
-- Le franc CFA reste la seule devise de la transaction. `produit.prix` est
-- ce que le panier additionne, ce que le paiement prélève et ce que la
-- facture inscrit. Cette colonne ne sert qu'à afficher, dans l'application
-- comme sur le site public d'une boutique. NULL — la valeur de tous les
-- produits existants — signifie « rien à afficher de plus », et c'est le
-- comportement d'avant, à l'identique.
ALTER TABLE produit ADD COLUMN IF NOT EXISTS prix_devises JSONB;

DO $$
DECLARE presente BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'produit' AND column_name = 'prix_devises'
  ) INTO presente;
  RAISE NOTICE '[migration] produit.prix_devises : %',
    CASE WHEN presente THEN 'en place' ELSE 'ABSENTE' END;
END $$;
