-- Remettre à « inactif » le statut des comptes supprimés par leur titulaire.
--
-- ── D'OÙ VIENT L'INCOHÉRENCE ──
--
-- `activerVendeur` et `activerAcheteur` (back-office) faisaient
-- `update({ statut: 'actif' })` sans jamais regarder `compte_supprime`. Un
-- compte fermé par son titulaire puis « activé » depuis l'administration
-- repartait donc avec `compte_supprime = true` ET `statut = 'actif'` — un état
-- que rien dans le code n'attend.
--
-- Le code est corrigé : la réactivation refuse désormais un compte supprimé,
-- par un 409 qui dit « supprimé » et non « suspendu ». Ce correctif empêche
-- d'en CRÉER de nouvelles ; il ne nettoie pas les lignes déjà écrites, d'où ce
-- fichier.
--
-- ── CE QUE L'ÉTAT INCOHÉRENT COÛTAIT ──
--
-- `checkActiveUser` refuse bien ces comptes, sur sa branche « supprimé », mais
-- en joignant `statut: req.user.statut ?? null` à sa réponse. L'application
-- mobile s'appuyait sur ce champ pour décider de fermer la session : un
-- `statut` valant « actif » lui faisait IGNORER le refus, et la personne
-- revoyait « Ce compte a été supprimé. » sur chaque écran du catalogue pendant
-- toute la vie de son jeton d'accès — une heure, sans issue. Le mobile aiguille
-- maintenant sur le `code` applicatif, donc plus personne n'est bloqué ; cette
-- migration remet la base d'aplomb, elle ne débloque plus personne.
--
-- ── L'ORDRE COMPTE : CE FICHIER DOIT PASSER APRÈS `20261128_statut_non_nul` ──
--
-- Cette migration-là fait `UPDATE utilisateur SET statut = 'actif' WHERE statut
-- IS NULL`. Sur un compte supprimé dont le statut était absent, elle PRODUIT
-- l'incohérence que l'on nettoie ici. Les migrations sont jouées dans l'ordre
-- alphabétique des noms de fichiers (`src/seed/migrate.js`, `.sort()`), et
-- « 20261204 » passe après « 20261128 » : l'ordre est donc garanti par le nom,
-- et non par une convention qu'il faudrait se rappeler.
--
-- ── POURQUOI « inactif » ET NON LA SUPPRESSION DE LA LIGNE ──
--
-- La fermeture d'un compte est volontairement logique : les données restent en
-- base — les commandes passées gardent leur client, les avis leur auteur — et
-- l'adresse e-mail comme le numéro restent réservés, pour qu'ils ne soient pas
-- réutilisés par quelqu'un d'autre. On corrige donc le seul champ qui mentait.

-- Combien de lignes sont concernées, AVANT de les changer.
--
-- Par `RAISE NOTICE` et non par un `SELECT` : les migrations passent par
-- `sequelize.query`, qui ne montre pas le résultat d'un SELECT. Une notice,
-- elle, ressort dans la sortie du serveur au démarrage.
DO $$
DECLARE
  nb integer;
BEGIN
  SELECT count(*) INTO nb
    FROM utilisateur
    WHERE compte_supprime = true AND statut <> 'inactif';

  RAISE NOTICE '[20261204] comptes supprimés au statut incohérent : %', nb;

  IF nb = 0 THEN
    RAISE NOTICE '[20261204] rien à corriger : aucune ligne incohérente.';
  END IF;
END
$$;

-- La correction elle-même. `<> 'inactif'` et non `= 'actif'` : si la colonne
-- porte un jour une troisième valeur, un compte supprimé ne doit pas la garder.
UPDATE utilisateur
   SET statut = 'inactif'
 WHERE compte_supprime = true
   AND statut <> 'inactif';
