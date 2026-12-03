import {
  goldRank,
  hasValidCitations,
  hitAtK,
  isRefusal,
  reciprocalRank,
} from './metrics';
import { EvalItem, runEval, toMarkdown } from './runner';

describe('retrieval metrics', () => {
  const retrieved = ['chunk a', 'chunk b', 'chunk c', 'chunk d'];

  it('finds the 1-based rank of the gold chunk', () => {
    expect(goldRank(retrieved, 'chunk c')).toBe(3);
    expect(goldRank(retrieved, 'missing')).toBe(0);
  });

  it('ignores whitespace differences when matching', () => {
    expect(goldRank(['hello   world\n'], 'hello world')).toBe(1);
  });

  it('computes hit@k', () => {
    expect(hitAtK(retrieved, 'chunk c', 2)).toBe(0);
    expect(hitAtK(retrieved, 'chunk c', 3)).toBe(1);
    expect(hitAtK(retrieved, 'missing', 4)).toBe(0);
  });

  it('computes reciprocal rank', () => {
    expect(reciprocalRank(retrieved, 'chunk a')).toBe(1);
    expect(reciprocalRank(retrieved, 'chunk d')).toBe(0.25);
    expect(reciprocalRank(retrieved, 'missing')).toBe(0);
  });
});

describe('answer metrics', () => {
  it('detects the refusal phrase case-insensitively', () => {
    expect(
      isRefusal('I cannot find the answer in the provided documents.'),
    ).toBe(true);
    expect(
      isRefusal('I CANNOT FIND THE ANSWER IN THE PROVIDED DOCUMENTS'),
    ).toBe(true);
    expect(isRefusal('The answer is 42 [Source 1].')).toBe(false);
  });

  it('requires at least one citation', () => {
    expect(hasValidCitations('No citations here.', 4)).toBe(false);
  });

  it('accepts citations that point at provided sources', () => {
    expect(hasValidCitations('A [Source 1] and B [Source 3].', 4)).toBe(true);
  });

  it('rejects citations to sources that were never provided', () => {
    expect(hasValidCitations('A [Source 5].', 4)).toBe(false);
    expect(hasValidCitations('A [Source 0].', 4)).toBe(false);
  });
});

describe('runEval', () => {
  const items: EvalItem[] = [
    {
      id: 'q1',
      type: 'answerable',
      question: 'Q1?',
      goldChunk: 'gold-1',
      referenceAnswer: 'r1',
    },
    {
      id: 'q2',
      type: 'answerable',
      question: 'Q2?',
      goldChunk: 'gold-2',
      referenceAnswer: 'r2',
    },
    { id: 'q3', type: 'unanswerable', question: 'Q3?' },
    { id: 'q4', type: 'unanswerable', question: 'Q4?' },
  ];

  // Q1: gold ranked 1st; Q2: gold ranked 6th (outside k=4, inside retrieveK=8)
  const rankings: Record<string, string[]> = {
    'Q1?': ['gold-1', 'x', 'y', 'z', 'w', 'v', 'u', 't'],
    'Q2?': ['x', 'y', 'z', 'w', 'v', 'gold-2', 'u', 't'],
    'Q3?': ['x', 'y', 'z', 'w', 'v', 'u', 't', 's'],
    'Q4?': ['x', 'y', 'z', 'w', 'v', 'u', 't', 's'],
  };

  const deps = {
    retrieve: async (q: string, limit: number) =>
      rankings[q].slice(0, limit).map((text) => ({ text })),
    generate: async (q: string) => {
      if (q === 'Q1?') return 'Grounded answer [Source 1].';
      if (q === 'Q2?')
        return 'I cannot find the answer in the provided documents.';
      if (q === 'Q3?')
        return 'I cannot find the answer in the provided documents.';
      return 'A made-up answer with no citation.'; // Q4 hallucinates
    },
    judge: async (q: string) => ({
      faithful: q === 'Q1?',
      correct: q === 'Q1?',
    }),
  };

  it('aggregates retrieval, refusal, citation and judge metrics', async () => {
    const { summary, results } = await runEval(items, deps, {
      k: 4,
      retrieveK: 8,
    });

    expect(results).toHaveLength(4);
    expect(summary.nAnswerable).toBe(2);
    expect(summary.nUnanswerable).toBe(2);
    expect(summary.recallAt1).toBe(0.5);
    expect(summary.recallAtK).toBe(0.5); // Q2's gold is outside top-4
    expect(summary.recallAtRetrieveK).toBe(1); // but inside top-8
    expect(summary.mrr).toBeCloseTo((1 + 1 / 6) / 2, 5);
    expect(summary.citationRate).toBe(1); // only Q1 answered, and it cited validly
    expect(summary.refusalRate).toBe(0.5); // Q3 refused, Q4 hallucinated
    expect(summary.falseRefusalRate).toBe(0.5); // Q2 wrongly refused
  });

  it('only judges answers that were not refusals', async () => {
    const judge = jest.fn(deps.judge);
    await runEval(items, { ...deps, judge }, { k: 4, retrieveK: 8 });
    expect(judge).toHaveBeenCalledTimes(2); // Q1 and Q4
  });

  it('gives the generator only the top-k chunks', async () => {
    const generate = jest.fn<Promise<string>, [string, string[]]>(
      async () => 'ok [Source 1]',
    );
    await runEval(
      [items[0]],
      { ...deps, generate, judge: undefined },
      { k: 3, retrieveK: 8 },
    );
    expect(generate.mock.calls[0][1]).toEqual(['gold-1', 'x', 'y']);
  });

  it('omits judge metrics when no judge is supplied', async () => {
    const { summary } = await runEval(
      items,
      { ...deps, judge: undefined },
      { k: 4, retrieveK: 8 },
    );
    expect(summary.faithfulnessRate).toBeUndefined();
  });

  it('renders a markdown table', async () => {
    const { summary } = await runEval(items, deps, { k: 4, retrieveK: 8 });
    const md = toMarkdown(summary);
    expect(md).toContain('| Recall@4 | 50.0% |');
    expect(md).toContain('| MRR |');
  });
});
