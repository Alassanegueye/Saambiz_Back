-- Rappel au vendeur : vos produits dorment hors ligne.
--
-- Un produit « hors ligne » (`disponible = false`) est invisible pour les
-- clients. Le vendeur le sait le jour où il coupe l'interrupteur ; il l'oublie
-- la semaine suivante. Et quand c'est le SERVEUR qui a coupé — une commande a
-- vidé le stock, voir `services/commandes/commande.service.js` — le vendeur ne
-- l'a jamais su.
--
-- Pour le lui rappeler, il faut mesurer DEPUIS QUAND. `updated_at` ne le dit
-- pas : changer le prix d'un produit hors ligne remettrait le compteur à zéro
-- alors que rien n'a bougé côté visibilité. D'où une colonne qui ne parle que
-- de ça.
--
-- Pas de BEGIN/COMMIT dans ce fichier : avant PostgreSQL 12, ALTER TYPE …
-- ADD VALUE refuse de s'exécuter dans un bloc de transaction. Chaque
-- instruction est de toute façon atomique, et toutes sont rejouables.

-- Sans cette valeur, `Notification.create({ type: 'produit' })` échoue — et il
-- échouerait DANS un travail planifié, c'est-à-dire sans personne pour le
-- voir. Même piège que 'commande' le 2026-11-05 et 'panier' le 2026-12-10.
ALTER TYPE enum_notification_type ADD VALUE IF NOT EXISTS 'produit';

-- Depuis quand ce produit est hors ligne. NULL = il est en ligne.
-- Tenue par un crochet du modèle (`models/produit.model.js`), donc juste
-- quelle que soit la main qui coupe : application vendeur, back-office, ou le
-- décrément de stock d'une commande.
ALTER TABLE produit
  ADD COLUMN IF NOT EXISTS indisponible_depuis TIMESTAMPTZ;

-- Dernier rappel envoyé AU SUJET de ce produit. Sans cette colonne, le travail
-- quotidien renverrait le même message tous les matins : un produit hors ligne
-- le reste tant que personne n'y touche, c'est-à-dire précisément tant que le
-- rappel n'a pas fonctionné. C'est le défaut qui ferait couper les
-- notifications — et le vendeur qui coupe celles-ci coupe aussi « nouvelle
-- commande ».
ALTER TABLE produit
  ADD COLUMN IF NOT EXISTS rappel_indisponible_le TIMESTAMPTZ;

-- Les produits DÉJÀ hors ligne au moment de la migration n'ont pas de date de
-- bascule : le crochet du modèle n'existait pas quand on les a coupés. Sans
-- reprise, ils n'entreraient jamais dans le rappel — il faudrait les remettre
-- en ligne puis les recouper pour qu'ils y soient éligibles, ce qui est absurde.
--
-- `updated_at` est l'approximation la moins fausse qu'on ait : c'est la
-- dernière fois que la ligne a bougé, bascule comprise. Elle peut être plus
-- récente que la vraie date de coupure (un prix modifié depuis), jamais plus
-- ancienne — le rappel part donc au pire un peu tard, et jamais trop tôt.
DO $$
DECLARE touches INT;
BEGIN
  UPDATE produit
     SET indisponible_depuis = COALESCE(updated_at, created_at, NOW())
   WHERE disponible = FALSE
     AND indisponible_depuis IS NULL
     AND deleted_at IS NULL;

  GET DIAGNOSTICS touches = ROW_COUNT;
  RAISE NOTICE '[migration] date de mise hors ligne posée sur % produit(s)', touches;
END $$;

-- La boutique en pause, enfin déclarée comme telle.
--
-- `pauseBoutique` ne faisait que couper tous les produits du vendeur, sans
-- rien noter : « en pause » était indiscernable de « tout est hors ligne ».
-- Le rappel aurait donc harcelé le vendeur qui a fermé boutique exprès — le
-- temps des vacances, d'un déménagement — pour lui demander de rouvrir. Avec
-- cette colonne, le travail le laisse tranquille.
ALTER TABLE boutique
  ADD COLUMN IF NOT EXISTS en_pause BOOLEAN NOT NULL DEFAULT FALSE;

-- Index partiel : le travail quotidien ne lit QUE les lignes hors ligne, une
-- petite minorité du catalogue. Un index plein coûterait une écriture à chaque
-- vente pour rien.
CREATE INDEX IF NOT EXISTS produit_indisponible_depuis_idx
  ON produit (indisponible_depuis)
  WHERE indisponible_depuis IS NOT NULL;
