# Facturation SaamBiz — état des lieux, architecture, plan

Document de décision. **Rien n'est implémenté.** Il accompagne les maquettes :

- `docs/maquette-facture/facture-saambiz-couleur.pdf` — thème de l'application ;
- `docs/maquette-facture/facture-saambiz-noir-et-blanc.pdf` — impression ;
- `docs/maquette-facture/generer.js` — le script qui les produit, avec pdfkit.
  Il lit le logo et les polices dans `Saambiz_Mobile` ; il sert à juger la mise
  en forme et à l'ajuster avant d'écrire le vrai `facture.render.js`.

```bash
cd docs/maquette-facture && npm i pdfkit qrcode sharp
node generer.js couleur sortie.pdf
node generer.js nb      sortie-nb.pdf
```

---

## 1. Ce qui existe déjà, et qui change la conception

| Point | Constat | Conséquence |
|---|---|---|
| Code de facturation | **Aucun.** Les trois occurrences du mot « facture » dans `src/` sont des commentaires sans rapport | Page blanche, pas de reprise |
| Bibliothèque PDF | **Aucune.** `sharp` et `jimp` ne font que de l'image | À choisir (§4) |
| Stockage privé | **Déjà en production.** Bucket R2 privé, valeur `prive:<clé>` en base, lien signé de 10 min (`upload.service.js:187-226`). `/health` confirme `documentsPrives: true` | Rien à construire : c'est le mécanisme des pièces d'identité |
| Pièces jointes e-mail | `sendEmail({ attachments })` existe déjà (`resend.service.js:53`) | L'envoi par e-mail est quasi gratuit |
| Lignes de commande | `ligneCommande` fige déjà `nomProduit`, `prixUnitaire`, `quantite`, `options`, `sousTotal` | L'instantané de la vente existe déjà |
| En-tête de commande | `montantProduits`, `fraisLivraison`, `montantTotal`, `clientNom/Prenom/Telephone/Email`, `adresseLivraison`, `modePaiement`, `modeLivraison` | Tout le contenu d'une facture est là |
| Identité fiscale | **Introuvable.** Ni NINEA, ni RCCM, ni TVA, ni raison sociale, ni sur `Boutique` ni sur `Utilisateur` | Décision §3.1 |
| Liens externes (mobile) | `UrlExterne` autorise `https` (`url_externe.dart:29`) | Un lien signé s'ouvre sans toucher à la liste blanche |
| Dépendances mobiles | `url_launcher` présent, aucun lecteur PDF | Affichage par le visualiseur du système, sans nouvelle dépendance |

### Le point le plus important : il y a DEUX chemins de paiement

```
marquerCommandePayee()          confirmerPaiementVendeur()
  commande.service.js:492         commande.service.js:854
  appelé par le webhook           appelé par le vendeur, à la main
  statutPaiement = 'paye'         statutPaiement = 'paye'
  statut = 'payee'                statut = 'payee' (en ligne seulement)
  a déjà un t.afterCommit()       pas d'afterCommit
```

**Aujourd'hui, seul le second sert.** `PAIEMENT_EN_LIGNE_ACTIF` est à faux :
Wave et Orange Money ne sont pas branchés, et le vendeur confirme chaque
encaissement lui-même. Une facture accrochée au seul webhook ne se
déclencherait donc **jamais**.

Un troisième chemin existe en sens inverse : `demandeRetour.service.js:146`
pose `statutPaiement = 'rembourse'`.

---

## 2. Ce que le mot « facture » engage

Une facture n'est pas un écran, c'est une **pièce comptable**. Trois
propriétés en découlent, et elles dictent l'architecture :

1. **Immuable.** Une fois émise, elle ne change plus. Si le PDF est
   re-rendu à chaque consultation depuis les données vivantes, renommer un
   produit six mois plus tard réécrit silencieusement une facture passée.
   → le PDF est **généré une fois, stocké, et jamais régénéré**.
2. **Numérotée sans trou ni doublon.** `referenceCommande` ne convient pas :
   des commandes sont rejetées ou annulées avant paiement, la suite aurait
   des trous. → **séquence dédiée**, allouée dans la transaction du paiement.
3. **Émise par un vendeur identifiable.** C'est la boutique qui vend ;
   SaamBiz héberge. Au Sénégal, une facture porte le NINEA de l'émetteur.

---

## 3. Les décisions qui vous reviennent

### 3.1 — Facture ou reçu ?

Aucune boutique n'a de NINEA dans la base, le champ n'existe pas.

**Proposition :** ajouter `ninea` et `registreCommerce` (facultatifs) à
`Boutique`. Le document s'intitule **« Reçu de commande »** tant qu'ils sont
vides, et **« Facture »** dès qu'ils sont renseignés — même gabarit, même
numérotation, seul le titre et le bloc de mentions changent. Personne n'est
bloqué, et personne n'émet un document qui se prétend ce qu'il n'est pas.

