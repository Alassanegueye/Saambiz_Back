const { DataTypes } = require('sequelize');
const sequelize = require('../config/db');

/**
 * Jetons de rafraîchissement, stockés hashés.
 *
 * Sans cette table, un refresh signé pour sept jours restait valable sept
 * jours quoi qu'il arrive : pas de révocation à la déconnexion, pas de
 * plafond de sessions, aucun moyen de couper l'accès d'un appareil perdu.
 *
 * Le jeton lui-même n'est jamais écrit en base, seulement son SHA-256 : une
 * fuite de la table ne donne donc aucune session utilisable. Le SHA-256 suffit
 * ici, contrairement aux mots de passe — un refresh est déjà une valeur
 * aléatoire de haute entropie, il n'y a rien à deviner par force brute.
 */
const RefreshToken = sequelize.define('RefreshToken', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  utilisateurId: {
    type: DataTypes.UUID,
    allowNull: false,
    field: 'utilisateur_id',
  },
  tokenHash: {
    type: DataTypes.STRING(64),
    allowNull: false,
    field: 'token_hash',
  },
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: false,
    field: 'expires_at',
  },
  // Date de révocation. On garde la ligne au lieu de la supprimer : savoir
  // qu'une session a été révoquée, et quand, sert aux enquêtes.
  revokedAt: {
    type: DataTypes.DATE,
    allowNull: true,
    field: 'revoked_at',
  },
  // Remplacé par une rotation (et non coupé par une déconnexion) : quand, et
  // par quel jeton. Sert au délai de grâce de `faireTourner`.
  rotatedAt: {
    type: DataTypes.DATE,
    allowNull: true,
    field: 'rotated_at',
  },
  remplacePar: {
    type: DataTypes.UUID,
    allowNull: true,
    field: 'remplace_par',
  },
  // FAMILLE : la chaîne de rotations issue d'une même connexion. Une
  // connexion ouvre une famille (la ligne est sa propre racine), chaque
  // rotation reste dedans.
  //
  // Elle existe pour la détection de rejeu. Un jeton déjà consommé qui
  // revient veut dire qu'une copie circule : le refuser ne suffit pas, le
  // voleur garde sa propre session. Il faut révoquer la chaîne — et
  // seulement elle. Sans cette colonne, le seul geste disponible était de
  // révoquer TOUTES les sessions du compte, donc de déconnecter aussi le
  // téléphone et le tableau de bord qui n'ont rien à voir.
  //
  // Nullable : les lignes créées avant la migration n'en ont pas. Le service
  // retombe alors sur leur propre identifiant.
  famille: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  // Contexte de création, utile pour présenter « vos appareils connectés ».
  userAgent: {
    type: DataTypes.STRING(255),
    allowNull: true,
    field: 'user_agent',
  },
  adresseIp: {
    type: DataTypes.STRING(64),
    allowNull: true,
    field: 'adresse_ip',
  },
}, {
  tableName: 'refresh_token',
  freezeTableName: true,
  timestamps: true,
  underscored: true,
  indexes: [
    { fields: ['token_hash'] },      // recherche à chaque rafraîchissement
    { fields: ['utilisateur_id'] },  // plafond de sessions et révocation en masse
    { fields: ['expires_at'] },      // purge par le cron
    { fields: ['famille'] },         // révocation d'une famille sur rejeu détecté
  ],
});

module.exports = RefreshToken;
