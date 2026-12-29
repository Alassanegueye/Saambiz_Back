# Les actions sensibles du serveur, et comment les lire

Ce document répond à deux questions : **qu'est-ce que le serveur considère
comme une action sensible**, et **comment la retrouver dans ses journaux** une
fois en production.

---

## 1. Où sont les journaux

Le serveur n'ouvre lui-même aucun fichier et n'envoie rien à un service
extérieur : il écrit tout sur la **sortie standard**, en **une ligne de JSON
par événement** quand `NODE_ENV=production` (voir `src/utils/logger.js`). C'est
ensuite pm2 ou Docker qui décide où cette sortie atterrit.

**Avec pm2** (`npm run pm2:start`) — le processus s'appelle `saambiz-backend`,
et pm2 range sa sortie dans `logs/` :

```bash
npm run pm2:logs
```

```bash
grep action_sensible logs/pm2-out.log | tail -50
```

Les trois fichiers : `logs/pm2-out.log` (la sortie standard, donc tout ce
document), `logs/pm2-error.log`, `logs/pm2-combined.log`.

**Avec Docker** (`npm run docker:prod`) — le conteneur s'appelle
`saambiz_backend_prod` :

```bash
npm run docker:prod:logs
```

```bash
docker logs --tail 2000 saambiz_backend_prod
```

Le niveau par défaut est `info`. `LOG_LEVEL=debug` dans le `.env` ajoute les
traces de mise au point ; `LOG_LEVEL=warn` ne garde que ce qui cloche.

---

## 2. Trois sortes de lignes

| Message | Ce que c'est | Niveau |
|---|---|---|
| `http` | une requête HTTP : méthode, URL, statut, durée, IP | `info` |
| `action_sensible` | **une action sensible** — tout ce document | `info` / `warn` |
| `erreur_non_geree` / `erreur_operationnelle` | les erreurs, avec la pile pour les 500 | `error` / `warn` |

Les lignes `http` disent **qu'une requête a eu lieu**. Elles ne disent ni le
montant, ni le vendeur, ni l'administrateur, et ne distinguent même pas une
connexion réussie d'une connexion refusée — les deux répondent 200. C'est
exactement ce que `action_sensible` vient combler.

### Le niveau porte le sens

- `info` — l'action a eu lieu, normalement.
- `warn` — elle a été **refusée**, a **échoué**, ou **mérite un œil**.

Toute ligne `warn` porte un champ `raison`.

---

## 3. Les commandes utiles

Le déploiement se fait en **Docker** par défaut (`deploy/deploy.sh`), les
exemples le supposent. **En mode pm2**, remplacer partout
`docker logs --tail N saambiz_backend_prod 2>&1` par `cat logs/pm2-out.log` —
le reste de la ligne ne change pas.

Toute la piste, d'un coup :

```bash
grep action_sensible logs/pm2-out.log | tail -100
```

Seulement ce qui cloche (les refus, les échecs, les signatures invalides) :

```bash
docker logs --tail 5000 saambiz_backend_prod 2>&1 | jq -c 'select(.message=="action_sensible" and .level=="warn")'
```

Tout un domaine — ici l'argent :

```bash
docker logs --tail 5000 saambiz_backend_prod 2>&1 | jq -c 'select(.action? // "" | startswith("versement."))'
```

Les connexions refusées de la nuit, avec l'IP et la cause :

```bash
docker logs --tail 5000 saambiz_backend_prod 2>&1 | jq -c 'select(.action=="connexion.echouee") | {timestamp, ip, raison, identifiant}'
```

Suivre un paiement de bout en bout par sa référence :

```bash
docker logs --tail 5000 saambiz_backend_prod 2>&1 | jq -c 'select(.reference=="ORDER-5f3c…")'
```

Compter les refus par IP (repérer un balayage) :

```bash
docker logs --tail 20000 saambiz_backend_prod 2>&1 \
  | jq -r 'select(.action=="connexion.echouee") | .ip' | sort | uniq -c | sort -rn | head
```

---

## 4. L'inventaire

Nommage : `domaine.fait_accompli`, en français, au participe passé. Le domaine
en premier, pour qu'un `startswith("paiement.")` sorte tout un domaine.

