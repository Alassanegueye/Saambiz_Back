/**
 * « Près de chez vous » : ce qui décide qu'une boutique y entre.
 *
 * Deux règles, et elles tiennent toute la fonctionnalité :
 *
 *  1. Une boutique n'a de distance que si son vendeur a relevé sa position.
 *     Ce qu'il envoie est donc vérifié à l'écriture : une valeur non
 *     numérique ferait échouer l'insertion, une valeur hors bornes
 *     fausserait toutes les distances affichées aux clients.
 *
 *  2. Hors des grandes villes, la boutique la plus proche peut être à
 *     quarante kilomètres. Un client qui vient d'autoriser sa
 *     géolocalisation doit voir quelque chose : la liste se replie alors
 *     sur les plus proches, et c'est le titre de la section qui dit la
 *     vérité, pas un silence.
 */
jest.mock('../../src/services/stockage/upload.service', () => ({
  uploadImage: jest.fn(),
  deleteImage: jest.fn().mockResolvedValue(undefined),
  estImageMatricielle: jest.fn(),
}));

const AccueilService = require('../../src/services/acheteurs/accueil.service');
const VendeurService = require('../../src/services/vendeurs/vendeur.service');
const { Boutique } = require('../../src/models');

// Dakar, place de l'Indépendance.
const CLIENT = { latitude: 14.6692, longitude: -17.4381 };

/** Une boutique telle que la requête la rend : distance déjà calculée. */
function boutiqueA(distanceKm, nom = 'Chez Fatou') {
  return {
    get: (champ) => (champ === 'distance' ? distanceKm : undefined),
    toJSON: () => ({ id: 'b1', nom, slug: 'chez-fatou', localisation: 'Dakar' }),
  };
}

afterEach(() => jest.restoreAllMocks());

describe('La position d’une boutique est vérifiée avant d’être enregistrée', () => {
  it('accepte des coordonnées valides et les range en nombres', () => {
    // Le formulaire les envoie en multipart : ce sont des chaînes.
    const data = { latitude: '14.6928', longitude: '-17.4467' };
    VendeurService._verifierPositionBoutique(data);
    expect(data).toEqual({ latitude: 14.6928, longitude: -17.4467 });
  });

  it('refuse ce qui n’est pas un nombre, au lieu de le laisser casser l’insertion', () => {
    expect(() => VendeurService._verifierPositionBoutique({ latitude: 'abc' }))
      .toThrow(/position invalide/);
  });

  it('refuse une valeur hors bornes, qui fausserait toutes les distances', () => {
    expect(() => VendeurService._verifierPositionBoutique({ latitude: 999 }))
      .toThrow(/position invalide/);
    expect(() => VendeurService._verifierPositionBoutique({ longitude: -181 }))
      .toThrow(/position invalide/);
  });

  it('efface la position quand le champ est vide, et ignore un champ absent', () => {
    const efface = { latitude: '  ', longitude: null };
    VendeurService._verifierPositionBoutique(efface);
    expect(efface).toEqual({ latitude: null, longitude: null });

    const intact = { nom: 'Chez Fatou' };
    VendeurService._verifierPositionBoutique(intact);
    expect(intact).toEqual({ nom: 'Chez Fatou' });
  });
});

describe('Les boutiques proches', () => {
  it('ne part pas en base sur des coordonnées de client aberrantes', async () => {
    const findAll = jest.spyOn(Boutique, 'findAll');
    expect(await AccueilService._boutiquesProches('abc', '-17.4')).toEqual([]);
    expect(await AccueilService._boutiquesProches(91, 0)).toEqual([]);
    expect(findAll).not.toHaveBeenCalled();
  });

  it('garde celles du rayon et arrondit leur distance à cent mètres', async () => {
    jest.spyOn(Boutique, 'findAll').mockResolvedValue([
      boutiqueA(1.234),
      boutiqueA(42, 'Loin'),
    ]);
    const proches = await AccueilService._boutiquesProches(CLIENT.latitude, CLIENT.longitude);
    expect(proches).toHaveLength(1);
    expect(proches[0].distanceKm).toBe(1.2);
  });

  it('se replie sur les plus proches quand aucune n’est dans le rayon', async () => {
    jest.spyOn(Boutique, 'findAll').mockResolvedValue([
      boutiqueA(38.4, 'Thiès'),
      boutiqueA(61.9, 'Mbour'),
    ]);
    const proches = await AccueilService._boutiquesProches(CLIENT.latitude, CLIENT.longitude);
    // Rien à moins de dix kilomètres, mais le client voit quand même.
    expect(proches.map((b) => b.distanceKm)).toEqual([38.4, 61.9]);
  });

  it('ne renvoie rien quand aucune boutique n’a de position', async () => {
    jest.spyOn(Boutique, 'findAll').mockResolvedValue([]);
    expect(await AccueilService._boutiquesProches(CLIENT.latitude, CLIENT.longitude)).toEqual([]);
  });
});
