/**
 * Une majuscule au début de chaque nom de produit.
 *
 * Les vendeurs saisissent au clavier du téléphone, le plus souvent tout en
 * minuscules. L'accueil montrait « coffret parfum » à côté de « Robe wax »
 * dans la même rangée, et la grille avait l'air négligée — pour un acheteur
 * qui découvre la boutique, c'est la première impression.
 *
 * La règle est posée à L'ÉCRITURE, sur le modèle : elle vaut donc pour
 * l'application du vendeur, le back-office et tout import, sans qu'aucun
 * écran ait à y penser. Ce que l'affichage reçoit est déjà propre.
 *
 * Ce qu'elle NE fait PAS, et c'est le plus important :
 *   - elle ne met pas une majuscule à chaque mot (« Robe De Soirée En
 *     Coton » n'est pas du français) ;
 *   - elle ne touche pas au reste du nom (« T-shirt NIKE » garde NIKE) ;
 *   - elle laisse tranquille les noms dont la deuxième lettre est déjà une
 *     majuscule : « iPhone », « eSIM », « iMac ».
 */

const {
  formaterNomProduit,
  formaterNomBoutique,
  formaterPrenom,
  formaterNom,
} = require('../../src/utils/formatNoms');

describe('formaterNomProduit', () => {
  it('met une majuscule à la première lettre', () => {
    expect(formaterNomProduit('coffret parfum')).toBe('Coffret parfum');
  });

  it('ne met pas de majuscule aux autres mots', () => {
    // « Robe De Soirée En Coton » : la mise en forme ferait plus de mal que
    // la saisie d'origine.
    expect(formaterNomProduit('robe de soirée en coton'))
      .toBe('Robe de soirée en coton');
  });

  it('laisse le reste du nom intact', () => {
    expect(formaterNomProduit('t-shirt NIKE Dri FIT')).toBe('T-shirt NIKE Dri FIT');
    expect(formaterNomProduit('Robe wax')).toBe('Robe wax');
  });

  it('respecte les noms qui commencent par une minuscule voulue', () => {
    // « IPhone 15 » serait une faute que l'application aurait introduite.
    expect(formaterNomProduit('iPhone 15 Pro')).toBe('iPhone 15 Pro');
    expect(formaterNomProduit('eSIM Orange')).toBe('eSIM Orange');
    expect(formaterNomProduit('iMac')).toBe('iMac');
  });

  it('met la majuscule accentuée', () => {
    expect(formaterNomProduit('éclair au chocolat')).toBe('Éclair au chocolat');
  });

  it('ne force rien sur un nom qui commence par un chiffre', () => {
    expect(formaterNomProduit('3 pièces salon')).toBe('3 pièces salon');
  });

  it('retire les espaces en trop', () => {
    expect(formaterNomProduit('  sac   à main  ')).toBe('Sac à main');
  });

  it('laisse passer ce qui n’est pas du texte', () => {
    // Les validations du modèle refusent un nom vide : ce n'est pas le rôle
    // de la mise en forme.
    expect(formaterNomProduit('')).toBe('');
    expect(formaterNomProduit(null)).toBeNull();
    expect(formaterNomProduit(undefined)).toBeUndefined();
    expect(formaterNomProduit(42)).toBe(42);
  });

  it('ne change rien à un nom déjà correct (rejouable)', () => {
    const deja = 'Coffret parfum';
    expect(formaterNomProduit(formaterNomProduit(deja))).toBe(deja);
  });
});

describe('les autres mises en forme ne changent pas', () => {
  it('le nom de boutique garde sa règle, et gagne la même protection', () => {
    expect(formaterNomBoutique('chez awa')).toBe('Chez awa');
    expect(formaterNomBoutique('SaamBiz Store')).toBe('SaamBiz Store');
    // Avant, « iStore » devenait « IStore ».
    expect(formaterNomBoutique('iStore Dakar')).toBe('iStore Dakar');
  });

  it('le prénom reste en majuscule à chaque mot', () => {
    expect(formaterPrenom('awa fatou')).toBe('Awa Fatou');
    expect(formaterPrenom('jean-pierre')).toBe('Jean-Pierre');
  });

  it('le nom de famille reste tout en majuscules', () => {
    expect(formaterNom('diop')).toBe('DIOP');
  });
});

describe('le modèle Produit applique la règle à l’écriture', () => {
  // Le modèle suffit : il tire `config/db`, qui ne se connecte qu'à la
  // première requête. Aucune base n'est ouverte ici.
  const Produit = require('../../src/models/produit.model');

  const nomApresValidation = async (nom) => {
    const produit = Produit.build({
      nom,
      prix: 1000,
      quantite: 1,
      vendeurId: '11111111-1111-1111-1111-111111111111',
      categorieId: '22222222-2222-2222-2222-222222222222',
    });
    // `beforeValidate` : le crochet que `appliquerFormats` pose, et qui
    // s'exécute sur toute création comme sur toute modification.
    await produit.validate();
    return produit.nom;
  };

  it('à la création', async () => {
    expect(await nomApresValidation('coffret parfum')).toBe('Coffret parfum');
  });

  it('sans défaire les noms déjà bien écrits', async () => {
    expect(await nomApresValidation('iPhone 15 Pro')).toBe('iPhone 15 Pro');
  });

  it('à la modification d’un nom existant', async () => {
    const produit = Produit.build(
      {
        id: '33333333-3333-3333-3333-333333333333',
        nom: 'Coffret parfum',
        prix: 1000,
        quantite: 1,
        // Une instance « déjà en base » ne reçoit pas les valeurs par
        // défaut du modèle : on les pose, sinon la validation s'arrête
        // avant d'avoir regardé le nom.
        nombre_ventes: 0,
        vues: 0,
        vendeurId: '11111111-1111-1111-1111-111111111111',
        categorieId: '22222222-2222-2222-2222-222222222222',
      },
      { isNewRecord: false },
    );
    produit.set('nom', 'nouveau coffret');
    await produit.validate();
    expect(produit.nom).toBe('Nouveau coffret');
  });
});
