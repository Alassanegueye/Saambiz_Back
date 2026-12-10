-- Relance du panier abandonné : un type de notification de plus.
--
-- ── CE FICHIER NE CRÉE AUCUNE TABLE ──
--
-- `panier_ligne` et `panier_relance` sont décrites par des modèles, et
-- `bootstrap.js` appelle `sync({ force: false })` AVANT `migrate()` : les
-- tables manquantes naissent donc de leurs modèles, avec leurs index. Les
-- écrire ici aussi ouvrirait deux définitions de la même table, à tenir
-- identiques à la main.
--
-- Reste ce que `sync` ne sait pas faire : étendre un type ENUM existant.

-- Sans cette valeur, `Notification.create({ type: 'panier' })` échoue — et il
-- échouerait DANS un travail planifié, c'est-à-dire sans personne pour le
-- voir. C'est exactement ce qui était arrivé au type 'commande' le 2026-11-05 :
-- les notifications de commande ne partaient pas, et l'erreur était avalée
-- par l'envoi « au mieux ».
--
-- Pas de BEGIN/COMMIT dans ce fichier : avant PostgreSQL 12, ALTER TYPE …
-- ADD VALUE refuse de s'exécuter dans un bloc de transaction.
ALTER TYPE enum_notification_type ADD VALUE IF NOT EXISTS 'panier';

DO $$
DECLARE presente BOOLEAN;
BEGIN
  SELECT 'panier' = ANY (enum_range(NULL::enum_notification_type)::text[]) INTO presente;
  RAISE NOTICE '[migration] type de notification « panier » : %',
    CASE WHEN presente THEN 'disponible' ELSE 'ABSENT' END;
END $$;
