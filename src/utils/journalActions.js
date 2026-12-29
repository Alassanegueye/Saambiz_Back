// utils/journalActions.js
//
// JOURNAL DES ACTIONS SENSIBLES — la piste qu'on vient chercher à 2 h du matin.
//
// POURQUOI CE FICHIER. Le serveur journalisait déjà deux choses : chaque
// requête HTTP (`http`) et chaque erreur (`erreur_non_geree`,
// `erreur_operationnelle`). C'est le strict minimum, et ça ne répond à aucune
// des questions qu'on se pose vraiment en production :
//
//   « Qui a validé ce virement de 150 000 FCFA, et quand ? »
//   « Cette adresse a-t-elle essuyé dix refus de mot de passe cette nuit ? »
//   « Ce paiement est-il arrivé chez nous, ou s'est-il perdu chez l'opérateur ? »
//   « Qui a supprimé cette boutique ? »
//
// La ligne `http` dit « POST /saambiz/v1/portefeuille/versements/… → 200 en
// 412 ms ». Elle ne dit ni le montant, ni le vendeur, ni l'administrateur, ni
// si c'était un paiement ou un refus. Elle ne permet même pas de distinguer
// une connexion réussie d'une connexion refusée : les deux répondent 200.
//
// CE QUE CE MODULE N'EST PAS. Ce n'est pas le journal d'audit
// (`audit.service.js`), qui écrit en base les actions des administrateurs et
// les montre dans le back-office. Les deux coexistent volontairement et ne
// servent pas au même moment :
//
//   - le journal d'audit en base est consultable, filtrable, et destiné à
//     l'exploitation quotidienne ; il ne couvre QUE l'administration, et il
//     disparaît avec la base ;
//   - celui-ci part sur la sortie standard du serveur, donc dans `pm2 logs` /
//     `docker logs` ; il couvre TOUT (connexions, paiements, commandes,
//     virements, administration) et il survit à une base corrompue, à une
//     restauration, à une suppression — y compris une suppression faite depuis
//     l'application elle-même.
//
// Un attaquant qui obtient un accès à l'API peut effacer une ligne du journal
// d'audit en base. Il ne peut pas rattraper une ligne déjà écrite sur la
// sortie standard et partie chez l'hébergeur.
//
// COMMENT ON LE LIT. Toutes les lignes portent le même message,
// `action_sensible`, et jamais autre chose. C'est délibéré : un seul motif
// suffit pour tout sortir, sans connaître la liste des actions.
//
//   pm2 logs saambiz-back --lines 1000 | grep action_sensible
//   docker logs saambiz-back 2>&1 | grep action_sensible
//
// En production le format est du JSON par ligne, donc `jq` filtre finement :
//
//   docker logs saambiz-back 2>&1 | jq -c 'select(.message=="action_sensible")'
//   … | jq -c 'select(.action|startswith("versement."))'
//   … | jq -c 'select(.action=="connexion.echouee") | {timestamp,ip,raison}'
//
// Le niveau sépare le normal de l'anormal, sans avoir à connaître le sens de
// chaque action : `info` = l'action a eu lieu, `warn` = elle a été refusée,
// a échoué, ou mérite un œil. Une nuit de force brute se voit donc ainsi :
//
//   … | jq -c 'select(.message=="action_sensible" and .level=="warn")'
//
// CE QU'ON N'ÉCRIT JAMAIS. Un journal de production se lit chez l'hébergeur,
// dans les exports, et par toute personne ayant accès au serveur. Il ne doit
// donc porter ni mot de passe, ni jeton, ni code à usage unique — et pas non
// plus l'annuaire des clients de la plateforme. Deux garde-fous :
//
//   1. `nettoyer` retire toute clé dont le nom évoque un secret, même si un
//      appelant distrait lui passe l'objet entier d'une requête ;
//   2. les identifiants personnels (adresse, téléphone) sont masqués par
//      `masquerIdentifiant`. On garde de quoi reconnaître un compte en cas
//      d'incident, pas de quoi reconstituer une base d'adresses.
//
// L'identifiant interne (`utilisateurId`, un UUID) reste en clair : il ne dit
// rien de personnel à lui seul, et c'est lui qui relie les lignes entre elles.
//
// NOMMAGE DES ACTIONS. `domaine.fait_accompli`, en français, au participe
// passé : `connexion.reussie`, `versement.paye`, `commande.annulee`. Le
// domaine en premier pour que `startswith("paiement.")` sorte tout un
// domaine d'un coup. La liste vit dans `docs/journal-actions.md`.
//
// CE MODULE NE DOIT JAMAIS FAIRE ÉCHOUER UNE ACTION RÉELLE. Un virement validé
// puis perdu parce que la journalisation a levé une exception serait un bien
// plus gros problème que l'absence de trace. Tout est donc enveloppé.

