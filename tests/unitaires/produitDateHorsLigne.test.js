/**
 * La date de mise hors ligne d'un produit, tenue par le modèle.
 *
 * ── POURQUOI ELLE EXISTE ──
 *
 * Le rappel quotidien (`jobs/produitsHorsLigne.job.js`) doit savoir DEPUIS
 * QUAND un produit a quitté la boutique. `updated_at` ne pouvait pas le dire :
 * changer le prix d'un produit hors ligne remettrait le compteur à zéro alors
 * que sa visibilité n'a pas bougé d'un pouce — le vendeur ne serait jamais
 * prévenu, ou prévenu avec deux semaines de retard.
 *
 * ── POURQUOI SUR LE MODÈLE, ET PAS DANS UN SERVICE ──
 *
 * Cinq mains écrivent `disponible` : l'application vendeur, le tableau de bord,
 * la modération qui refuse un produit, la mise en pause de la boutique, et le
 * décrément de stock d'une commande qui tombe à zéro. Une règle posée dans
 * l'une d'elles serait fausse dans les quatre autres.
 */

const sequelize = require('../../src/config/db');
const Produit = require('../../src/models/produit.model');

const unProduit = (champs = {}) => Produit.build({
  nom: 'Robe wax',
  prix: 15000,
  quantite: 4,
  vendeurId: 'v-1',
  categorieId: 'c-1',
  ...champs,
});

describe('Mise hors ligne : la date est posée', () => {
  it('un produit coupé reçoit sa date', async () => {
    const produit = unProduit({ disponible: false });

    await Produit.runHooks('beforeSave', produit);

    expect(produit.indisponibleDepuis).toBeInstanceOf(Date);
  });

  it('une sauvegarde de plus ne décale pas la date', async () => {
    // Le cas qui a motivé la colonne : le vendeur change le prix d'un produit
    // hors ligne depuis trois semaines. Sa date de coupure ne bouge pas, donc
    // son rappel part quand même.
    const dejaCoupe = new Date('2026-12-01T10:00:00Z');
    const produit = unProduit({
      disponible: false,
      indisponibleDepuis: dejaCoupe,
    });

    produit.prix = 12000;
    await Produit.runHooks('beforeSave', produit);

    expect(produit.indisponibleDepuis).toEqual(dejaCoupe);
  });

  it('un produit créé directement hors ligne est daté lui aussi', async () => {
    const produit = unProduit({ disponible: false });

    await Produit.runHooks('beforeBulkCreate', [produit]);

    expect(produit.indisponibleDepuis).toBeInstanceOf(Date);
  });

  it('un produit en ligne n’a pas de date — c’est elle qui dit « hors ligne »', async () => {
    const produit = unProduit({ disponible: true });

    await Produit.runHooks('beforeSave', produit);

    expect(produit.indisponibleDepuis).toBeFalsy();
    // Et le crochet ne la MARQUE pas comme modifiée : écrire
    // `indisponible_depuis = NULL` à chaque sauvegarde d'un produit en ligne
    // ferait une colonne touchée pour rien dans tout le catalogue.
    expect(produit.changed('indisponibleDepuis')).toBe(false);
  });
});

describe('Remise en ligne : la date ET le dernier rappel sont effacés', () => {
  it('le cycle de rappel repart de zéro si le produit est recoupé plus tard', async () => {
    const produit = unProduit({
      disponible: false,
      indisponibleDepuis: new Date('2026-12-01T10:00:00Z'),
      rappelIndisponibleLe: new Date('2026-12-20T08:00:00Z'),
    });

    produit.disponible = true;
    await Produit.runHooks('beforeSave', produit);

    expect(produit.indisponibleDepuis).toBeNull();
    // Sans cet effacement, un produit remis en ligne puis recoupé un mois plus
    // tard resterait « déjà prévenu » et ne vaudrait plus aucun rappel.
    expect(produit.rappelIndisponibleLe).toBeNull();
  });
});

describe('Mise en pause de la boutique : tous les produits d’un coup', () => {
  /** Le SQL réellement produit par un `Produit.update(..., { where })`. */
  async function sqlDe(valeurs, options = {}) {
    const espion = jest.spyOn(sequelize, 'query')
      .mockImplementation(async () => [[], 0]);
    try {
      await Produit.update(valeurs, { where: { vendeurId: 'v-1' }, ...options });
      const premier = espion.mock.calls[0][0];
      return typeof premier === 'string' ? premier : premier.query;
    } finally {
      espion.mockRestore();
    }
  }

  it('la date part dans le SQL — et pas seulement dans le crochet', async () => {
    // LE PIÈGE, vérifié et non supposé : Sequelize construit le SET à partir
    // de `options.fields`, pas de `options.attributes`. Un attribut ajouté par
    // un crochet sans être inscrit dans `fields` est silencieusement jeté. Le
    // SQL sortait `SET "disponible"=$1` et rien d'autre : aucune erreur,
    // aucune trace, et la date n'était jamais posée lors d'une mise en pause.
    const sql = await sqlDe({ disponible: false });

    expect(sql).toContain('"indisponible_depuis"');
  });

  it('COALESCE : une pause ne remet pas à zéro le compteur des produits déjà coupés', async () => {
    // Une pause de boutique touche AUSSI les produits hors ligne depuis trois
    // semaines. Un `NOW()` sec repousserait leur rappel sans aucune raison.
    const sql = await sqlDe({ disponible: false });

    expect(sql).toContain('COALESCE("indisponible_depuis", NOW())');
  });

  it('la réactivation efface la date et le dernier rappel', async () => {
    const sql = await sqlDe({ disponible: true });

    expect(sql).toContain('"indisponible_depuis"');
    expect(sql).toContain('"rappel_indisponible_le"');
    expect(sql).not.toContain('COALESCE');
  });

  it('une écriture qui ne touche pas à la disponibilité est laissée tranquille', async () => {
    // C'est ainsi que le travail de rappel marque ses produits : il écrit
    // `rappel_indisponible_le` seul, et le crochet ne doit surtout pas
    // en profiter pour toucher à la date de coupure.
    const sql = await sqlDe({ rappelIndisponibleLe: new Date() });

    expect(sql).toContain('"rappel_indisponible_le"');
    expect(sql).not.toContain('"indisponible_depuis"');
  });
});
