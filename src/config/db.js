require('dotenv').config();
const { Sequelize } = require('sequelize');
const logger = require('../utils/logger');

// SSL exigé par tous les PostgreSQL managés (Render, Railway, Neon…).
// `rejectUnauthorized: false` parce que ces hébergeurs signent avec leur
// propre autorité : sans ça, la connexion échoue sur « self signed
// certificate in certificate chain » alors que le chiffrement fonctionne.
const EN_PRODUCTION = process.env.NODE_ENV === 'production';

// Render pose lui-même RENDER=true sur chaque service. On s'en sert pour
// appliquer les contrôles d'hébergement MÊME si NODE_ENV a été oublié dans le
// tableau de bord : c'est exactement le cas qui produisait un
// « SequelizeConnectionRefusedError localhost:5432 » sans autre explication,
// puisque ces contrôles ne s'activaient qu'avec NODE_ENV=production.
const SUR_RENDER = process.env.RENDER === 'true';
const SUR_HEBERGEUR = EN_PRODUCTION || SUR_RENDER;

if (SUR_RENDER && !EN_PRODUCTION) {
  // eslint-disable-next-line no-console -- le logger dépend de la config ; on
  // écrit directement pour que l'avertissement sorte dans les logs Render.
  console.warn(
    '[CONFIG] NODE_ENV ne vaut pas « production » sur Render. Ajoutez '
    + 'NODE_ENV=production dans Environment : sans lui, le SSL vers la base, '
    + 'les contrôles CORS et le masquage des erreurs restent désactivés.',
  );
}

// Déploiement sur VPS : la base est un conteneur PostgreSQL sur le réseau
// Docker interne, jamais exposé (`expose: 5432`, sans `ports:`). L'image
// officielle n'a ni certificat ni SSL activé — exiger le chiffrement y faisait
// échouer le démarrage sur « The server does not support SSL connections »,
// et le seul contournement apparent était de retirer NODE_ENV=production,
// ce qui désactive du même coup la limitation de débit, les contrôles CORS et
// le masquage des erreurs.
//
// DB_SSL=false lève l'exigence. À ne poser que pour une base joignable
// uniquement par un réseau privé : sur un hébergeur managé, laisser la
// variable absente.
const SSL_DESACTIVE = String(process.env.DB_SSL || '').trim().toLowerCase() === 'false';

const dialectOptions = {
  ssl: (SUR_HEBERGEUR && !SSL_DESACTIVE) ? { require: true, rejectUnauthorized: false } : false,

  // Sans cette ligne, AUCUN `RAISE NOTICE` du schéma n'arrive jamais jusqu'ici.
  //
  // Sequelize émet de lui-même `SET client_min_messages TO warning` sur CHAQUE
  // connexion qu'il ouvre (`dialects/postgres/connection-manager.js:171-173`,
  // « warning » étant son défaut). PostgreSQL cesse donc d'envoyer les messages
  // de niveau NOTICE : ils ne sont pas perdus en route, ils ne sont pas émis.
  // C'est pour cela qu'une migration dont `psql` affiche bien le décompte
  // n'affiche rien à travers le runner — et qu'aucun écouteur, où qu'il soit
  // posé, n'aurait pu les rattraper. Mesuré : `SHOW client_min_messages`
  // renvoie « warning » sur une connexion Sequelize, et le `RAISE NOTICE` de
  // `20261204_statut_des_comptes_supprimes.sql` ne produit rien.
  //
  // `notice` rétablit l'envoi ; le tri se fait ensuite dans l'écouteur
  // ci-dessous, pas ici, parce qu'un seuil ne sait pas distinguer un décompte
  // de migration du bavardage de `CREATE TABLE IF NOT EXISTS`.
  clientMinMessages: 'notice',
};

const options = {
  dialect: 'postgres',
  logging: false,
  dialectOptions,
  // Pool réglable par l'environnement (standard SIGN). La bonne taille
  // dépend de l'hébergement : une base Render « starter » accepte peu de
  // connexions, et chaque worker PM2 ouvre son propre pool — 4 workers × 10
  // connexions saturent vite une petite instance. Défauts inchangés.
  pool: {
    max: Number(process.env.DB_POOL_MAX) || 10,
    min: Number(process.env.DB_POOL_MIN) || 0,
    acquire: Number(process.env.DB_POOL_ACQUIRE_MS) || 30000,
    idle: Number(process.env.DB_POOL_IDLE_MS) || 10000,
  },
  define: { freezeTableName: true },
};

// Deux façons de décrire la base, dans cet ordre de priorité :
//
//   1. DATABASE_URL — une seule chaîne. C'est ce que fournissent Render et la
//      plupart des hébergeurs managés ; recopier à la main cinq valeurs depuis
//      leur tableau de bord est le meilleur moyen d'en fausser une et de
//      chercher longtemps pourquoi la connexion est refusée.
//
//   2. DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD — le mode
//      historique, utilisé par docker-compose et le développement local.
//
// DB_PORT était documenté dans .env.example mais n'était passé nulle part :
// Sequelize retombait silencieusement sur 5432. Une base exposée sur un autre
// port échouait donc sans que le réglage prévu pour ça ait le moindre effet.
const urlFournie = (process.env.DATABASE_URL || '').trim();
const hoteFourni = (process.env.DB_HOST || '').trim();

