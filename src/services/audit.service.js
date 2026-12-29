// services/audit.service.js
// Journal d'audit des actions administrateur — ne doit jamais faire planter une action réelle
const { AuditLog, Utilisateur } = require('../models');
const { Op, fn, col, literal } = require('sequelize');
const logger = require('../utils/logger');
const { tracerAction } = require('../utils/journalActions');

class AuditService {

  /**
   * Trace une action dans le journal d'audit — EN BASE ET SUR LA SORTIE
   * STANDARD, les deux, et pour deux raisons différentes.
   *
   * En base : c'est ce que montre le back-office, filtrable par admin, par
   * action et par période. C'est l'outil du quotidien.
   *
   * Sur la sortie standard : c'est ce qui reste quand la base ne répond plus,
   * quand on vient de la restaurer, ou quand la ligne a été effacée. Un seul
   * `tracerAction` ici couvre d'un coup les vingt-six actions tracées par
   * `admin.controller` plus celles de la configuration, du centre d'aide et de
   * la suppression de compte — les instrumenter une par une aurait fait
   * trente appels à maintenir, et le prochain `tracer(...)` ajouté au
   * contrôleur aurait été oublié.
   *
   * Le préfixe est `audit.` et non `admin.` : cette méthode sert aussi à la
   * suppression de compte en libre-service, où l'acteur est l'utilisateur
   * lui-même. `adminId` y désigne alors l'auteur, pas un administrateur —
   * le nom du champ est hérité, on ne le renomme pas ici.
   */
  static async enregistrer({ adminId, action, cible, cibleId, details }) {
    tracerAction(`audit.${action}`, { auteurId: adminId, cible, cibleId, details });

    try {
      await AuditLog.create({ adminId, action, cible, cibleId, details });
    } catch (err) {
      logger.error('audit.service:enregistrer', { message: err.message });
    }
  }

  /**
   * Journal filtrable : administrateur, action, type de cible, période.
   * `du` / `au` : dates ISO (YYYY-MM-DD) incluses.
   */
  static async lister({ page = 1, limit = 20, adminId, action, cible, du, au, recherche } = {}) {
    const where = AuditService._filtres({ adminId, action, cible, du, au, recherche });
    const l = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const p = Math.max(parseInt(page, 10) || 1, 1);

    const { rows, count } = await AuditLog.findAndCountAll({
      where,
      include: [{ model: Utilisateur, as: 'admin', attributes: ['id', 'nom', 'prenom', 'email', 'role'], paranoid: false }],
      order: [['createdAt', 'DESC']],
      limit: l,
      offset: (p - 1) * l,
      // La recherche peut porter sur l'administrateur joint : sans cela,
      // Sequelize limiterait dans une sous-requête où la jointure n'existe pas.
      subQuery: false,
    });

    return { logs: rows, total: count, page: p, pages: Math.ceil(count / l) };
  }

  static _filtres({ adminId, action, cible, du, au, recherche } = {}) {
    const where = {};
    if (adminId) where.adminId = adminId;

    // Recherche libre : l'action, le type d'élément touché, ou le nom de
    // l'administrateur. Sans elle, le back-office ne cherchait que dans la
    // page affichée — dix lignes sur un journal qui en compte des milliers.
    const terme = String(recherche || '').trim();
    if (terme) {
      const motif = `%${terme.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where[Op.or] = [
        { action: { [Op.iLike]: motif } },
        { cible: { [Op.iLike]: motif } },
        { '$admin.nom$': { [Op.iLike]: motif } },
        { '$admin.prenom$': { [Op.iLike]: motif } },
      ];
    }

    if (action) where.action = action.includes('%') ? { [Op.iLike]: action } : { [Op.iLike]: `%${action}%` };
    if (cible) where.cible = cible;
    const debut = du ? new Date(`${du}T00:00:00`) : null;
    const fin = au ? new Date(`${au}T23:59:59.999`) : null;
    if ((debut && !Number.isNaN(debut.getTime())) || (fin && !Number.isNaN(fin.getTime()))) {
      where.createdAt = {};
      if (debut && !Number.isNaN(debut.getTime())) where.createdAt[Op.gte] = debut;
      if (fin && !Number.isNaN(fin.getTime())) where.createdAt[Op.lte] = fin;
    }
    return where;
  }

  /**
   * Vue d'ensemble de l'activité sur la période : chiffres clés et une ligne
   * par administrateur (actions, dernière action, dernière connexion).
   */
  static async resume({ du, au } = {}) {
    const where = AuditService._filtres({ du, au });

    const parAdmin = await AuditLog.findAll({
      where,
      attributes: [
        'adminId',
        [fn('COUNT', col('id')), 'actions'],
        [fn('SUM', literal("CASE WHEN action = 'connexion' THEN 1 ELSE 0 END")), 'connexions'],
        [fn('MAX', col('created_at')), 'derniereAction'],
      ],
      group: ['adminId'],
      raw: true,
    });

    const parType = await AuditLog.findAll({
      where: { ...where, action: { [Op.ne]: 'connexion' } },
      attributes: ['cible', [fn('COUNT', col('id')), 'nombre']],
      group: ['cible'],
      raw: true,
    });

    const admins = await Utilisateur.findAll({
      where: { role: { [Op.in]: ['Admin', 'SuperAdmin'] } },
      attributes: ['id', 'nom', 'prenom', 'email', 'role', 'statut', 'premiereConnexion', 'derniereConnexion'],
      order: [['prenom', 'ASC']],
    });
    const stats = new Map(parAdmin.map((r) => [r.adminId, r]));

    const lignes = admins.map((a) => {
      const st = stats.get(a.id);
      return {
        ...a.toJSON(),
        actions: Number(st?.actions || 0),
        connexions: Number(st?.connexions || 0),
        derniereAction: st?.derniereAction || null,
      };
    }).sort((x, y) => y.actions - x.actions);

    const total = lignes.reduce((t, l) => t + l.actions, 0);
    const connexions = lignes.reduce((t, l) => t + l.connexions, 0);
    const suppressions = await AuditLog.count({ where: { ...where, action: { [Op.iLike]: 'supprimer%' } } });

    return {
      chiffres: {
        actions: total - connexions,
        connexions,
        suppressions,
        adminsActifs: lignes.filter((l) => l.actions > 0).length,
      },
      admins: lignes,
      parType: parType.map((r) => ({ cible: r.cible, nombre: Number(r.nombre) })).sort((x, y) => y.nombre - x.nombre),
    };
  }
}

module.exports = AuditService;
