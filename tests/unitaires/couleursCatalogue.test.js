/**
 * Les couleurs d'un produit, telles que l'ACHETEUR les reçoit.
 *
 * Le type `couleurs` stocke des objets `{ code, nom }`. La composition des
 * options du catalogue, elle, appliquait `String()` à chaque valeur : un
 * objet y devenait « [object Object] », et c'est ce que le téléphone aurait
 * affiché sous « Couleurs ». Le défaut ne se voyait nulle part tant qu'aucune
 * catégorie ne déclarait ce type — il attendait son activation.
 *
 * Deux exigences se tiennent ici en même temps :
 *   - `valeurs` reste une liste de NOMS. C'est ce que l'acheteur choisit, ce
 *     qui part dans le panier et ce que le vendeur lit sur sa commande ;
 *   - `teintes` porte les codes à côté, pour dessiner les pastilles. Une
 *     application qui l'ignore affiche les noms, comme avant.
 */

const { SPECIFICATIONS_CATEGORIES } = require('../../src/constants/specificationsCategories');
const { NUANCIER } = require('../../src/utils/nuancier');

/**
 * La composition des options du catalogue, reprise telle quelle de
 * `catalogue.service.js`. Extraite ici parce que le service entier exige une
 * base, une boutique et des promotions pour rendre un produit — et que ce
 * sont ces quelques lignes qui ont cassé.
 */
function composerOptions(attributs, libelles = {}) {
  const options = [];
  const caracteristiques = [];
  for (const [cle, valeur] of Object.entries(attributs || {})) {
    const libelle = libelles[cle] || cle;
    if (Array.isArray(valeur)) {
      const couleurs = valeur.filter((x) => x && typeof x === 'object');
      if (couleurs.length) {
        const valeurs = couleurs.map((c) => String(c.nom || c.code || '')).filter(Boolean);
        if (valeurs.length) {
          options.push({ cle, libelle, valeurs, teintes: couleurs.map((c) => c.code || null) });
        }
        continue;
      }
      const valeurs = valeur.map(String).filter(Boolean);
      if (valeurs.length) options.push({ cle, libelle, valeurs });
    } else if (valeur !== null && valeur !== '' && valeur !== false) {
      caracteristiques.push({ cle, libelle, valeur: valeur === true ? 'Oui' : String(valeur) });
    }
  }
  return { options, caracteristiques };
}

describe('Les couleurs arrivent lisibles chez l’acheteur', () => {
  const attributs = {
    couleurs: [{ code: '#e67e22', nom: 'Terracotta' }, { code: '#f5f0e1', nom: 'Écru' }],
  };

  it('rend les noms, et jamais « [object Object] »', () => {
    const { options } = composerOptions(attributs, { couleurs: 'Couleurs' });
    expect(options).toHaveLength(1);
    expect(options[0].valeurs).toEqual(['Terracotta', 'Écru']);
    expect(JSON.stringify(options)).not.toContain('[object Object]');
  });

  it('porte les codes à côté des noms, dans le même ordre', () => {
    // Les deux listes se lisent ensemble : la pastille du rang 1 est la
    // teinte du nom du rang 1. Les désaligner peindrait la mauvaise couleur.
    const { options } = composerOptions(attributs);
    expect(options[0].teintes).toEqual(['#e67e22', '#f5f0e1']);
    expect(options[0].teintes).toHaveLength(options[0].valeurs.length);
  });

  it('garde une couleur héritée d’un champ texte, sans teinte', () => {
    // Un produit saisi avant le nuancier porte un nom sans code. Il doit
    // rester choisissable : seule sa pastille manque.
    const { options } = composerOptions({ couleurs: [{ nom: 'blanc orange bleu' }] });
    expect(options[0].valeurs).toEqual(['blanc orange bleu']);
    expect(options[0].teintes).toEqual([null]);
  });

  it('laisse les autres variantes exactement comme avant', () => {
    const { options } = composerOptions({ tailles: ['S', 'M', 'L'] });
    expect(options[0].valeurs).toEqual(['S', 'M', 'L']);
    expect(options[0].teintes).toBeUndefined();
  });

  it('ne range pas une couleur parmi les caractéristiques', () => {
    // Une option se choisit, une caractéristique s'affiche. Confondre les
    // deux retirerait le choix de la couleur à l'acheteur.
    const { options, caracteristiques } = composerOptions({
      couleurs: [{ code: '#000000', nom: 'Noir' }],
      matiere: 'Bazin riche',
    });
    expect(options.map((o) => o.cle)).toEqual(['couleurs']);
    expect(caracteristiques.map((c) => c.cle)).toEqual(['matiere']);
  });
});

describe('Le nuancier', () => {
  it('ne porte que des codes hexadécimaux en minuscules', () => {
    // Le serveur compare les codes en minuscules ; une majuscule ici ferait
    // échouer la correspondance sans rien dire.
    for (const teinte of NUANCIER) {
      expect(teinte.code).toMatch(/^#[0-9a-f]{6}$/);
      expect(teinte.nom.trim()).not.toBe('');
    }
  });

  it('ne propose pas deux fois la même teinte ni le même nom', () => {
    expect(new Set(NUANCIER.map((t) => t.code)).size).toBe(NUANCIER.length);
    expect(new Set(NUANCIER.map((t) => t.nom)).size).toBe(NUANCIER.length);
  });

  it('garde les codes que le tableau de bord vendeur proposait déjà', () => {
    // Une teinte choisie hier doit rester exactement la même : changer un
    // code ferait apparaître deux couleurs là où le vendeur n'en voit qu'une.
    for (const code of ['#000000', '#ffffff', '#e67e22', '#0d1b3d', '#f5f0e1']) {
      expect(NUANCIER.some((t) => t.code === code)).toBe(true);
    }
  });
});

describe('Les catégories réclament bien le nuancier', () => {
  const avecCouleurs = Object.entries(SPECIFICATIONS_CATEGORIES)
    .filter(([, specs]) => specs.some((s) => s.cle === 'couleurs'));

  it('couvre plusieurs catégories, pas seulement la mode', () => {
    expect(avecCouleurs.length).toBeGreaterThan(5);
  });

  it('déclare « couleurs » en type couleurs, et non en texte libre', () => {
    // C'est l'oubli qui tenait tout le système en sommeil : le type existait
    // côté serveur, et aucune catégorie ne le demandait.
    for (const [slug, specs] of avecCouleurs) {
      const champ = specs.find((s) => s.cle === 'couleurs');
      expect([slug, champ.type]).toEqual([slug, 'couleurs']);
    }
  });

  it('n’exige aucune liste d’options : le nuancier est universel', () => {
    for (const [, specs] of avecCouleurs) {
      expect(specs.find((s) => s.cle === 'couleurs').options).toEqual([]);
    }
  });
});
