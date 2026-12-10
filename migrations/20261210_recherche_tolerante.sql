-- Recherche tolérante aux fautes de frappe.
--
-- ── LE PROBLÈME ──
--
-- La recherche comparait littéralement : `nom ILIKE '%chaussre%'`. Un seul
-- caractère de travers et le résultat est vide. « chaussre », « telephon »,
-- « samsng », « nike air force » écrit « nike airforce » : zéro produit.
-- Le client en conclut que l'article n'existe pas, alors qu'il est en rayon.
--
-- ── CE QUE pg_trgm CHANGE ──
--
-- L'extension découpe chaque mot en groupes de trois lettres et mesure ce que
-- deux chaînes ont en commun. « chaussure » et « chaussre » partagent assez de
-- trigrammes pour se ressembler à 0,7 ; « chaussure » et « téléphone », non.
-- La recherche devient donc : ce qui contient le mot, OU ce qui lui ressemble.
--
-- ── POURQUOI CE FICHIER PEUT ÉCHOUER SANS DOMMAGE ──
--
-- `CREATE EXTENSION` demande des droits que tous les hébergeurs n'accordent
-- pas. S'il échoue, migrate.js le note et passe aux fichiers suivants (ils
-- sont indépendants), et le code applicatif retombe de lui-même sur l'ancienne
-- comparaison littérale : voir `rechercheFloue.disponible()`, qui interroge
-- pg_extension au démarrage. Rien ne casse ; la recherche redevient
-- simplement stricte.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ── Les index ──
--
-- GIN plutôt que GiST : la lecture est nettement plus rapide, l'écriture un
-- peu plus lente. Un catalogue se lit mille fois pour une écriture.
--
-- Sur `nom` et `marque` seulement, pas sur `description` : les descriptions
-- sont longues, leur index pèserait plusieurs fois celui du nom, et une
-- ressemblance calculée sur un paragraphe entier ne veut plus rien dire — tout
-- texte assez long ressemble à tout. La description reste cherchée en
-- littéral, ce qu'elle sait faire.
CREATE INDEX IF NOT EXISTS produit_nom_trgm
  ON produit USING GIN (nom gin_trgm_ops);

CREATE INDEX IF NOT EXISTS produit_marque_trgm
  ON produit USING GIN (marque gin_trgm_ops);

CREATE INDEX IF NOT EXISTS categorie_nom_trgm
  ON categorie USING GIN (nom gin_trgm_ops);

-- ── Contrôle ──
DO $$
DECLARE presente BOOLEAN;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') INTO presente;
  RAISE NOTICE '[migration] recherche tolérante aux fautes : %',
    CASE WHEN presente THEN 'active' ELSE 'indisponible (repli littéral)' END;
END $$;