const logger = require('./logger');

/** Le seul message émis. Un `grep` dessus sort toute la piste d'audit. */
const MARQUEUR = 'action_sensible';

/**
 * Clés dont la valeur ne doit jamais atteindre un journal.
 *
 * Le test porte sur le NOM de la clé, pas sur la valeur : on ne cherche pas à
 * deviner ce qui ressemble à un secret, on refuse ce qui s'appelle comme un
 * secret. `otp` est volontairement traité comme un mot entier (`\botp\b`) :
 * sans cela il attraperait `cryptomonnaie` ou `optionnel`.
 */
const CLES_INTERDITES = /mot_de_passe|motdepasse|password|secret|token|jeton|authorization|cookie|\botp\b|code_acces|signature|api_?key|cle_?api/i;

/**
 * Clés dont la valeur est masquée d'office, parce qu'elle désigne une
 * personne : adresse, téléphone, ou l'identifiant saisi à la connexion.
 *
 * Le masquage ne doit pas dépendre de la vigilance de l'appelant. Écrit comme
 * une consigne — « pense à appeler `masquerIdentifiant` » — il tient le jour
 * où on l'écrit et cède au premier ajout fait à la hâte, et ce qui part dans
 * un journal n'en revient pas. Il est donc appliqué ici, au passage, que
 * l'appelant y ait pensé ou non.
 *
 * `masquerIdentifiant` est idempotent : masquer deux fois ne dégrade rien, les
 * appels déjà présents dans le code restent corrects.
 */
const CLES_PERSONNELLES = /^(identifiant|email|mail|adresse_?mail|telephone|tel|numero|phone)$/i;

/** Au-delà, une valeur est tronquée : un journal n'est pas un dépotoir. */
const LONGUEUR_MAX = 300;

/**
 * Masque une adresse e-mail ou un numéro de téléphone.
 *
 * Il en reste assez pour reconnaître son propre compte de test ou confirmer
 * à un vendeur au téléphone que c'est bien lui qu'on voit dans le journal,
 * pas assez pour dresser une liste exploitable.
 *
 *   « ousmane.diop@gmail.com »  → « ou***@gmail.com »
 *   « +221771234567 »           → « +221*****4567 »
 *   « 771234567 »               → « *****4567 »
 *
 * Une valeur ni l'un ni l'autre (un identifiant saisi de travers, par
 * exemple) est rendue tronquée : c'est ce que la personne a tapé, et c'est
 * précisément ce qu'on veut voir sur un refus de connexion.
 */
function masquerIdentifiant(valeur) {
  const texte = String(valeur ?? '').trim();
  if (!texte) return null;

  const arobase = texte.indexOf('@');
  if (arobase > 0) {
    const debut = texte.slice(0, Math.min(2, arobase));
    return `${debut}***${texte.slice(arobase)}`.slice(0, LONGUEUR_MAX);
  }

  const chiffres = texte.replace(/[^\d]/g, '');
  if (chiffres.length >= 6) {
    const prefixe = texte.startsWith('+') ? `+${chiffres.slice(0, 3)}` : '';
    return `${prefixe}*****${chiffres.slice(-4)}`;
  }

  return texte.slice(0, 32);
}

