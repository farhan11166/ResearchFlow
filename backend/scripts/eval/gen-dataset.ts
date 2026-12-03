/**
 * Generate a synthetic evaluation set from the documents in eval/corpus.
 *
 *   npm run eval:gen -- [--answerable 40] [--unanswerable 10] [--seed 42]
 *
 * For each sampled chunk, Gemini writes a question that is answerable ONLY from
 * that chunk (the chunk becomes the retrieval gold label). Unanswerable
 * questions are about topics absent from the corpus, to test refusal behaviour.
 *
 * Synthetic questions are a quick, reproducible signal. For a stricter result,
 * hand-review eval/dataset.json before trusting the numbers.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { AiService } from '../../src/ai/ai.service';
import type { EvalItem } from '../../src/eval/runner';

const CORPUS_DIR = path.join(__dirname, '../../eval/corpus');
const OUT = path.join(__dirname, '../../eval/dataset.json');

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : Number(process.argv[i + 1]);
}

// small seeded PRNG so the same seed gives the same dataset
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseJson(text: string): any {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`No JSON in model output: ${text.slice(0, 120)}`);
  return JSON.parse(m[0]);
}

async function main() {
  const nAnswerable = arg('answerable', 40);
  const nUnanswerable = arg('unanswerable', 10);
  const rand = mulberry32(arg('seed', 42));

  const files = fs.existsSync(CORPUS_DIR)
    ? fs.readdirSync(CORPUS_DIR).filter((f) => f.endsWith('.txt'))
    : [];
  if (files.length === 0) {
    console.error(
      `Put .txt documents in ${CORPUS_DIR} first (e.g. paper text).`,
    );
    process.exit(1);
  }

  const ai = new AiService();
  const chunks: string[] = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(CORPUS_DIR, f), 'utf8');
    chunks.push(...(await ai.chunkText(text)));
  }
  // only chunks with enough substance make good questions
  const usable = chunks.filter((c) => c.trim().length > 400);
  console.log(
    `${files.length} files -> ${chunks.length} chunks (${usable.length} usable)`,
  );

  const shuffled = [...usable].sort(() => rand() - 0.5).slice(0, nAnswerable);
  const model = new GoogleGenerativeAI(
    process.env.GEMINI_API_KEY!.trim(),
  ).getGenerativeModel({
    model: 'gemini-2.0-flash',
  });

  const items: EvalItem[] = [];
  for (const [i, chunk] of shuffled.entries()) {
    const res = await model.generateContent(
      `Read the passage and write ONE specific question that can be answered ONLY from this passage, ` +
        `plus a short reference answer. Do not mention "the passage" or "the text". ` +
        `Reply as JSON: {"question": "...", "answer": "..."}\n\nPASSAGE:\n${chunk}`,
    );
    try {
      const { question, answer } = parseJson(res.response.text());
      items.push({
        id: `a${i + 1}`,
        type: 'answerable',
        question,
        goldChunk: chunk,
        referenceAnswer: answer,
      });
    } catch (e) {
      console.warn(`skipped chunk ${i}:`, (e as Error).message);
    }
    process.stdout.write(`\ranswerable ${items.length}/${shuffled.length}`);
  }
  console.log();

  const topics = (
    await model.generateContent(
      `Here is a sample of a document collection:\n${usable.slice(0, 3).join('\n---\n').slice(0, 3000)}\n\n` +
        `Write ${nUnanswerable} factual questions about topics that are clearly NOT covered by this collection ` +
        `(different domain). Reply as JSON: {"questions": ["...", "..."]}`,
    )
  ).response.text();
  const qs: string[] = parseJson(topics).questions ?? [];
  qs.slice(0, nUnanswerable).forEach((question, i) =>
    items.push({ id: `u${i + 1}`, type: 'unanswerable', question }),
  );

  fs.writeFileSync(OUT, JSON.stringify(items, null, 2));
  console.log(`Wrote ${items.length} items to ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
