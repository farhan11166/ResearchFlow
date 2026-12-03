/**
 * Pure, dependency-free metric helpers for the RAG evaluation harness.
 * Retrieval is scored at chunk level: a hit means the gold chunk's text is
 * among the retrieved chunks.
 */

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 1-based rank of the gold chunk in the retrieved list, or 0 if absent. */
export function goldRank(retrieved: string[], goldChunk: string): number {
  const gold = norm(goldChunk);
  const idx = retrieved.findIndex((t) => norm(t) === gold);
  return idx === -1 ? 0 : idx + 1;
}

/** 1 if the gold chunk is within the top-k retrieved chunks, else 0. */
export function hitAtK(
  retrieved: string[],
  goldChunk: string,
  k: number,
): number {
  const rank = goldRank(retrieved, goldChunk);
  return rank >= 1 && rank <= k ? 1 : 0;
}

/** Reciprocal rank of the gold chunk (0 when it was not retrieved). */
export function reciprocalRank(retrieved: string[], goldChunk: string): number {
  const rank = goldRank(retrieved, goldChunk);
  return rank === 0 ? 0 : 1 / rank;
}

export const REFUSAL_PHRASE =
  'cannot find the answer in the provided documents';

/** True when the model declined to answer from the supplied context. */
export function isRefusal(answer: string): boolean {
  return answer.toLowerCase().includes(REFUSAL_PHRASE);
}

/**
 * True when the answer cites at least one source and every citation
 * [Source N] refers to a context chunk that was actually provided.
 */
export function hasValidCitations(answer: string, numSources: number): boolean {
  const cited = [...answer.matchAll(/\[Source (\d+)\]/g)].map((m) =>
    Number(m[1]),
  );
  return cited.length > 0 && cited.every((n) => n >= 1 && n <= numSources);
}

export const mean = (xs: number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;

export const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
