jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  readFileSync: jest.fn(() => Buffer.from('pdf-bytes')),
}));
jest.mock('pdf-parse', () => jest.fn());
jest.mock('tesseract.js', () => ({ recognize: jest.fn() }));
jest.mock('pdf-img-convert', () => ({ convert: jest.fn() }));

import pdfParse from 'pdf-parse';
import * as Tesseract from 'tesseract.js';
import * as pdf2img from 'pdf-img-convert';
import { DocumentsService } from './documents.service';

const file = {
  path: '/uploads/x.pdf',
  originalname: 'x.pdf',
  size: 1234,
  mimetype: 'application/pdf',
} as Express.Multer.File;

describe('DocumentsService', () => {
  let prisma: any;
  let queue: any;
  let service: DocumentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      document: {
        create: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'doc-1', ...data }),
          ),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    queue = { add: jest.fn().mockResolvedValue(undefined) };
    service = new DocumentsService(prisma, {} as any, queue);
  });

  describe('saveDocument', () => {
    it('uses extracted PDF text and skips OCR when the PDF has a text layer', async () => {
      const text = 'A real text layer. '.repeat(10);
      (pdfParse as unknown as jest.Mock).mockResolvedValue({ text });

      const doc = await service.saveDocument(file, 'u1', 'w1');

      expect(pdf2img.convert).not.toHaveBeenCalled();
      expect(Tesseract.recognize).not.toHaveBeenCalled();
      expect(doc.text).toBe(text.trim());
    });

    it('falls back to Tesseract OCR for scanned PDFs (under 50 characters of text)', async () => {
      (pdfParse as unknown as jest.Mock).mockResolvedValue({ text: '  ' });
      (pdf2img.convert as jest.Mock).mockResolvedValue([
        new Uint8Array([1]),
        new Uint8Array([2]),
      ]);
      (Tesseract.recognize as jest.Mock)
        .mockResolvedValueOnce({ data: { text: 'page one' } })
        .mockResolvedValueOnce({ data: { text: 'page two' } });

      const doc = await service.saveDocument(file, 'u1');

      expect(Tesseract.recognize).toHaveBeenCalledTimes(2);
      expect(doc.text).toBe('page one\n\npage two');
    });

    it('stores file metadata, owner and workspace', async () => {
      (pdfParse as unknown as jest.Mock).mockResolvedValue({
        text: 'x'.repeat(100),
      });
      await service.saveDocument(file, 'u1', 'w1');
      expect(prisma.document.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          filename: 'x.pdf',
          size: 1234,
          type: 'application/pdf',
          url: '/uploads/x.pdf',
          userId: 'u1',
          workspaceId: 'w1',
        }),
      });
    });

    it('stores a null workspace when none is given', async () => {
      (pdfParse as unknown as jest.Mock).mockResolvedValue({
        text: 'x'.repeat(100),
      });
      await service.saveDocument(file, 'u1');
      expect(
        prisma.document.create.mock.calls[0][0].data.workspaceId,
      ).toBeNull();
    });

    it('enqueues background processing with 3 attempts and exponential backoff', async () => {
      const text = 'y'.repeat(100);
      (pdfParse as unknown as jest.Mock).mockResolvedValue({ text });

      await service.saveDocument(file, 'u1', 'w1');

      expect(queue.add).toHaveBeenCalledWith(
        'process-document',
        { documentId: 'doc-1', text },
        { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
      );
    });
  });

  describe('getDocuments', () => {
    it("scopes the query to the user's documents", async () => {
      await service.getDocuments('u1');
      expect(prisma.document.findMany.mock.calls[0][0].where).toEqual({
        userId: 'u1',
      });
    });

    it('narrows to a workspace when provided and sorts newest first', async () => {
      await service.getDocuments('u1', 'w1');
      const args = prisma.document.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ userId: 'u1', workspaceId: 'w1' });
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
    });

    it('does not select the extracted text column', async () => {
      await service.getDocuments('u1');
      expect(
        prisma.document.findMany.mock.calls[0][0].select.text,
      ).toBeUndefined();
    });
  });
});
