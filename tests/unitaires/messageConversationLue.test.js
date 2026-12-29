/**
 * Ouvrir une conversation doit vider sa pastille.
 *
 * Le marquage ne savait traiter qu'un message à la fois et n'était appelé
 * nulle part : le compteur de non-lus restait figé après lecture. Ces tests
 * fixent le contrat du marquage par fil, sur lequel l'application s'appuie.
 */
const MessageService = require('../../src/services/messagerie/message.service');
const { Message } = require('../../src/models');

const MOI = '11111111-1111-4111-8111-111111111111';
const AUTRE = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(Message, 'update').mockResolvedValue([3]);
});

describe('Marquer une conversation lue', () => {
  it('ne touche que les messages reçus de cet interlocuteur, et non lus', async () => {
    const r = await MessageService.marquerConversationLue(MOI, AUTRE);

    expect(Message.update).toHaveBeenCalledWith(
      { lu: true },
      { where: { expediteurId: AUTRE, destinataireId: MOI, lu: false } },
    );
    expect(r).toEqual({
      success: true,
      message: 'Conversation marquée comme lue',
      nombre: 3,
    });
  });

  it('réussit quand le fil était déjà lu : rouvrir une conversation n\'est pas une erreur', async () => {
    Message.update.mockResolvedValue([0]);
    const r = await MessageService.marquerConversationLue(MOI, AUTRE);
    expect(r.success).toBe(true);
    expect(r.nombre).toBe(0);
  });

  it('refuse un identifiant qui n\'est pas un UUID sans interroger la base', async () => {
    const r = await MessageService.marquerConversationLue(MOI, 'conversations');
    expect(r).toEqual({ success: false, message: 'Conversation introuvable' });
    expect(Message.update).not.toHaveBeenCalled();
  });
});
