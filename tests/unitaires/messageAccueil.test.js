/**
 * Le bandeau de connexion vient du serveur, et de lui seul : l'application
 * ne compose plus la phrase. Ce qui compte ici, c'est qu'elle dise à chacun
 * ce qui l'attend de l'autre côté.
 */
const { messageAccueil, TITRE_ACCUEIL } = require('../../src/utils/messageAccueil');

test('un acheteur retrouve son panier et ses commandes', () => {
  expect(messageAccueil({ prenom: 'Balla', role: 'Acheteur' })).toEqual({
    titre: 'Connexion réussie',
    message: 'Bonjour Balla, vos favoris, votre panier et vos commandes vous suivent ici.',
  });
});

test('un vendeur est accueilli par le nom de sa boutique', () => {
  expect(messageAccueil({ prenom: 'Balla', role: 'Vendeur', boutique: 'Chez Balla' }).message)
    .toBe('Bonjour Balla, vos produits et vos commandes vous attendent dans « Chez Balla ».');
});

test('un vendeur sans boutique garde une phrase droite', () => {
  expect(messageAccueil({ prenom: 'Balla', role: 'Vendeur' }).message)
    .toBe('Bonjour Balla, vos produits et vos commandes vous attendent dans votre boutique.');
});

test('une toute première connexion ne promet ni panier ni commandes', () => {
  expect(messageAccueil({ prenom: 'Balla', role: 'Acheteur', premiereConnexion: true }).message)
    .toBe('Bienvenue Balla, votre compte est prêt.');
});

test('sans prénom, la phrase reste lisible — pas de « Bonjour , »', () => {
  const { message } = messageAccueil({ role: 'Acheteur' });
  expect(message).toBe('Bonjour, vos favoris, votre panier et vos commandes vous suivent ici.');
  expect(message).not.toContain(' ,');
});

test('un prénom entouré d’espaces ne les emmène pas dans le bandeau', () => {
  expect(messageAccueil({ prenom: '  Balla  ', role: 'Acheteur' }).message)
    .toBe('Bonjour Balla, vos favoris, votre panier et vos commandes vous suivent ici.');
});

test('le rôle est reconnu quelle que soit sa casse', () => {
  expect(messageAccueil({ prenom: 'Balla', role: 'VENDEUR', boutique: 'Chez Balla' }).message)
    .toContain('« Chez Balla »');
});

test('un administrateur n’entend parler ni de panier ni de favoris', () => {
  const { message } = messageAccueil({ prenom: 'Balla', role: 'Admin' });
  expect(message).toBe("Bonjour Balla, votre espace d'administration est ouvert.");
  expect(message).not.toContain('panier');
});

test('le titre est toujours celui que l’application affiche en gras', () => {
  expect(TITRE_ACCUEIL).toBe('Connexion réussie');
  expect(messageAccueil({ prenom: 'Balla', role: 'Vendeur' }).titre).toBe(TITRE_ACCUEIL);
  expect(messageAccueil().titre).toBe(TITRE_ACCUEIL);
});