### 3.2 — Qui numérote ?

- **Par vendeur** (`FAC-AUTOURDUSUCRE-2026-0001`) : correct comptablement,
  chaque boutique a sa propre suite. Recommandé.
- **Global SaamBiz** (`FAC-2026-000417`, comme la maquette) : plus simple,
  mais la suite d'une boutique est pleine de trous — ce qui est précisément
  ce qu'un contrôle reproche.

### 3.3 — Quand la facture est-elle émise ?

**Au passage de `statutPaiement` à `paye`**, sur les deux chemins. Pas à la
livraison, pas à l'acceptation.

Cas à trancher : une commande **« à la réception »** n'est payée qu'à la
remise. Le client n'a donc aucun document avant. Faut-il lui délivrer un
**bon de commande** à l'acceptation, remplacé par la facture au paiement ?

### 3.4 — Le remboursement

Un remboursement ne doit **jamais** modifier ni supprimer la facture
d'origine : il émet un **avoir** qui la référence. À faire en v1 ou plus tard.

### 3.5 — Le tableau de bord vendeur web

`Saambiz_Admin_Vendeur` consomme la même API. L'endpoint servira aux deux ;
reste à savoir si l'écran web entre dans ce lot ou dans le suivant.

---

## 4. Architecture proposée

### 4.1 — Le rendu : `pdfkit`

| | pdfkit | puppeteer (HTML→PDF) | @react-pdf |
|---|---|---|---|
| Poids ajouté à l'image Docker | **~2 Mo**, 12 paquets | ~300 Mo (Chromium) + polices | ~30 Mo + React |
| Dépendances système | aucune | nombreuses | aucune |
| Mise en page | primitives, tout est placé | CSS, confortable | JSX |
| Durée de génération | ~30 ms | 300 ms à 2 s, un navigateur par rendu | ~100 ms |

**pdfkit.** La facture est une page fixe : le confort du CSS ne compense pas
l'ajout d'un navigateur dans une image qui se reconstruit **sur place, avec
coupure**, à chaque déploiement. La maquette jointe a été produite avec
pdfkit : ce que vous voyez est ce que le serveur rendra, police comprise
(PlusJakartaSans, déjà dans le dépôt mobile, licence OFL).

### 4.1 bis — Les logos, et ce qu'ils impliquent

Les maquettes portent deux images : le logo SaamBiz, et celui de la boutique.
Ils ne se récupèrent pas de la même façon, et ça compte.

- **Logo SaamBiz** : fichier local, embarqué dans l'image Docker aux deux
  déclinaisons (`logo_clair.png` sur le bandeau sombre, `logo.png` sur fond
  blanc). Aucun aléa.
- **Logo de la boutique** : une URL distante (R2 ou Cloudinary). Le télécharger
  pendant le rendu, c'est accepter qu'un appel réseau décide si la facture est
  émise. Donc : téléchargement **avec délai court**, et à défaut la pastille à
  l'initiale, comme dans l'application. Une facture n'est jamais retardée par
  une image.
- **Et surtout** : les octets du logo sont **embarqués dans le PDF** au moment
  de l'émission. Une boutique qui change de logo l'an prochain ne réécrit pas
  ses factures passées — même raison que l'instantané des prix.

Le `sharp` déjà présent sert à normaliser l'image (taille, format) et à la
désaturer pour le thème noir et blanc.

### 4.1 ter — Les deux thèmes

Le même rendu produit les deux documents, le thème n'étant qu'une palette :

| | Couleur | Noir et blanc |
|---|---|---|
| Usage | consultation à l'écran, pièce jointe | impression, photocopie, télécopie |
| Bandeau | bleu `#01154B`, filet jaune | noir, sans filet |
| Total | bandeau jaune, texte bleu | bandeau noir, texte blanc |
| État du paiement | pastille verte pleine | pastille cerclée |
| Logos | tels quels | désaturés |

Le noir et blanc n'est pas la version couleur dépigmentée : la hiérarchie y
passe par la graisse et les filets. C'est ce qui le rend lisible sur une
photocopieuse de quartier.

### 4.2 — Les données

```
TABLE facture
  id              uuid        PK
  numero          varchar     UNIQUE        -- FAC-…-2026-0001
  commande_id     uuid        UNIQUE  FK    -- une facture par commande
  vendeur_id      uuid        FK
  acheteur_id     uuid        FK  NULL      -- null si commande invitée
  emise_le        timestamptz
  montant_total   numeric
  statut          enum        'emise' | 'annulee'
  avoir_de_id     uuid        NULL FK       -- renseigné sur un avoir
  fichier         varchar                   -- 'prive:factures/…'
  empreinte       char(64)                  -- SHA-256 du PDF
  donnees         jsonb                     -- INSTANTANÉ complet
```

