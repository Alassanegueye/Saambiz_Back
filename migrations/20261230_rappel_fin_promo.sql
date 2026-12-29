-- Trace du rappel « votre promotion se termine demain ».
--
-- POURQUOI UNE COLONNE PLUTÔT QU'UN CALCUL. Le travail passe tous les matins
-- et retrouve chaque fois les mêmes promotions, puisqu'une promotion qui
-- expire demain expire encore demain au passage suivant. Sans trace écrite,
-- le vendeur recevrait le même message chaque matin jusqu'à la fin de la
-- promo — et un vendeur qui coupe les notifications pour cela coupe aussi
-- « nouvelle commande ».
--
-- ATTENTION AU NOM. La table `promotion` est l'une des rares du projet à ne
-- PAS être `underscored` : ses colonnes sont "dateFin", "produitId",
-- "prixPromo" — en camelCase, entre guillemets. Écrire `rappel_fin_le` ici
-- ne lèverait aucune erreur au démarrage : Sequelize chercherait
-- "rappelFinLe", ne la trouverait pas, et le job ne marquerait jamais rien.
--
-- Nullable sans valeur par défaut : NULL veut dire « jamais signalée », ce
-- que sont toutes les promotions existantes. C'est exactement ce qu'il faut,
-- aucun remplissage rétroactif n'est souhaitable — dater d'aujourd'hui des
-- promotions jamais signalées empêcherait le premier rappel de partir.
--
-- La colonne est remise à NULL quand le vendeur repousse `dateFin`
-- (`promotion.service.js`, `modifierPromotion`) : la promotion redevient
-- alors signalable pour sa nouvelle échéance.

BEGIN;

ALTER TABLE promotion
  ADD COLUMN IF NOT EXISTS "rappelFinLe" TIMESTAMPTZ;

-- Le travail cherche les promotions actives qui finissent dans les 24 h et
-- qui n'ont pas encore été signalées. L'index partiel ne couvre que
-- celles-là : les promotions déjà signalées, de loin les plus nombreuses une
-- fois la fonctionnalité en place, restent hors de l'index.
CREATE INDEX IF NOT EXISTS promotion_fin_a_signaler_idx
  ON promotion ("dateFin")
  WHERE active = TRUE AND "rappelFinLe" IS NULL;

COMMIT;