### Authentification et sessions

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `connexion.reussie` | info | une session s'ouvre (mot de passe, Google, Apple) | `utilisateurId`, `role`, `fournisseur`, `sessionId`, `ip`, `appareil` |
| `connexion.echouee` | warn | identifiant inconnu, ou mot de passe faux | `raison`, `identifiant` (masqué) ou `utilisateurId`, `ip` |
| `connexion.refusee` | warn | **le mot de passe était bon**, mais le compte est supprimé, suspendu, ou son rôle n'a pas sa place dans l'application | `raison`, `utilisateurId`, `role`, `ip` |
| `deconnexion` | info | déconnexion explicite | `utilisateurId`, `sessionId` |
| `session.rejeu_detecte` | warn | un jeton de rafraîchissement déjà consommé revient — **signature d'un vol de jeton**, toute la famille de sessions est révoquée | `utilisateurId`, `famille`, `sessionsRevoquees`, `ip`, `appareil` |

### Comptes et mots de passe

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `compte.cree` | info | inscription, ou première connexion Google / Apple | `utilisateurId`, `role`, `via`, `boutiqueId` |
| `compte.supprime` | info | suppression en libre-service | `utilisateurId`, `role`, `motif` |
| `mot_de_passe.change` | info | changement depuis une session ouverte | `utilisateurId`, `portee` |
| `mot_de_passe.echec_verification` | warn | session valide **mais ancien mot de passe faux** — signature d'un jeton volé | `utilisateurId`, `sessionId` |
| `mot_de_passe.code_demande` | info | « mot de passe oublié » sur une adresse connue | `utilisateurId` |
| `mot_de_passe.code_demande_adresse_inconnue` | warn | « mot de passe oublié » sur une adresse inconnue — en rafale, c'est un balayage | `identifiant` (masqué) |
| `mot_de_passe.reinitialisation_refusee` | warn | code absent, expiré, faux, ou compte fermé | `raison`, `utilisateurId` |
| `mot_de_passe.reinitialise` | info | reprise de contrôle du compte, toutes sessions fermées | `utilisateurId`, `role` |

> La **réponse** envoyée au client reste volontairement identique dans tous les
> cas de refus (pas d'oracle d'énumération). Seul le journal distingue les
> causes.

### Argent

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `paiement.initie` | info | une session de paiement est ouverte chez Wave ou Orange | `paiementId`, `utilisateurId`, `methode`, `montant`, `type`, `reference` |
| `paiement.initiation_echouee` | warn | l'opérateur n'a pas répondu ou a refusé d'ouvrir la session | `methode`, `montant`, `motif` |
| `paiement.confirme` | info | la notification de l'opérateur confirme l'encaissement | `paiementId`, `montant`, `methode`, `reference` |
| `paiement.refuse` | warn | paiement échoué, ou **montant reçu inférieur au montant dû** | `raison`, `montant`, `montantRecu`, `reference` |
| `paiement.notification_rejouee` | info | l'opérateur rejoue une notification déjà traitée (normal) | `paiementId`, `statutRetenu` |
| `paiement.notification_orpheline` | warn | une confirmation arrive pour un paiement inconnu | `transactionId`, `reference`, `statutAnnonce` |
| `paiement.webhook_signature_invalide` | warn | fausse notification, **ou clé désynchronisée** — dans ce second cas plus aucun paiement n'est confirmé | `operateur`, `reference`, `ip` |
| `versement.demande` | info | un vendeur réclame son argent | `versementId`, `vendeurId`, `montant`, `methode` |
| `versement.paye` | info | **la plateforme envoie de l'argent à un vendeur** | `versementId`, `vendeurId`, `adminId`, `montant`, `reference` |
| `versement.rejete` | info | la demande est refusée, le montant est restitué au solde | `versementId`, `adminId`, `motifRejet` |
| `retour.accepte` | info | **l'argent d'une vente est repris au vendeur** | `demandeId`, `commandeId`, `reference`, `vendeurId`, `montant`, `montantRepris` |
| `retour.refuse` | info | le retour est écarté, le vendeur garde la somme | `demandeId`, `commandeId`, `reference`, `vendeurId`, `montant`, `montantRepris` |
| `abonnement.offert` | info | un administrateur accorde un abonnement gratuit | `adminId`, `vendeurId`, `dateFin` |

