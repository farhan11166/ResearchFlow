import {
  hasValidCitations,
  hitAtK,
  isRefusal,
  mean,
  reciprocalRank,
} from './metrics';

export interface EvalItem {
  id: string;
  question: string;
  /** answerable: gold chunk exists. unanswerable: nothing in the corpus answers it. */
  type: 'answerable' | 'unanswerable';
  goldChunk?: string;
  referenceAnswer?: string;
}

export interface Retrieved {
  text: string;
  documentId?: string;
}

export interface Judgement {
  faithful: boolean;
  correct?: boolean;
}

/** Everything the runner needs from the outside world, so it can be tested offline. */
export interface EvalDeps {
  retrieve: (question: string, limit: number) => Promise<Retrieved[]>;
  generate: (question: string, contexts: string[]) => Promise<string>;
  judge?: (
    question: string,
    contexts: string[],
    answer: string,
    referenceAnswer?: string,
  ) => Promise<Judgement>;
}

export interface EvalOptions {
  /** how many chunks are given to the generator (the app uses 4) */
  k: number;
  /** how many chunks to retrieve for ranking metrics (>= k) */
  retrieveK: number;
}

export interface ItemResult {
  id: string;
  type: EvalItem['type'];
  question: string;
  answer: string;
  hitAtK?: number;
  hitAt1?: number;
  rr?: number;
  refused: boolean;
  validCitations: boolean;
  faithful?: boolean;
  correct?: boolean;
}

export interface EvalSummary {
  options: EvalOptions;
  nAnswerable: number;
  nUnanswerable: number;
  recallAt1: number;
  recallAtK: number;
  recallAtRetrieveK: number;
  mrr: number;
  /** answerable questions answered with at least one valid [Source N] citation */
  citationRate: number;
  /** unanswerable questions where the model correctly refused */
  refusalRate: number;
  /** answerable questions the model wrongly refused */
  falseRefusalRate: number;
  faithfulnessRate?: number;
  correctnessRate?: number;
}

export async function runEval(
  items: EvalItem[],
  deps: EvalDeps,
  opts: EvalOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ results: ItemResult[]; summary: EvalSummary }> {
  const results: ItemResult[] = [];

  for (const [i, item] of items.entries()) {
    const retrieved = await deps.retrieve(item.question, opts.retrieveK);
    const texts = retrieved.map((r) => r.text);
    const contexts = texts.slice(0, opts.k);
    const answer = await deps.generate(item.question, contexts);

    const result: ItemResult = {
      id: item.id,
      type: item.type,
      question: item.question,
      answer,
      refused: isRefusal(answer),
      validCitations: hasValidCitations(answer, contexts.length),
    };

    if (item.type === 'answerable' && item.goldChunk) {
      result.hitAt1 = hitAtK(texts, item.goldChunk, 1);
      result.hitAtK = hitAtK(texts, item.goldChunk, opts.k);
      result.rr = reciprocalRank(texts, item.goldChunk);
    }

    if (deps.judge && !result.refused) {
      const j = await deps.judge(
        item.question,
        contexts,
        answer,
        item.referenceAnswer,
      );
      result.faithful = j.faithful;
      result.correct = j.correct;
    }

    results.push(result);
    onProgress?.(i + 1, items.length);
  }

  return {
    results,
    summary: summarize(results, items, opts, Boolean(deps.judge)),
  };
}

export function summarize(
  results: ItemResult[],
  items: EvalItem[],
  opts: EvalOptions,
  judged: boolean,
): EvalSummary {
  const answerable = results.filter((r) => r.type === 'answerable');
  const unanswerable = results.filter((r) => r.type === 'unanswerable');
  const scored = answerable.filter((r) => r.hitAtK !== undefined);

  // Re-derive recall@retrieveK from rr (rank is recoverable: rr>0 means retrieved).
  const retrievedAtAll = scored.map((r) => ((r.rr ?? 0) > 0 ? 1 : 0));

  const summary: EvalSummary = {
    options: opts,
    nAnswerable: answerable.length,
    nUnanswerable: unanswerable.length,
    recallAt1: mean(scored.map((r) => r.hitAt1 ?? 0)),
    recallAtK: mean(scored.map((r) => r.hitAtK ?? 0)),
    recallAtRetrieveK: mean(retrievedAtAll),
    mrr: mean(scored.map((r) => r.rr ?? 0)),
    citationRate: mean(
      answerable
        .filter((r) => !r.refused)
        .map((r) => (r.validCitations ? 1 : 0)),
    ),
    refusalRate: mean(unanswerable.map((r) => (r.refused ? 1 : 0))),
    falseRefusalRate: mean(answerable.map((r) => (r.refused ? 1 : 0))),
  };

  if (judged) {
    const judgedAnswerable = answerable.filter((r) => r.faithful !== undefined);
    summary.faithfulnessRate = mean(
      judgedAnswerable.map((r) => (r.faithful ? 1 : 0)),
    );
    const withCorrect = judgedAnswerable.filter((r) => r.correct !== undefined);
    summary.correctnessRate = mean(withCorrect.map((r) => (r.correct ? 1 : 0)));
  }
  void items;
  return summary;
}

export function toMarkdown(summary: EvalSummary): string {
  const p = (x: number) => `${(x * 100).toFixed(1)}%`;
  const rows: [string, string][] = [
    [
      'Answerable / unanswerable questions',
      `${summary.nAnswerable} / ${summary.nUnanswerable}`,
    ],
    ['Recall@1', p(summary.recallAt1)],
    [`Recall@${summary.options.k}`, p(summary.recallAtK)],
    [`Recall@${summary.options.retrieveK}`, p(summary.recallAtRetrieveK)],
    ['MRR', summary.mrr.toFixed(3)],
    ['Valid-citation rate (answerable)', p(summary.citationRate)],
    ['Correct refusal rate (unanswerable)', p(summary.refusalRate)],
    ['False refusal rate (answerable)', p(summary.falseRefusalRate)],
  ];
  if (summary.faithfulnessRate !== undefined)
    rows.push(['Faithfulness (LLM judge)', p(summary.faithfulnessRate)]);
  if (summary.correctnessRate !== undefined)
    rows.push(['Answer correctness (LLM judge)', p(summary.correctnessRate)]);
  return [
    '| Metric | Value |',
    '|---|---|',
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
  ].join('\n');
}
