const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');
const { videoPublique } = require('../utils/video');
const User = require('./utilisateur.model');
const Categorie = require('./categorie.model');

const Produit = sequelize.define('Produit', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  nom: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true,
  },
  prix: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  // Prix barré / promotionnel (facultatif). Si défini et < prix, le produit est en promo.
  prix_promo: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  },
  /**
   * Prix d'AFFICHAGE dans d'autres devises : [{ devise: 'EUR', prix: 12.5 }].
   *
   * Pour le client de la diaspora qui lit un prix en francs sans savoir ce
   * qu'il vaut chez lui. Le vendeur saisit chaque montant à la main, et
   * `prix` reste seul à décider de ce qui est encaissé : panier, commande,
   * paiement et facture ne regardent jamais cette colonne. Voir
   * `utils/devises.js`, qui tient la liste des devises permises.
   */
  prix_devises: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  quantite: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  image: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  // Marque du produit (facultatif)
  marque: {
    type: DataTypes.STRING,
    allowNull: true,
  },

  /**
   * Le code-barres de l'article : EAN-13, UPC-A, ou ce que le vendeur a
   * scanné.
   *
   * ── POURQUOI IL N'EST PAS UNIQUE ──
   *
   * La tentation serait de poser une contrainte d'unicité. Elle serait
   * fausse : un code-barres identifie un PRODUIT DU FABRICANT, pas l'article
   * d'un commerçant. Deux boutiques qui vendent la même bouteille d'huile
   * portent légitimement le même code, et le leur interdire reviendrait à
   * réserver chaque référence du monde au premier vendeur qui l'a saisie.
   *
   * Il n'est unique ni globalement, ni même par vendeur : un commerçant peut
   * lister le même article en deux conditionnements.
   *
   * ── À QUOI IL SERT, DONC ──
   *
   * À retrouver un article d'un coup de caméra, chez le vendeur comme chez
   * l'acheteur, au lieu de le chercher par son nom. C'est un raccourci, pas
   * une clé.
   *
   * L'index est posé par la migration, PAS ici : `bootstrap.js` appelle
   * `sync()` avant `migrate()`, et `sync` réconcilie les index sans ajouter
   * les colonnes. Déclaré ici, le CREATE INDEX partirait sur une base où
   * `code_barres` n'existe pas encore, PostgreSQL refuserait, et le serveur
   * ne démarrerait pas — toute l'API en 502. C'est arrivé pour
   * `refresh_token.famille` du 4 au 6 décembre 2026.
   */
  code_barres: {
    type: DataTypes.STRING(32),
    allowNull: true,
  },
  // Variantes libres définies par le vendeur : { tailles: [...], couleurs: [...], ... }
  attributs: {
    type: DataTypes.JSONB,
    allowNull: true,
  },
  disponible: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  /**
   * Depuis quand ce produit est hors ligne. `null` quand il est en ligne.
   *
   * `updated_at` ne pouvait pas tenir ce rôle : changer le prix d'un produit
   * hors ligne remettrait le compteur à zéro alors que sa visibilité n'a pas
   * bougé d'un pouce. Tenue par les crochets plus bas, jamais à la main.
   */
  indisponibleDepuis: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  /**
   * Dernier rappel envoyé au vendeur au sujet de CE produit.
   *
   * Remise à `null` dès qu'il repasse en ligne : s'il est coupé à nouveau
   * plus tard, le cycle de rappel repart de zéro.
   */
  rappelIndisponibleLe: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  /**
   * La vidéo du produit : UNE colonne pour les deux provenances.
   *
   * Soit un lien vers YouTube, TikTok, Instagram ou Facebook — beaucoup de
   * vendeurs filment déjà leurs produits pour leurs réseaux — soit l'adresse
   * d'un fichier déposé depuis la galerie du téléphone et rangé sur R2.
   *
   * Une seule colonne, parce que la provenance se RELIT (`utils/video.js`, par
   * l'extension et le domaine) au lieu de se stocker : deux colonnes à tenir
   * d'accord finiraient par se contredire, et c'est l'affichage qui mentirait.
   */
  videoUrl: {
    type: DataTypes.STRING(600),
    allowNull: true,
  },
  /**
   * La même vidéo, mise en forme pour les clients : `{ url, source, libelle }`.
   *
   * VIRTUELLE, et c'est le point : elle suit le produit PARTOUT où il est
   * sérialisé — catalogue public, liste du vendeur, back-office — sans qu'un
   * seul de ces endroits ait à connaître la règle qui distingue un fichier
   * d'un lien TikTok. L'écrire à la main dans chaque service, c'était la
   * garantie d'en oublier un, et que la même vidéo s'affiche autrement selon
   * l'écran. Vaut `null` quand il n'y a pas de vidéo.
   */
  video: {
    type: DataTypes.VIRTUAL,
    get() {
      return videoPublique(this.getDataValue('videoUrl'));
    },
  },
  vues: {
    type: DataTypes.INTEGER,
    defaultValue: 0
  },
  // Nombre de ventes (produits vendus) — pour le tri "meilleures ventes"
  nombre_ventes: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  statut: {
    type: DataTypes.ENUM('en_attente', 'approuve', 'rejete'),
    defaultValue: 'approuve',
  },
  vendeurId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'utilisateur',
      key: 'id'
    },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE'
  },
  categorieId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'categorie',
      key: 'id'
    },
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL'
  }
}, {
  tableName: 'produit',
  freezeTableName: true,
  timestamps: true,
  paranoid: true,
  underscored: true,
  // Index sur les colonnes de recherche fréquentes
  indexes: [
    { fields: ['vendeur_id'] },
    { fields: ['categorie_id'] },
    { fields: ['disponible'] },
    { fields: ['vues'] },
  ]
});

