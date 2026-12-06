-- Débloquer les commandes payées restées à « Acceptée ».
--
-- CE QUI S'EST PASSÉ. Tant que Wave et Orange Money ne sont pas branchés,
-- toute commande se règle avec la boutique, et c'est le vendeur qui confirme
-- avoir été payé (`confirmerPaiementVendeur`). Cette confirmation déplaçait
-- `statut_paiement` vers « paye », mais laissait `statut` sur « acceptee ».
--
-- La commande affichait alors trois choses contradictoires en même temps :
--   « Paiement : Wave ou Orange Money · Payée »
--   « Étape 2 sur 7 — Acceptée · Prochaine étape : Payée »
--   « Le client doit payer. Vous serez notifié dès que c'est fait. »
-- Et elle y restait indéfiniment : rien d'autre ne pose « payee », puisque la
-- passerelle qui le ferait (`marquerCommandePayee`) n'est pas branchée.
--
-- Le service est corrigé pour les prochaines. Celle-ci remet d'aplomb celles
-- qui sont déjà dans cet état.
--
-- POURQUOI CES TROIS CONDITIONS, ET PAS DEUX.
--   statut = 'acceptee'        : ne toucher que les commandes bloquées. Une
--                                commande déjà en préparation ou livrée est
--                                au-delà de « Payée » ; l'y ramener la ferait
--                                RECULER aux yeux du client et du vendeur.
--   statut_paiement = 'paye'   : la seule preuve que l'encaissement a bien été
--                                constaté. Sans elle, on déclarerait payées
--                                des commandes qui ne le sont pas.
--   mode_paiement = 'en_ligne' : le suivi d'une commande réglée à la réception
--                                ne comporte pas d'étape « Payée » (voir
--                                `etapesSuiviCommande` côté mobile). L'y
--                                pousser sortirait la commande de sa propre
--                                frise, et le suivi n'afficherait plus rien.
--
-- `updated_at` est volontairement mis à jour : c'est la « Dernière mise à
-- jour » que l'écran de commande montre, et elle doit refléter ce changement.
DO $$
DECLARE
  nb INTEGER;
BEGIN
  UPDATE commande
     SET statut = 'payee',
         updated_at = NOW()
   WHERE statut = 'acceptee'
     AND statut_paiement = 'paye'
     AND mode_paiement = 'en_ligne';

  GET DIAGNOSTICS nb = ROW_COUNT;
  RAISE NOTICE '[migration] commandes payées débloquées : %', nb;
END $$;
