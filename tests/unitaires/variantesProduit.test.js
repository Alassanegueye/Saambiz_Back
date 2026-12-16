/**
 * Stock par variante : la logique pure.
 *
 * Tout ce qui est ici se teste sans base de données — c'est volontaire. La
 * signature, la correspondance d'une ligne de panier avec sa déclinaison et
 * le contrôle de ce que le vendeur envoie sont les trois endroits où une
 * erreur se paie en survente, et ce sont aussi les trois qu'une base de test
 * masquerait derrière un `findAll`.
 */
const {
  MAX_VARIANTES,
  normaliser,
  signature,
  resoudreVariante,
  valeursDesAttributs,
  preparerVariantes,
  stockTotal,
  stockParValeur,
} = require('../../src/utils/variantes');

const ATTRIBUTS = {
  tailles: ['S', 'M', 'L', 'XL'],
  couleurs: [
    { code: '#f5f0e1', nom: 'Écru' },
    { code: '#c0392b', nom: 'Rouge' },
  ],
  matiere: 'Coton',
};

describe('Normalisation', () => {
  it('rend « Écru » et « ecru » comparables', () => {
    expect(normaliser('Écru')).toBe('ecru');
    expect(normaliser('  ÉCRU ')).toBe('ecru');
    expect(normaliser('Bleu   nuit')).toBe('bleu nuit');
  });

  it('ne rend rien pour le vide', () => {
    expect(normaliser(null)).toBe('');
    expect(normaliser('   ')).toBe('');
  });
});

describe('Signature', () => {
  it('signe les valeurs, triées, et pas les clés', () => {
    // C'est tout l'enjeu : le panier garde les LIBELLÉS (« Tailles »,
    // « Couleurs »), les attributs gardent les CLÉS (« tailles »,
    // « couleurs »). Signer les clés obligerait à traîner la table des
    // libellés de la catégorie jusque dans la transaction de commande.
    expect(signature({ tailles: 'M', couleurs: 'Écru' })).toBe('ecru|m');
    expect(signature({ Couleurs: 'ecru', Tailles: 'm' })).toBe('ecru|m');
  });

  it('ignore les valeurs vides', () => {
    expect(signature({ tailles: 'M', couleurs: '' })).toBe('m');
  });

  it('lit le nom d\'une couleur donnée en objet', () => {
    expect(signature({ couleurs: { code: '#f5f0e1', nom: 'Écru' } })).toBe('ecru');
  });
});

describe('Retrouver la déclinaison d\'une ligne', () => {
  const variantes = [
    { id: 'v1', combinaison: { tailles: 'M', couleurs: 'Écru' } },
    { id: 'v2', combinaison: { tailles: 'XL', couleurs: 'Rouge' } },
  ];

  it('rapproche les libellés du panier des clés du produit', () => {
    const trouvee = resoudreVariante(variantes, { Tailles: 'M', Couleurs: 'Écru' });
    expect(trouvee.id).toBe('v1');
  });

  it('se moque de la casse et des accents', () => {
    expect(resoudreVariante(variantes, { t: 'xl', c: 'rouge' }).id).toBe('v2');
  });

  it('ne rend rien quand la combinaison n\'existe pas', () => {
    expect(resoudreVariante(variantes, { Tailles: 'S', Couleurs: 'Écru' })).toBeNull();
  });

  it('ne rend rien quand le produit n\'a aucune variante', () => {
    expect(resoudreVariante([], { Tailles: 'M' })).toBeNull();
  });

  it('accepte une ligne plus précise que la variante', () => {
    // Le vendeur ne suit son stock que par taille ; le client, lui, a aussi
    // choisi une couleur. La ligne tombe bien sur la taille.
    const parTaille = [{ id: 'tM', combinaison: { tailles: 'M' } }];
    expect(resoudreVariante(parTaille, { Tailles: 'M', Couleurs: 'Écru' }).id).toBe('tM');
  });

  it('préfère la variante la plus précise', () => {
    const melange = [
      { id: 'large', combinaison: { tailles: 'M' } },
      { id: 'precise', combinaison: { tailles: 'M', couleurs: 'Écru' } },
    ];
    expect(resoudreVariante(melange, { Tailles: 'M', Couleurs: 'Écru' }).id).toBe('precise');
  });

  it('départage deux variantes aussi précises de façon stable', () => {
    // Deux lectures de la même commande doivent imputer la vente au même
    // compteur, sinon l'annulation rendrait le stock ailleurs.
    const ambigu = [
      { id: 'b', combinaison: { couleurs: 'Rouge' } },
      { id: 'a', combinaison: { tailles: 'M' } },
    ];
    const une = resoudreVariante(ambigu, { Tailles: 'M', Couleurs: 'Rouge' });
    const deux = resoudreVariante([...ambigu].reverse(), { Tailles: 'M', Couleurs: 'Rouge' });
    expect(une.id).toBe(deux.id);
  });

  it('ignore une variante sans aucune valeur, qui correspondrait à tout', () => {
    expect(resoudreVariante([{ id: 'vide', combinaison: {} }], { Tailles: 'M' })).toBeNull();
  });
});

describe('Valeurs proposées par la fiche', () => {
  it('ne retient que les listes, et réduit les couleurs à leur nom', () => {
    expect(valeursDesAttributs(ATTRIBUTS)).toEqual({
      tailles: ['S', 'M', 'L', 'XL'],
      couleurs: ['Écru', 'Rouge'],
    });
  });

  it('laisse les caractéristiques de côté', () => {
    // « matiere: Coton » est une information, pas une option à décliner.
    expect(valeursDesAttributs(ATTRIBUTS).matiere).toBeUndefined();
  });
});

