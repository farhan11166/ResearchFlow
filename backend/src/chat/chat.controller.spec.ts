jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('./chat.service', () => ({ ChatService: class {} }));
jest.mock('../auth/jwt-auth.guard', () => ({ JwtAuthGuard: class {} }));

import { ChatController } from './chat.controller';

describe('ChatController', () => {
  let ai: any;
  let chat: any;
  let controller: ChatController;
  const req = { user: { id: 'u1' } };

  beforeEach(() => {
    ai = {
      searchSimilarChunks: jest.fn().mockResolvedValue([
        { score: 0.9, text: 'ctx A', documentId: 'd1' },
        { score: 0.8, text: 'ctx B', documentId: 'd2' },
      ]),
      generateAnswer: jest.fn().mockResolvedValue('final answer'),
      generateAnswerStream: jest.fn(),
    };
    chat = {
      creachat: jest.fn().mockResolvedValue({ id: 'c-new' }),
      savemsg: jest.fn().mockResolvedValue(undefined),
      getHist: jest.fn().mockResolvedValue([{ role: 'USER', content: 'hi' }]),
      getChatDocumentIds: jest.fn().mockResolvedValue(['d1', 'd2']),
    };
    controller = new ChatController(ai, chat);
  });

  describe('sendMessage', () => {
    it('rejects an empty message', async () => {
      await expect(
        controller.sendMessage('', 'w1', 'c1', req),
      ).resolves.toEqual({ error: 'message is required' });
      expect(ai.searchSimilarChunks).not.toHaveBeenCalled();
    });

    it("retrieves only from the chat's own documents, top 4", async () => {
      await controller.sendMessage('What is X?', 'w1', 'c1', req);
      expect(chat.getChatDocumentIds).toHaveBeenCalledWith('c1', 'u1');
      expect(ai.searchSimilarChunks).toHaveBeenCalledWith('What is X?', 4, [
        'd1',
        'd2',
      ]);
    });

    it('passes retrieved text and history to the generator', async () => {
      await controller.sendMessage('What is X?', 'w1', 'c1', req);
      expect(ai.generateAnswer).toHaveBeenCalledWith(
        'What is X?',
        ['ctx A', 'ctx B'],
        [{ role: 'USER', content: 'hi' }],
      );
    });

    it('persists the user message and the AI answer', async () => {
      await controller.sendMessage('What is X?', 'w1', 'c1', req);
      expect(chat.savemsg).toHaveBeenNthCalledWith(
        1,
        'c1',
        'USER',
        'What is X?',
      );
      expect(chat.savemsg).toHaveBeenNthCalledWith(
        2,
        'c1',
        'AI',
        'final answer',
      );
    });

    it('returns the answer, chat id and sources', async () => {
      const result = await controller.sendMessage(
        'What is X?',
        'w1',
        'c1',
        req,
      );
      expect(result.response).toBe('final answer');
      expect(result.chatId).toBe('c1');
      expect(result.sources).toHaveLength(2);
    });

    it('auto-creates a chat session when only a workspace is given', async () => {
      const result = await controller.sendMessage(
        'Hi',
        'w1',
        undefined as any,
        req,
      );
      expect(chat.creachat).toHaveBeenCalledWith('w1', 'u1');
      expect(result.chatId).toBe('c-new');
    });
  });

  describe('sendMsg (SSE stream)', () => {
    const makeRes = () => ({
      setHeader: jest.fn(),
      write: jest.fn(),
      end: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    });

    it('returns 400 when the query is empty', async () => {
      const res = makeRes();
      await controller.sendMsg('c1', '', req, res as any);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('streams chunks as SSE events, then a done event with sources', async () => {
      const res = makeRes();
      ai.generateAnswerStream.mockResolvedValue(
        (async function* () {
          yield { text: () => 'Hello ' };
          yield { text: () => 'world' };
        })(),
      );

      await controller.sendMsg('c1', 'Q?', req, res as any);

      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'text/event-stream',
      );
      const writes = res.write.mock.calls.map((c: any[]) => c[0]);
      expect(writes[0]).toBe('data: {"text":"Hello "}\n\n');
      expect(writes[1]).toBe('data: {"text":"world"}\n\n');
      expect(writes[2]).toContain('"done":true');
      expect(chat.savemsg).toHaveBeenLastCalledWith('c1', 'AI', 'Hello world');
      expect(res.end).toHaveBeenCalled();
    });

    it('emits an error event and still closes the stream on failure', async () => {
      const res = makeRes();
      ai.generateAnswerStream.mockRejectedValue(
        Object.assign(new Error('quota'), { status: 429 }),
      );
      const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

      await controller.sendMsg('c1', 'Q?', req, res as any);

      const last = res.write.mock.calls.at(-1)[0];
      expect(last).toContain('"error":true');
      expect(last).toContain('"status":429');
      expect(res.end).toHaveBeenCalled();
      spy.mockRestore();
    });
  });
});
