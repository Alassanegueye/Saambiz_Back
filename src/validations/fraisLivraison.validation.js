const Joi = require('joi');

/**
 * Le montant des frais de livraison, en FCFA.
 *
 * Entier : le franc CFA n'a pas de centimes, et « 1500,75 » à la caisse ne
 * veut rien dire.
 *
 * Zéro est accepté : c'est le vendeur qui offre la livraison, et il doit
 * pouvoir l'annoncer. Ce n'est pas la même chose que l'absence de ligne,
 * qui signifie « à convenir » (voir `fraisLivraison.service.js`).
 *
 * Le plafond n'est pas une coquetterie : sans lui, une faute de frappe
 * (un zéro de trop) facturait au client une livraison à 150 000 FCFA sur
 * une commande de 15 000, et personne ne s'en apercevait avant la commande.
 */
const MONTANT_MAX = 100000;

const montant = Joi.number().integer().min(0).max(MONTANT_MAX)
  .required()
  .messages({
    'any.required': 'Indiquez le montant de vos frais de livraison',
    'number.base': 'Le montant doit être un nombre',
    'number.integer': 'Le montant doit être un nombre entier de francs CFA',
    'number.min': 'Le montant ne peut pas être négatif',
    'number.max': `Le montant ne peut pas dépasser ${MONTANT_MAX} FCFA`,
  });

const creerFraisLivraisonSchema = Joi.object({ montant });
const modifierFraisLivraisonSchema = Joi.object({ montant });

module.exports = { creerFraisLivraisonSchema, modifierFraisLivraisonSchema, MONTANT_MAX };