describe('Contrôle de ce que le vendeur envoie', () => {
  it('accepte une combinaison valide et calcule sa signature', () => {
    const { variantes, erreurs } = preparerVariantes(ATTRIBUTS, [
      { combinaison: { tailles: 'M', couleurs: 'Écru' }, quantite: 4 },
    ]);
    expect(erreurs).toEqual([]);
    expect(variantes).toEqual([
      { combinaison: { tailles: 'M', couleurs: 'Écru' }, signature: 'ecru|m', quantite: 4 },
    ]);
  });

  it('lit la liste en JSON, puisque le formulaire est en multipart', () => {
    const { variantes } = preparerVariantes(ATTRIBUTS, JSON.stringify([
      { combinaison: { tailles: 'XL' }, quantite: 2 },
    ]));
    expect(variantes).toHaveLength(1);
    expect(variantes[0].signature).toBe('xl');
  });

  it('refuse du JSON illisible plutôt que de l\'ignorer', () => {
    expect(preparerVariantes(ATTRIBUTS, '{pas du json').erreurs)
      .toEqual(['Variantes illisibles.']);
  });

  it('refuse une valeur que le produit ne propose pas', () => {
    // Un stock sur « XXL » quand la fiche ne propose pas XXL est un stock que
    // personne ne pourra jamais acheter. Le vendeur doit l'apprendre tout de
    // suite, pas en lisant ses ventes dans trois semaines.
    const { variantes, erreurs } = preparerVariantes(ATTRIBUTS, [
      { combinaison: { tailles: 'XXL' }, quantite: 3 },
    ]);
    expect(variantes).toBeNull();
    expect(erreurs[0]).toMatch(/ne propose pas/);
  });

  it('refuse deux fois la même combinaison', () => {
    const { erreurs } = preparerVariantes(ATTRIBUTS, [
      { combinaison: { tailles: 'M' }, quantite: 1 },
      { combinaison: { tailles: 'm' }, quantite: 9 },
    ]);
    expect(erreurs[0]).toMatch(/en double/);
  });

  it('refuse une variante sans aucune option', () => {
    expect(preparerVariantes(ATTRIBUTS, [{ combinaison: {}, quantite: 5 }]).erreurs[0])
      .toMatch(/sans aucune option/);
  });

  it('refuse au-delà du plafond, plutôt que de laisser passer un tableur', () => {
    const trop = Array.from({ length: MAX_VARIANTES + 1 }, () => (
      { combinaison: { tailles: 'M' }, quantite: 1 }
    ));
    expect(preparerVariantes(ATTRIBUTS, trop).erreurs[0]).toMatch(/Pas plus de/);
  });

  it('ramène une quantité absurde à zéro sans refuser la fiche', () => {
    const { variantes } = preparerVariantes(ATTRIBUTS, [
      { combinaison: { tailles: 'M' }, quantite: -5 },
      { combinaison: { tailles: 'L' }, quantite: 'beaucoup' },
      { combinaison: { tailles: 'S' }, quantite: '3.7' },
    ]);
    expect(variantes.map((v) => v.quantite)).toEqual([0, 0, 3]);
  });

  it('ne touche à rien quand le vendeur n\'envoie pas de variantes', () => {
    // `undefined` n'est pas `[]` : le premier veut dire « je ne parle pas de
    // ça », le second « je repasse en stock simple ».
    expect(preparerVariantes(ATTRIBUTS, undefined).variantes).toBeNull();
    expect(preparerVariantes(ATTRIBUTS, null).variantes).toBeNull();
    expect(preparerVariantes(ATTRIBUTS, []).variantes).toEqual([]);
  });

  it('garde l\'écriture du vendeur, accents compris', () => {
    const { variantes } = preparerVariantes(ATTRIBUTS, [
      { combinaison: { couleurs: 'écru' }, quantite: 1 },
    ]);
    expect(variantes[0].combinaison.couleurs).toBe('écru');
    expect(variantes[0].signature).toBe('ecru');
  });
});

describe('Stock total', () => {
  it('est la somme des variantes', () => {
    expect(stockTotal([{ quantite: 4 }, { quantite: 2 }, { quantite: 0 }])).toBe(6);
  });

  it('vaut zéro sans variante', () => {
    expect(stockTotal([])).toBe(0);
    expect(stockTotal(null)).toBe(0);
  });
});

describe('Stock par valeur proposée', () => {
  const variantes = [
    { combinaison: { tailles: 'M', couleurs: 'Écru' }, quantite: 2 },
    { combinaison: { tailles: 'M', couleurs: 'Rouge' }, quantite: 0 },
    { combinaison: { tailles: 'XL', couleurs: 'Rouge' }, quantite: 0 },
  ];

  it('cumule toutes les variantes qui portent la valeur', () => {
    // Il reste un « M / Écru », donc « M » est encore achetable.
    expect(stockParValeur(ATTRIBUTS, variantes).M).toBe(2);
  });

  it('dit zéro pour une valeur dont toutes les variantes sont vides', () => {
    expect(stockParValeur(ATTRIBUTS, variantes).XL).toBe(0);
    expect(stockParValeur(ATTRIBUTS, variantes).Rouge).toBe(0);
  });

  it('se tait sur une valeur qu\'aucune variante ne porte', () => {
    // « S » n'est pas en rupture : il n'est pas suivi. Le barrer sur la fiche
    // reviendrait à refuser une vente que le vendeur peut honorer.
    const parValeur = stockParValeur(ATTRIBUTS, variantes);
    expect(parValeur.S).toBeUndefined();
    expect(parValeur.L).toBeUndefined();
  });

  it('ne rend rien quand le produit n\'est pas décliné', () => {
    expect(stockParValeur(ATTRIBUTS, [])).toEqual({});
  });
});