/**
 * Retire les secrets, aplatit ce qui doit l'être, jette le vide.
 *
 * Les `undefined` et `null` sont retirés : une ligne JSON lisible vaut mieux
 * qu'une ligne pleine de champs vides, et `jq` distingue mal « absent » de
 * « nul » quand on cherche vite.
 */
function nettoyer(donnees) {
  const sortie = {};
  for (const [cle, valeur] of Object.entries(donnees || {})) {
    if (valeur === undefined || valeur === null || valeur === '') continue;
    // UN BOOLÉEN NE PEUT RIEN RÉVÉLER, quel que soit le nom de sa clé.
    // `signaturePresente: true` dit si l'en-tête de signature était là — une
    // information de diagnostic précieuse (en-tête absent = émetteur mal
    // configuré ; en-tête présent mais faux = clé désynchronisée ou fausse
    // notification) — et le filtre par nom la remplaçait par « [masqué] »,
    // à cause du mot « signature ». Le filtre est là pour les VALEURS
    // secrètes ; `true` et `false` n'en sont jamais.
    if (CLES_INTERDITES.test(cle) && typeof valeur !== 'boolean') {
      sortie[cle] = '[masqué]';
      continue;
    }
    if (CLES_PERSONNELLES.test(cle)) {
      // `masquerIdentifiant` rend `null` sur une valeur vide : on n'écrit
      // alors rien, comme pour les autres champs vides juste au-dessus.
      const masque = masquerIdentifiant(valeur);
      if (masque) sortie[cle] = masque;
      continue;
    }
    if (typeof valeur === 'string') {
      sortie[cle] = valeur.length > LONGUEUR_MAX ? `${valeur.slice(0, LONGUEUR_MAX)}…` : valeur;
    } else if (typeof valeur === 'number' || typeof valeur === 'boolean') {
      sortie[cle] = valeur;
    } else if (valeur instanceof Date) {
      sortie[cle] = valeur.toISOString();
    } else {
      // Un objet ou un tableau : on le laisse passer, mais sérialisé et borné.
      // Sans borne, un `details` contenant une commande entière noierait la
      // ligne et, avec elle, toutes les autres.
      try {
        const texte = JSON.stringify(valeur);
        sortie[cle] = texte.length > LONGUEUR_MAX ? `${texte.slice(0, LONGUEUR_MAX)}…` : texte;
      } catch {
        sortie[cle] = '[illisible]';
      }
    }
  }
  return sortie;
}

/** Écrit la ligne, quoi qu'il arrive sans jamais lever. */
function ecrire(niveau, action, donnees) {
  try {
    logger[niveau](MARQUEUR, { action, ...nettoyer(donnees) });
  } catch (err) {
    // Dernier recours : si même winston est en panne, l'action reste faite.
    // On ne relance pas, on ne fait pas planter l'appelant.
    try {
      // eslint-disable-next-line no-console
      console.error('[journalActions] ligne perdue', action, err?.message);
    } catch { /* plus rien à tenter */ }
  }
}

/**
 * Une action sensible a eu lieu, normalement.
 *
 * @param {string} action  `domaine.fait_accompli` — voir docs/journal-actions.md
 * @param {object} donnees contexte utile au diagnostic (identifiants, montants,
 *                         méthode, IP…). Les secrets y sont masqués d'office.
 */
function tracerAction(action, donnees = {}) {
  ecrire('info', action, donnees);
}

/**
 * Une action sensible a été refusée, a échoué, ou mérite un œil.
 *
 * Même marqueur, niveau `warn` : les deux sortent du même `grep`, et le
 * niveau suffit à isoler ce qui cloche sans connaître la liste des actions.
 * Toujours accompagner d'un champ `raison` — c'est la première chose qu'on
 * cherche en lisant un refus.
 */
function tracerAlerte(action, donnees = {}) {
  ecrire('warn', action, donnees);
}

module.exports = { tracerAction, tracerAlerte, masquerIdentifiant, MARQUEUR };
