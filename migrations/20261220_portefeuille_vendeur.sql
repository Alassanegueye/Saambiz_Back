-- Portefeuille vendeur : grand livre des mouvements et demandes de versement.
--
-- ── POURQUOI CE FICHIER NE CRÉE RIEN ──
--
-- `mouvement_portefeuille` et `versement` sont des tables NEUVES, entièrement
-- décrites par leurs modèles. `sequelize.sync({ force: false })`, qui tourne
-- avant ce runner dans `src/seed/bootstrap.js`, crée toute table absente avec
-- ses index. Les redéclarer ici serait une seconde définition de la même
-- chose, à tenir à jour deux fois — et la première qui prendrait du retard
-- produirait un schéma différent selon qu'on part d'une base neuve ou d'une
-- base existante.
--
-- Ce fichier VÉRIFIE donc, et parle. Si le décompte annonce autre chose que
-- 2 / 2, c'est que `sync` ne s'est pas exécuté : les routes du portefeuille
-- répondront alors « relation does not exist », et il faut regarder le
-- démarrage du conteneur avant de chercher ailleurs.
--
-- La colonne `utilisateur.solde_disponible`, elle, existe depuis
-- 20261106_solde_vendeur.sql. Elle n'était alimentée par rien ; elle devient
-- ici la copie de lecture du grand livre.

DO $$
DECLARE
  nb_tables INT;
  nb_index  INT;
BEGIN
  SELECT COUNT(*) INTO nb_tables
    FROM information_schema.tables
   WHERE table_schema = 'public'
     AND table_name IN ('mouvement_portefeuille', 'versement');

  SELECT COUNT(*) INTO nb_index
    FROM pg_indexes
   WHERE schemaname = 'public'
     AND tablename  = 'mouvement_portefeuille'
     AND indexdef ILIKE '%UNIQUE%';

  RAISE NOTICE 'portefeuille vendeur : % / 2 tables, % index unique(s) sur le grand livre',
    nb_tables, nb_index;

  IF nb_tables < 2 THEN
    RAISE WARNING 'Tables du portefeuille absentes — sync ne s''est pas exécuté avant ce runner.';
  END IF;

  -- Les deux index uniques sont la garantie qu'une commande n'est créditée
  -- qu'une fois et qu'un versement n'est débité qu'une fois. Sans eux, le
  -- service passerait quand même, et l'argent compterait double.
  IF nb_tables = 2 AND nb_index < 2 THEN
    RAISE WARNING 'Index uniques du grand livre absents — les crédits pourraient se dupliquer.';
  END IF;
END $$;
