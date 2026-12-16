-- Les couleurs d'un produit passent du texte libre au nuancier.
--
-- ── CE QUE CE FICHIER FAIT, ET POURQUOI IL EXISTE ──
--
-- Le type de spécification `couleurs` existe depuis longtemps côté serveur
-- (services/categories/specifications.js), mais AUCUNE catégorie ne le
-- déclarait : `src/constants/specificationsCategories.js` posait la case
-- « Couleurs » en type `variantes`, c'est-à-dire en texte libre. Le vendeur
-- tapait donc « blanc orange bleu » dans une seule case, et le client lisait
-- cette phrase telle quelle, sans voir la moindre couleur.
--
-- La constante est corrigée, mais elle ne sert qu'à CRÉER les catégories
-- manquantes (`src/seed/seedCategories.js` ignore celles qui existent). Les
-- catégories déjà en base gardent donc leur ancien type, et c'est ici qu'on
-- le change.
--
-- ── CE QU'ELLE NE CHANGE PAS ──
--
-- Les produits. Aucune ligne de `produit` n'est touchée : une valeur déjà
-- saisie (« blanc orange bleu ») reste telle quelle, et `nettoyerCouleurs`
-- la conserve sous la forme `{ nom: '...' }`, sans code. Le vendeur n'a plus
-- qu'à choisir la teinte quand il repasse sur sa fiche ; rien ne disparaît
-- s'il ne le fait jamais.
--
-- Les autres cases d'une catégorie (tailles, pointures, matière…) ne
-- bougent pas non plus : seule celle dont la clé vaut `couleurs` est visée,
-- et seulement si elle est encore en `variantes` — rejouer ce fichier ne
-- fait donc rien de plus.
--
-- ── L'ORDRE DES CASES COMPTE ──
--
-- `specifications` est un tableau, et le formulaire produit l'affiche dans
-- cet ordre. `jsonb_agg` sans `ORDER BY` ne garantit rien : d'où
-- `WITH ORDINALITY`, qui numérote les éléments avant de les réassembler.

UPDATE categorie
SET specifications = (
  SELECT jsonb_agg(
           CASE
             WHEN element->>'cle' = 'couleurs' AND element->>'type' = 'variantes'
               THEN jsonb_set(element, '{type}', '"couleurs"')
             ELSE element
           END
           ORDER BY rang
         )
  FROM jsonb_array_elements(categorie.specifications) WITH ORDINALITY AS t(element, rang)
)
WHERE specifications @> '[{"cle": "couleurs", "type": "variantes"}]';
