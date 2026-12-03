jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ChatService } from './chat.service';

describe('ChatService', () => {
  let prisma: any;
  let service: ChatService;

  beforeEach(() => {
    prisma = {
      workspace: { findUnique: jest.fn() },
      chat: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
      message: { findMany: jest.fn(), create: jest.fn() },
    };
    service = new ChatService(prisma);
  });

  describe('creachat', () => {
    it('creates a chat for the workspace owner', async () => {
      prisma.workspace.findUnique.mockResolvedValue({ id: 'w1', userId: 'u1' });
      prisma.chat.create.mockResolvedValue({ id: 'c1' });
      await service.creachat('w1', 'u1', 'My chat');
      expect(prisma.chat.create).toHaveBeenCalledWith({
        data: { workspaceId: 'w1', title: 'My chat' },
      });
    });

    it('defaults the title to "New chat"', async () => {
      prisma.workspace.findUnique.mockResolvedValue({ id: 'w1', userId: 'u1' });
      await service.creachat('w1', 'u1');
      expect(prisma.chat.create).toHaveBeenCalledWith({
        data: { workspaceId: 'w1', title: 'New chat' },
      });
    });

    it('throws NotFound for an unknown workspace', async () => {
      prisma.workspace.findUnique.mockResolvedValue(null);
      await expect(service.creachat('nope', 'u1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws Forbidden when the workspace belongs to someone else', async () => {
      prisma.workspace.findUnique.mockResolvedValue({
        id: 'w1',
        userId: 'other',
      });
      await expect(service.creachat('w1', 'u1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.chat.create).not.toHaveBeenCalled();
    });
  });

  describe('getChatDocumentIds', () => {
    const chatFor = (ownerId: string) => ({
      id: 'c1',
      workspace: { userId: ownerId, documents: [{ id: 'd1' }, { id: 'd2' }] },
    });

    it("returns only the ids of the chat's workspace documents", async () => {
      prisma.chat.findUnique.mockResolvedValue(chatFor('u1'));
      await expect(service.getChatDocumentIds('c1', 'u1')).resolves.toEqual([
        'd1',
        'd2',
      ]);
    });

    it('throws NotFound for an unknown chat', async () => {
      prisma.chat.findUnique.mockResolvedValue(null);
      await expect(
        service.getChatDocumentIds('c1', 'u1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("does not expose another user's documents", async () => {
      prisma.chat.findUnique.mockResolvedValue(chatFor('owner'));
      await expect(
        service.getChatDocumentIds('c1', 'intruder'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('getWorkspaceChats', () => {
    it('lists chats newest first for the owner', async () => {
      prisma.workspace.findUnique.mockResolvedValue({ id: 'w1', userId: 'u1' });
      prisma.chat.findMany.mockResolvedValue([]);
      await service.getWorkspaceChats('w1', 'u1');
      expect(prisma.chat.findMany).toHaveBeenCalledWith({
        where: { workspaceId: 'w1' },
        orderBy: { createdAt: 'desc' },
      });
    });

    it('blocks non-owners', async () => {
      prisma.workspace.findUnique.mockResolvedValue({
        id: 'w1',
        userId: 'other',
      });
      await expect(
        service.getWorkspaceChats('w1', 'u1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('savemsg', () => {
    it('stores a message with its role', async () => {
      await service.savemsg('c1', 'USER', 'hello');
      expect(prisma.message.create).toHaveBeenCalledWith({
        data: { chatId: 'c1', role: 'USER', content: 'hello' },
      });
    });
  });

  describe('getHist', () => {
    // The prompt is built from the *most recent* turns, so history must
    // return the latest 10 messages, oldest-to-newest.
    it('returns the most recent 10 messages in chronological order', async () => {
      const all = Array.from({ length: 25 }, (_, i) => ({
        id: `m${i + 1}`,
        createdAt: i + 1,
      }));
      prisma.message.findMany.mockImplementation(({ orderBy, take }: any) => {
        const sorted = [...all].sort((a, b) =>
          orderBy.createdAt === 'asc'
            ? a.createdAt - b.createdAt
            : b.createdAt - a.createdAt,
        );
        return Promise.resolve(sorted.slice(0, take));
      });

      const history = await service.getHist('c1');

      expect(history).toHaveLength(10);
      expect(history.map((m: any) => m.id)).toEqual([
        'm16',
        'm17',
        'm18',
        'm19',
        'm20',
        'm21',
        'm22',
        'm23',
        'm24',
        'm25',
      ]);
    });
  });
});
