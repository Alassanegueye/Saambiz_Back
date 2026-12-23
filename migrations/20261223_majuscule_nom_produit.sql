-- Majuscule initiale sur les noms de produits DÉJÀ en base.
--
-- La règle est posée sur le modèle (`utils/formatNoms.js`, branché dans
-- `models/produit.model.js`) : tout ce qui s'écrit à partir de maintenant
-- arrive avec sa majuscule. Restaient les produits publiés avant, qui
-- continuaient d'afficher « coffret parfum » à côté de « Robe wax ».
--
-- Ce que la mise à jour touche, et seulement cela :
--   - un nom dont la PREMIÈRE lettre est en minuscule ;
--   - dont la DEUXIÈME n'est pas une majuscule — « iPhone 15 » et « eSIM »
--     s'écrivent ainsi exprès, et « IPhone » serait une faute introduite ici.
-- Le reste du nom n'est jamais modifié : ni les majuscules du milieu, ni la
-- casse des marques.
--
-- Rejouable : une fois la majuscule posée, la ligne ne répond plus à la
-- condition.

DO $$
DECLARE
  touches INT;
BEGIN
  UPDATE produit
     SET nom = upper(left(btrim(nom), 1)) || substr(btrim(nom), 2)
   WHERE nom IS NOT NULL
     AND btrim(nom) <> ''
     -- Première lettre en minuscule (un chiffre ou un guillemet est égal à
     -- lui-même en majuscule : la ligne est alors laissée tranquille).
     AND left(btrim(nom), 1) <> upper(left(btrim(nom), 1))
     -- Deuxième caractère : tout sauf une LETTRE majuscule.
     AND (
       length(btrim(nom)) < 2
       OR substr(btrim(nom), 2, 1) <> upper(substr(btrim(nom), 2, 1))
       OR substr(btrim(nom), 2, 1) = lower(substr(btrim(nom), 2, 1))
     );

  GET DIAGNOSTICS touches = ROW_COUNT;
  RAISE NOTICE 'majuscule initiale posée sur % nom(s) de produit', touches;
END $$;