// Sans aucune des deux, Sequelize vise silencieusement `localhost` et la
// connexion est refusée — sur un hébergeur, aucun PostgreSQL n'y écoute. On
// obtient alors un `SequelizeConnectionRefusedError` nu, qui ne dit ni quelle
// adresse a été tentée ni quelle variable manque, et l'on cherche du côté du
// réseau ou du mot de passe pendant que la cause est une variable vide.
if (SUR_HEBERGEUR && !urlFournie && !hoteFourni) {
  throw new Error(
    '[DB] Ni DATABASE_URL ni DB_HOST ne sont définis en production. '
    + "Sans eux la connexion viserait localhost, où rien n'écoute. "
    + "Renseignez DATABASE_URL avec l'adresse interne de votre base "
    + '(Render, Railway, Neon…).',
  );
}

// Un hôte local en production est toujours une erreur de configuration : chez
// un hébergeur managé, la base est un service distinct, joignable par son
// adresse interne. `localhost` y désigne le conteneur applicatif lui-même, où
// aucun PostgreSQL ne tourne.
//
// Le cas vient de la recopie du .env de développement dans le tableau de bord
// de l'hébergeur : DB_HOST=localhost passe le contrôle ci-dessus, puisqu'il
// n'est pas vide, et l'on obtiendrait un refus de connexion sans rapport
// apparent avec une variable mal réglée. Même logique que CORS_ORIGIN, qui
// refuse déjà une origine locale en production.
const _hoteEffectif = urlFournie
  ? (() => { try { return new URL(urlFournie).hostname; } catch { return ''; } })()
  : hoteFourni;

if (SUR_HEBERGEUR && /^(localhost|127\.0\.0\.1|::1|\[::1\])$/.test(_hoteEffectif)) {
  throw new Error(
    `[DB] La base est déclarée sur « ${_hoteEffectif} » en production. `
    + "Chez un hébergeur, localhost désigne le conteneur de l'application, "
    + 'où aucun PostgreSQL ne tourne. Supprimez DB_HOST / DB_PORT / DB_NAME / '
    + "DB_USER / DB_PASSWORD et renseignez DATABASE_URL avec l'adresse interne "
    + 'de votre base.',
  );
}

const sequelize = urlFournie
  ? new Sequelize(urlFournie, options)
  : new Sequelize(
      process.env.DB_NAME,
      process.env.DB_USER,
      process.env.DB_PASSWORD,
      {
        ...options,
        host: hoteFourni || undefined,
        port: Number(process.env.DB_PORT) || 5432,
      },
    );

// Les messages que le schéma envoie lui-même, jusqu'aux journaux.
//
// Le pilote `pg` remet ces messages par un événement `notice` sur la connexion.
// Personne ne l'écoutait : le décompte d'une migration était juste et invisible,
// et un diagnostic qui n'atteint jamais les journaux est pire qu'absent — il
// laisse croire qu'on verra passer le compte.
//
// Pourquoi ici et non dans `migrate.js` : un écouteur ne vaut que pour les
// connexions ouvertes APRÈS lui, et `bootstrap.js` remplit déjà le pool par son
// `sequelize.sync()` (ligne 38) avant de réclamer `./migrate` (ligne 43). Posé
// sur l'instance qui vient de naître, il ne peut pas manquer une connexion.
// Vaut donc pour toute migration, passée comme future, sans rien à penser à
// faire au moment d'en écrire une.
sequelize.addHook('afterConnect', (connexion) => {
  // `connexion` est le client `pg` brut. Garde-fou pour un autre dialecte, ou
  // un client bouchonné en test, qui n'émet pas d'événements.
  if (!connexion || typeof connexion.on !== 'function') return;

  connexion.on('notice', (avis) => {
    const texte = String(avis?.message || '').trim();
    if (!texte) return;

    const severite = String(avis?.severity || '').toUpperCase();
    const code = String(avis?.code || '');

    // LE TRI, ET SA RAISON. `clientMinMessages: 'notice'` fait aussi remonter
    // le bavardage de PostgreSQL sur les `IF NOT EXISTS` — « relation
    // "utilisateur" already exists, skipping ». `sequelize.sync()` en produit
    // un par table à chaque démarrage, et chaque worker PM2 a son pool : ce
    // serait des dizaines de lignes de bruit à chaque boot, dans lesquelles le
    // décompte d'une migration se noierait.
    //
    // Le tri se fait par SQLSTATE et non sur le texte, qui est traduit selon
    // `lc_messages`. Mesuré sur PostgreSQL 16 : un `RAISE NOTICE` porte le code
    // `00000`, un `RAISE WARNING` le code `01000`, tandis que les « already
    // exists, skipping » portent `42P07` (table ou index), `42701` (colonne),
    // `42710` (autre objet). La règle retenue est donc : tout ce qui est au
    // moins WARNING passe, et parmi les NOTICE seules celles que le schéma a
    // écrites exprès — code `00000`.
    const avertissement = severite !== 'NOTICE' && severite !== 'INFO' && severite !== 'LOG'
      && severite !== 'DEBUG';
    if (!avertissement && code !== '00000') return;

    // Appel explicite et non `(x ? logger.warn : logger.info)(…)` : les méthodes
    // de winston s'appuient sur `this`, qu'une référence détachée perd.
    if (avertissement) logger.warn(`[pg] ${texte}`);
    else logger.info(`[pg] ${texte}`);
  });
});

/** Hôte et base visés, sans identifiants — pour les journaux de démarrage. */
sequelize.cible = (() => {
  try {
    if (urlFournie) {
      const u = new URL(urlFournie);
      return `${u.hostname}:${u.port || 5432}/${u.pathname.replace(/^\//, '')}`;
    }
  } catch { /* URL illisible : on retombe sur la description ci-dessous */ }
  const hote = hoteFourni || 'localhost (aucun DB_HOST défini)';
  return `${hote}:${Number(process.env.DB_PORT) || 5432}/${process.env.DB_NAME || '(DB_NAME vide)'}`;
})();

module.exports = sequelize;
