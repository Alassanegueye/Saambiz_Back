-- Facturation : identité fiscale des boutiques, et compteur de numéros.
--
-- ── CE QUE CE FICHIER NE FAIT PAS, ET POURQUOI ──
--
-- Il ne crée PAS la table `facture`. `bootstrap.js` appelle
-- `sequelize.sync({ force: false })` AVANT `migrate()`, et `sync` crée les
-- tables MANQUANTES : `facture` est nouvelle, elle naît donc de son modèle,
-- avec ses colonnes et ses index, sans que rien n'ait à être écrit ici.
--
-- L'écrire quand même ouvrirait une divergence : deux définitions de la même
-- table, dans deux fichiers, qu'il faudrait tenir identiques à la main. La
-- première qui dériverait créerait une base différente selon le chemin.
--
-- Ce qui est ici est exactement ce que `sync` ne sait pas faire :
--   1. ajouter des colonnes à une table qui existe déjà (`boutique`) ;
--   2. créer une table qu'aucun modèle ne décrit (`compteur_facture`).

-- ── 1. Identité fiscale de la boutique ──────────────────────────────────────
--
-- Facultative. Vide, le document émis s'intitule « reçu de commande » ;
-- renseignée, il devient une « facture ». Voir `boutique.model.js`.
ALTER TABLE boutique ADD COLUMN IF NOT EXISTS ninea             VARCHAR(32);
ALTER TABLE boutique ADD COLUMN IF NOT EXISTS registre_commerce VARCHAR(64);

-- ── 2. Le compteur de numéros ───────────────────────────────────────────────
--
-- POURQUOI PAS UNE SÉQUENCE POSTGRES. Une séquence ne revient jamais en
-- arrière : un numéro alloué puis annulé laisse un TROU dans la suite. Or une
-- suite de factures trouée est précisément ce qu'un contrôle reproche.
--
-- POURQUOI PAS `MAX(numero) + 1`. Deux paiements simultanés liraient le même
-- maximum et émettraient le même numéro. L'unicité de `facture.numero` en
-- ferait échouer un — c'est-à-dire qu'elle ferait échouer un ENCAISSEMENT.
--
-- Ici, l'allocation est un seul ordre SQL (voir `facture.service.js`) :
--   INSERT … ON CONFLICT (vendeur_id, annee) DO UPDATE
--     SET dernier = compteur_facture.dernier + 1 RETURNING dernier;
-- Postgres verrouille la ligne : le second paiement attend le premier, puis
-- lit la valeur à jour. Et comme l'incrément vit dans la transaction du
-- paiement, une transaction annulée rend son numéro — donc pas de trou.
--
-- La clé est (vendeur, année) : chaque boutique a sa propre suite, qui
-- repart à 1 au 1er janvier.
CREATE TABLE IF NOT EXISTS compteur_facture (
  vendeur_id UUID    NOT NULL,
  annee      INTEGER NOT NULL,
  dernier    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (vendeur_id, annee)
);

-- ── 3. Contrôle ─────────────────────────────────────────────────────────────
DO $$
DECLARE nb INTEGER;
BEGIN
  SELECT COUNT(*) INTO nb
    FROM information_schema.columns
   WHERE table_name = 'boutique' AND column_name IN ('ninea', 'registre_commerce');
  RAISE NOTICE '[migration] colonnes fiscales sur boutique : % / 2', nb;
END $$;