`donnees` est la clé de voûte : nom de la boutique, du client, chaque ligne
avec son prix, les totaux, **tels qu'ils étaient à l'émission**. Le PDF peut
être reconstruit à l'identique si le stockage est perdu, et aucune
modification ultérieure du catalogue ne peut altérer une facture passée.
`empreinte` le prouve.

### 4.3 — Le déclenchement, et pourquoi il est asynchrone

```
paiement confirmé
   │
   ├─ DANS la transaction : allouer le numéro (séquence Postgres)
   │                        créer la ligne facture, statut « en attente »
   │
   └─ APRÈS le commit     : rendre le PDF, l'envoyer sur R2 privé,
                            renseigner fichier + empreinte
```

Générer le PDF **dans** la transaction ferait annuler un encaissement réel
parce qu'une écriture de fichier a échoué. Inacceptable. À l'inverse, si le
rendu échoue, la facture existe en base avec son numéro et l'endpoint la
produit à la première consultation (**réparation paresseuse**). Une panne de
stockage ne perd donc ni paiement ni numéro.

> Accrochage concret : `marquerCommandePayee` a déjà son `t.afterCommit()`
> (ligne 532) — il suffit d'y ajouter l'appel. `confirmerPaiementVendeur`
> n'en a pas : il faudra en poser un, exactement comme on l'a fait ce matin
> pour l'avancement du statut.

### 4.4 — L'accès

```
GET /commandes/:id/facture
    → { numero, emiseLe, montantTotal, url, expireDansSecondes }
```

Le serveur renvoie un **lien signé de 10 minutes**, jamais les octets : c'est
déjà le fonctionnement des pièces d'identité, et ça évite de faire transiter
le PDF par l'API à chaque consultation.

Autorisations : l'acheteur propriétaire, le vendeur de la commande, un
administrateur. Une facture contient le nom, le téléphone et l'adresse du
client — elle ne doit jamais être publique.

**Commandes invitées** (passées depuis la vitrine, sans compte) : pas de
jeton. Elles passeront par la même vérification que le suivi public
(référence + téléphone), sur une route distincte côté `vitrine`.

### 4.5 — Le mobile

Aucune nouvelle dépendance. `UrlExterne.lancer(url)` ouvre le lien signé dans
le visualiseur du système, qui offre déjà « Partager » et « Enregistrer ».

- bouton **« Facture (PDF) »** sur `commande_detail_page.dart`, visible dès
  que `statutPaiement == 'paye'`, pour le client comme pour le vendeur ;
- même bouton sur la carte d'une commande livrée (`commande_card.dart`).

Un lecteur PDF intégré (`flutter_pdfview`, `printing`) demanderait une
dépendance, du code natif des deux côtés et une mise à jour de
`configuration_embarquee_test.dart` : à garder pour une v2, si le visualiseur
du système déçoit à l'usage.

---

## 5. Plan d'exécution

| Lot | Contenu | Dépend de |
|---|---|---|
| **0** | Vos réponses au §3 | — |
| **1** | Migration : table `facture`, séquence, `ninea`/`registreCommerce` sur `Boutique`. Modèle Sequelize. **Attention au piège du 4 décembre : aucun index sur une colonne ajoutée par migration** (`tests/unitaires/indexAvantMigration.test.js` le vérifie) | 0 |
| **2** | `facture.render.js` : fonction **pure** `(donnees) → Buffer`. Testable sans base, sans réseau, sans R2 | 0 |
| **3** | `facture.service.js` : numérotation, instantané, stockage R2, réparation paresseuse | 1, 2 |
| **4** | Accrochage aux deux chemins de paiement, en `afterCommit` | 3 |
| **5** | `GET /commandes/:id/facture` + autorisations + route vitrine pour les commandes invitées | 3 |
| **6** | Mobile : datasource, repository, événement bloc, bouton sur le détail et sur la carte | 5 |
| **7** | Tests : rendu (empreinte stable), numérotation (pas de trou ni de doublon sous concurrence), autorisations (un vendeur ne lit pas la facture d'un autre), immuabilité | 1–6 |
| **8** | *Optionnel* — pièce jointe à l'e-mail de confirmation ; avoirs sur remboursement ; écran du tableau de bord web |

Les lots 1, 2 et 5 sont indépendants et peuvent avancer en parallèle.

---

## 6. Ce que ce plan ne couvre pas

- **La TVA.** Aucun taux n'est calculé nulle part dans le code. Tant qu'aucune
  boutique n'est assujettie, la facture le dit explicitement.
- **Les factures d'abonnement** (SaamBiz → vendeur). `paiement.service.js:179`
  appelle déjà « facture » le reçu d'abonnement : c'est un second type de
  document, avec un autre émetteur. La numérotation proposée lui laisse la
  place, mais il n'est pas traité ici.
- **L'archivage légal** (conservation 10 ans, horodatage opposable). Le
  stockage R2 et l'empreinte SHA-256 en sont la base, pas l'équivalent.