// Majuscule initiale sur le nom, à chaque écriture et d'où qu'elle vienne :
// application du vendeur, back-office, import. Le nom n'est plus mis en
// forme à l'affichage — une seule règle, au seul endroit qui écrit.
const { formaterNomProduit, appliquerFormats } = require('../utils/formatNoms');
appliquerFormats(Produit, { nom: formaterNomProduit });

/**
 * ── LA DATE DE MISE HORS LIGNE, TENUE PAR LE MODÈLE ──
 *
 * `indisponible_depuis` est posée ici, et pas dans le service qui coupe
 * l'interrupteur, parce que CINQ mains différentes écrivent `disponible` :
 * l'application vendeur (`toggleDisponibilite`), le tableau de bord, la
 * modération qui refuse un produit, la mise en pause de la boutique, et le
 * décrément de stock d'une commande qui tombe à zéro
 * (`services/commandes/commande.service.js`). Une règle posée dans l'une
 * d'elles serait fausse dans les quatre autres — et le travail de rappel
 * (`jobs/produitsHorsLigne.job.js`) mesurerait une durée qui ne veut rien dire.
 *
 * La règle, en deux lignes : hors ligne sans date → on date d'aujourd'hui ;
 * remis en ligne → on efface la date ET le dernier rappel, pour que le cycle
 * reparte de zéro si le produit est recoupé plus tard.
 *
 * Idempotent exprès : on ne regarde pas `changed('disponible')` mais l'état
 * obtenu. Une sauvegarde qui ne touche pas à la disponibilité ne décale donc
 * aucune date, et une ligne dont la date manque (produit créé hors ligne,
 * reprise de données ratée) se répare à la première écriture.
 */
function dater(produit) {
  if (produit.disponible === false) {
    if (!produit.indisponibleDepuis) produit.indisponibleDepuis = new Date();
    return;
  }
  if (produit.indisponibleDepuis || produit.rappelIndisponibleLe) {
    produit.indisponibleDepuis = null;
    produit.rappelIndisponibleLe = null;
  }
}

Produit.addHook('beforeSave', dater);
Produit.addHook('beforeBulkCreate', (instances) => instances.forEach(dater));

/**
 * Le même soin pour `Produit.update(..., { where })`, qui ne passe par aucune
 * instance : c'est ainsi que la mise en pause de la boutique coupe tous les
 * produits d'un coup.
 *
 * `COALESCE` plutôt qu'un `NOW()` sec : une pause de boutique touche aussi les
 * produits DÉJÀ hors ligne depuis trois semaines, et leur remettre le compteur
 * à zéro repousserait leur rappel sans raison.
 */
Produit.addHook('beforeBulkUpdate', (options) => {
  const champs = options.attributes;
  if (!champs || champs.disponible === undefined) return;

  if (champs.disponible === false) {
    champs.indisponibleDepuis = sequelize.literal(
      'COALESCE("indisponible_depuis", NOW())'
    );
  } else {
    champs.indisponibleDepuis = null;
    champs.rappelIndisponibleLe = null;
  }

  // ET il faut le dire dans `options.fields`, sinon rien ne part.
  //
  // Vérifié, pas supposé : Sequelize construit le SET à partir de `fields`,
  // pas de `attributes`. Un attribut ajouté par un crochet sans être inscrit
  // ici est silencieusement jeté — le SQL sortait `SET "disponible"=$1` et
  // rien d'autre. Aucune erreur, aucune trace : la date ne serait simplement
  // jamais posée lors d'une mise en pause de boutique.
  if (Array.isArray(options.fields)) {
    for (const champ of ['indisponibleDepuis', 'rappelIndisponibleLe']) {
      if (champs[champ] !== undefined && !options.fields.includes(champ)) {
        options.fields.push(champ);
      }
    }
  }
});

module.exports = Produit;