> **Quand un vendeur demande pourquoi son solde a baissé**, c'est
> `retour.accepte` qu'il faut chercher : la vente lui avait été créditée à la
> livraison, et l'acceptation du retour la lui reprend.
>
> Deux montants y figurent, et ils ne sont pas les mêmes. `montant` est le
> total payé par l'acheteur ; `montantRepris` est ce que le portefeuille a
> réellement perdu, c'est-à-dire la part du vendeur, commission déduite. C'est
> ce second chiffre qu'il faut citer au vendeur. Il est **relu** sur la ligne
> `vente` du grand livre, jamais recalculé : le taux de commission peut avoir
> changé entre la vente et le retour.
>
> `montantRepris: 0` sur un `retour.accepte` n'est pas un bug : la commande
> était payée en main propre, le vendeur avait l'argent directement, la
> plateforme n'a rien à lui reprendre.
>
> Le solde peut devenir **négatif** si le versement était déjà parti avant
> l'arbitrage : la dette suit alors le vendeur et s'éteint sur ses ventes
> suivantes. Ce n'est pas une anomalie à corriger à la main.

### Commandes

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `commande.creee` | info | nouvelle commande | `commandeId`, `reference`, `acheteurId`, `vendeurId`, `montant`, `origine` |
| `commande.payee` | info | encaissement constaté, stock décrémenté, facture émise | `commandeId`, `montant`, `source` (`passerelle` ou `main_propre`) |
| `commande.statut_change` | info | le vendeur fait avancer la commande | `commandeId`, `statutAvant`, `statutApres` |
| `commande.annulee` | info | annulation ou rejet | `parQui`, `auteurId`, `motif`, `montant` |

> `commande.payee` avec `source: main_propre` est **déclaratif** : aucune
> passerelle ne le confirme, c'est le vendeur seul qui l'affirme.
>
> `commande.payee` avec `commandeAbandonnee: true` signale un paiement arrivé
> **après** l'annulation : l'argent est encaissé, la commande ne repart pas —
> **c'est un remboursement à faire**.

### Stories

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `story.publiee` | info | un vendeur met une story en ligne pour 24 h | `storyId`, `boutiqueId`, `vendeurId`, `type`, `avecProduit` |
| `story.modifiee` | info | retouche du texte, de sa position ou du produit lié | `storyId`, `vendeurId`, `champs` |
| `story.media_remplace` | info | l'image ou la vidéo est remplacée — **le compteur de vues repart de zéro** | `storyId`, `vendeurId`, `type`, `vuesPerdues` |
| `story.supprimee` | info | retrait avant le terme des 24 h | `storyId`, `vendeurId`, `parQui` |

> Le texte d'une story n'est **jamais** journalisé. Il est écrit par le vendeur
> et peut contenir n'importe quoi — un numéro de téléphone, un prix négocié.
> Seul son existence compte ici, par `champs`.
>
> Il n'y a **pas** de `story.expiree` : une story disparaît parce que sa date
> est passée, pas parce qu'un traitement a tourné (voir `stories.job.js`).
> Journaliser l'expiration ferait croire l'inverse, et noierait le journal de
> quelques centaines de lignes par jour sans rien apprendre.
>
> `story.media_remplace` est la ligne à regarder si un vendeur se plaint que
> ses vues ont disparu : c'est la réponse, et elle est voulue.

### Catalogue

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `catalogue.importe` | info | un vendeur crée des articles depuis un fichier CSV | `vendeurId`, `lignes`, `crees`, `doublons`, `erreurs` |

> **C'est la ligne à lire quand un vendeur dit « mes produits ont disparu »
> ou « il y en a en double ».** `lignes` est ce que le fichier contenait,
> `crees` ce qui a réellement été écrit, `doublons` ce qui existait déjà et
> n'a donc pas été recréé, `erreurs` ce qui a été refusé.
>
> `crees` inférieur à `lignes` n'est pas une anomalie : c'est le
> fonctionnement normal d'un second envoi du même fichier, que l'anti-doublon
> rend volontairement sans effet.
>
> Le CONTENU du fichier n'est jamais journalisé — ni les noms, ni les prix.
> Seuls les comptes le sont.

### Administration

Toutes les actions passant par le journal d'audit sont **aussi** écrites sur la
sortie standard, préfixées `audit.` :

