-- Le statut d'un compte ne peut plus être absent.
--
-- `utilisateur.statut` avait un défaut (« actif ») mais acceptait NULL. Tout
-- code qui lit « différent de actif » voyait donc une suspension là où il n'y
-- avait qu'une valeur manquante — et depuis que `checkActiveUser` est posé sur
-- le routeur `acheteurs`, cela voulait dire refuser le catalogue entier.
--
-- La protection qui compte est dans le middleware, qui lit maintenant
-- « inactif » explicitement et ne dépend donc pas de l'état de la base. Ceci
-- en est la ceinture.
UPDATE utilisateur SET statut = 'actif' WHERE statut IS NULL;

ALTER TABLE utilisateur ALTER COLUMN statut SET NOT NULL;
