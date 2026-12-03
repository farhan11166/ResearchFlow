const embedContent = jest.fn();
const generateContent = jest.fn();
const generateContentStream = jest.fn();
const getGenerativeModel = jest.fn(() => ({
  embedContent,
  generateContent,
  generateContentStream,
}));

jest.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: jest
    .fn()
    .mockImplementation(() => ({ getGenerativeModel })),
}));

const getCollections = jest.fn();
const createCollection = jest.fn();
const upsert = jest.fn();
const search = jest.fn();

jest.mock('@qdrant/js-client-rest', () => ({
  QdrantClient: jest.fn().mockImplementation(() => ({
    getCollections,
    createCollection,
    upsert,
    search,
  })),
}));

import { AiService } from './ai.service';

describe('AiService', () => {
  let service: AiService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GEMINI_API_KEY = 'test-key';
    embedContent.mockResolvedValue({ embedding: { values: [0.1, 0.2, 0.3] } });
    service = new AiService();
  });

  it('throws when GEMINI_API_KEY is missing', () => {
    delete process.env.GEMINI_API_KEY;
    expect(() => new AiService()).toThrow('GEMINI_API_KEY is missing');
  });

  describe('onModuleInit', () => {
    it('creates the Qdrant collection with 3072-d cosine vectors when absent', async () => {
      getCollections.mockResolvedValue({ collections: [] });
      await service.onModuleInit();
      expect(createCollection).toHaveBeenCalledWith('documents', {
        vectors: { size: 3072, distance: 'Cosine' },
      });
    });

    it('does not recreate an existing collection', async () => {
      getCollections.mockResolvedValue({
        collections: [{ name: 'documents' }],
      });
      await service.onModuleInit();
      expect(createCollection).not.toHaveBeenCalled();
    });
  });

  describe('chunkText', () => {
    const paragraph =
      'Retrieval augmented generation grounds answers in source documents. ';

    it('splits long text into chunks of at most 1000 characters', async () => {
      const chunks = await service.chunkText(paragraph.repeat(100));
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks)
        expect(chunk.length).toBeLessThanOrEqual(1000);
    });

    it('keeps overlapping context between consecutive chunks', async () => {
      const chunks = await service.chunkText(paragraph.repeat(100));
      const tail = chunks[0].slice(-50);
      expect(chunks[1]).toContain(tail.trim().split(' ').slice(-3).join(' '));
    });

    it('returns a single chunk for short text', async () => {
      const chunks = await service.chunkText('short document');
      expect(chunks).toEqual(['short document']);
    });
  });

  describe('processAndStoreDocument', () => {
    it('embeds every chunk and upserts points tagged with documentId and chunkIndex', async () => {
      const text = 'A sentence about vector search. '.repeat(120);
      const expectedChunks = await service.chunkText(text);

      await service.processAndStoreDocument('doc-1', text);

      expect(embedContent).toHaveBeenCalledTimes(expectedChunks.length);
      expect(upsert).toHaveBeenCalledTimes(1);
      const [collection, body] = upsert.mock.calls[0];
      expect(collection).toBe('documents');
      expect(body.wait).toBe(true);
      expect(body.points).toHaveLength(expectedChunks.length);
      body.points.forEach((p: any, i: number) => {
        expect(p.payload).toEqual({
          documentId: 'doc-1',
          text: expectedChunks[i],
          chunkIndex: i,
        });
        expect(p.vector).toEqual([0.1, 0.2, 0.3]);
      });
    });

    it('uses unique point ids', async () => {
      await service.processAndStoreDocument('doc-1', 'x '.repeat(2000));
      const ids = upsert.mock.calls[0][1].points.map((p: any) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe('searchSimilarChunks', () => {
    beforeEach(() => {
      search.mockResolvedValue([
        { score: 0.9, payload: { text: 'chunk A', documentId: 'doc-1' } },
        { score: 0.7, payload: { text: 'chunk B', documentId: 'doc-2' } },
      ]);
    });

    it('restricts search to the allowed documents (workspace isolation)', async () => {
      await service.searchSimilarChunks('query', 4, ['doc-1', 'doc-2']);
      const [, params] = search.mock.calls[0];
      expect(params.filter).toEqual({
        must: [{ key: 'documentId', match: { any: ['doc-1', 'doc-2'] } }],
      });
      expect(params.limit).toBe(4);
      expect(params.with_payload).toBe(true);
    });

    it('applies no filter when no document ids are supplied', async () => {
      await service.searchSimilarChunks('query');
      expect(search.mock.calls[0][1].filter).toBeUndefined();
      expect(search.mock.calls[0][1].limit).toBe(4);
    });

    it('returns score, text and documentId for each match', async () => {
      const results = await service.searchSimilarChunks('query');
      expect(results).toEqual([
        { score: 0.9, text: 'chunk A', documentId: 'doc-1' },
        { score: 0.7, text: 'chunk B', documentId: 'doc-2' },
      ]);
    });

    it('embeds the query text', async () => {
      await service.searchSimilarChunks('what is RAG?');
      expect(embedContent).toHaveBeenCalledWith('what is RAG?');
    });
  });

  describe('generateAnswer', () => {
    beforeEach(() => {
      generateContent.mockResolvedValue({
        response: { text: () => 'the answer' },
      });
    });

    it('labels context chunks as [Source N] in the prompt', async () => {
      await service.generateAnswer('Q?', ['first chunk', 'second chunk'], []);
      const prompt: string = generateContent.mock.calls[0][0];
      expect(prompt).toContain('[Source 1]\nfirst chunk');
      expect(prompt).toContain('[Source 2]\nsecond chunk');
    });

    it('instructs the model to cite sources and refuse when context is missing', async () => {
      await service.generateAnswer('Q?', ['c'], []);
      const prompt: string = generateContent.mock.calls[0][0];
      expect(prompt).toContain('ONLY the provided document context');
      expect(prompt).toContain('[Source X]');
      expect(prompt).toContain(
        'I cannot find the answer in the provided documents.',
      );
    });

    it('includes prior conversation history', async () => {
      await service.generateAnswer(
        'Q?',
        ['c'],
        [
          { role: 'USER', content: 'earlier question' },
          { role: 'AI', content: 'earlier answer' },
        ],
      );
      const prompt: string = generateContent.mock.calls[0][0];
      expect(prompt).toContain('User: earlier question');
      expect(prompt).toContain('Assistant: earlier answer');
    });

    it('states there is no history for a new conversation', async () => {
      await service.generateAnswer('Q?', ['c'], []);
      expect(generateContent.mock.calls[0][0]).toContain(
        'No previous conversation.',
      );
    });

    it('returns the model text', async () => {
      await expect(service.generateAnswer('Q?', ['c'], [])).resolves.toBe(
        'the answer',
      );
    });
  });

  describe('generateAnswerStream', () => {
    it('returns the model stream with the same grounded prompt', async () => {
      const fakeStream = (async function* () {})();
      generateContentStream.mockResolvedValue({ stream: fakeStream });
      const stream = await service.generateAnswerStream('Q?', ['ctx'], []);
      expect(stream).toBe(fakeStream);
      const prompt: string = generateContentStream.mock.calls[0][0];
      expect(prompt).toContain('[Source 1]\nctx');
      expect(prompt).toContain('USER QUESTION:\nQ?');
    });
  });
});