```bash
docker logs --tail 5000 saambiz_backend_prod 2>&1 | jq -c 'select(.action? // "" | startswith("audit."))'
```

Elles couvrent, entre autres : `audit.connexion` (connexion d'un administrateur
au portail), `audit.suspendre_vendeur`, `audit.activer_vendeur`,
`audit.suspendre_acheteur`, `audit.approuver_produit`, `audit.rejeter_produit`,
`audit.supprimer_produit`, `audit.supprimer_boutique`,
`audit.supprimer_utilisateur`, `audit.modifier_prix_abonnement`,
`audit.valider_profil_vendeur`, `audit.rejeter_profil_vendeur`,
`audit.traiter_signalement`, `audit.abonnement_manuel`,
`audit.revoquer_abonnement`, `audit.creer_vendeur`, `audit.modifier_vendeur`,
`audit.modifier_config`, `audit.demande_retour_*`…

Champs : `auteurId`, `cible`, `cibleId`, `details`.

À part, parce qu'elle sort du lot :

| Action | Niveau | Quand | Champs utiles |
|---|---|---|---|
| `admin.supprime` | warn | un compte d'administration est supprimé ; `restants` dit combien il en reste | `cible`, `parQui`, `restants` |

### Sécurité, déjà en place avant ce journal

Ces lignes gardent leur propre message (elles ne passent pas par
`action_sensible`) :

| Message | Niveau | Quand |
|---|---|---|
| `rbac_refus` | warn | un utilisateur tente une route pour laquelle il n'a pas la permission |
| `erreur_non_geree` | error | une 500, avec la pile et le `requestId` |
| `famille_revoquee`, `sessions_revoquees`, `plafond_sessions_atteint` | info | gestion des sessions |

---

## 5. Pourquoi ce journal **en plus** du journal d'audit en base

Le journal d'audit (`AuditLog`, visible dans le back-office) et celui-ci se
ressemblent et ne servent pas au même moment :

|  | Journal d'audit (base) | `action_sensible` (sortie standard) |
|---|---|---|
| Couvre | les actions d'administration | **tout** : connexions, paiements, commandes, virements, administration |
| Se consulte | dans le back-office, filtrable | sur le serveur, au `grep` |
| Survit à | — | une base corrompue, une restauration, une ligne effacée |

Un accès frauduleux à l'API peut effacer une ligne du journal d'audit en base.
Il ne peut pas rattraper une ligne déjà écrite sur la sortie standard et partie
chez l'hébergeur.

---

## 6. Ce qui ne part JAMAIS dans ces lignes

Garanti par `src/utils/journalActions.js`, et gelé par
`tests/unitaires/journalActions.test.js` :

- **aucun secret** — toute clé dont le nom évoque un mot de passe, un jeton,
  un code à usage unique, une signature ou une clé d'API est remplacée par
  `[masqué]`, même si l'appelant passe par mégarde un corps de requête entier ;
- **aucun identifiant personnel en clair** — une adresse devient
  `ou***@gmail.com`, un numéro `+221*****4567`. L'identifiant interne
  (`utilisateurId`, un UUID) reste lisible : il ne dit rien de personnel à lui
  seul et c'est lui qui relie les lignes entre elles ;
- **rien de démesuré** — toute valeur est bornée à 300 caractères.

Et **la journalisation ne fait jamais échouer une action réelle** : si le
transport de logs tombe, le virement reste fait.

---

## 7. Ajouter une action

```js
const { tracerAction, tracerAlerte } = require('../utils/journalActions');

tracerAction('domaine.fait_accompli', { utilisateurId, montant });
tracerAlerte('domaine.chose_refusee', { raison: 'pourquoi', utilisateurId });
```

Trois règles :

1. **après le commit**, pour tout ce qui touche une transaction — sinon le
   journal affirme une chose que la base n'a pas gardée. Utiliser
   `t.afterCommit(() => …)`.
2. **toujours un champ `raison`** sur une alerte.
3. **des identifiants, pas des personnes** : `vendeurId`, pas l'adresse ni le
   numéro. Pour un compte inconnu (un refus de connexion), passer l'identifiant
   tenté dans `masquerIdentifiant()`.

Et ajouter la ligne au tableau ci-dessus.
