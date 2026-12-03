/**
 * Evaluate the real RAG pipeline (chunking -> Gemini embeddings -> Qdrant ->
 * grounded generation) on eval/dataset.json.
 *
 *   npm run eval -- [--k 4] [--retrieve-k 8] [--no-judge] [--limit 20]
 *
 * Requirements: GEMINI_API_KEY in .env and a running Qdrant (docker compose up qdrant).
 * The corpus in eval/corpus is ingested under document ids prefixed "eval:" and
 * removed from Qdrant afterwards, so your real documents are untouched.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { QdrantClient } from '@qdrant/js-client-rest';
import { AiService } from '../../src/ai/ai.service';
import { EvalItem, runEval, toMarkdown, EvalDeps } from '../../src/eval/runner';

const ROOT = path.join(__dirname, '../../eval');
const flag = (n: string) => process.argv.includes(`--${n}`);
const num = (n: string, d: number) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : Number(process.argv[i + 1]);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const datasetPath = path.join(ROOT, 'dataset.json');
  if (!fs.existsSync(datasetPath)) {
    console.error('eval/dataset.json missing. Run `npm run eval:gen` first.');
    process.exit(1);
  }
  let items: EvalItem[] = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
  const limit = num('limit', items.length);
  items = items.slice(0, limit);

  const k = num('k', 4);
  const retrieveK = Math.max(num('retrieve-k', 8), k);

  const ai = new AiService();
  await ai.onModuleInit();
  const qdrant = new QdrantClient({
    url: process.env.QDRANT_URL || 'http://localhost:6333',
  });

  // ---- ingest corpus under eval:* ids ----
  const corpusDir = path.join(ROOT, 'corpus');
  const files = fs.readdirSync(corpusDir).filter((f) => f.endsWith('.txt'));
  const docIds = files.map((f) => `eval:${f}`);
  console.log(`Ingesting ${files.length} corpus files...`);
  for (const [i, f] of files.entries()) {
    await ai.processAndStoreDocument(
      docIds[i],
      fs.readFileSync(path.join(corpusDir, f), 'utf8'),
    );
  }

  const model = new GoogleGenerativeAI(
    process.env.GEMINI_API_KEY!.trim(),
  ).getGenerativeModel({
    model: 'gemini-2.0-flash',
  });

  const deps: EvalDeps = {
    retrieve: async (q, n) => {
      await sleep(250);
      return (await ai.searchSimilarChunks(q, n, docIds)).map((m) => ({
        text: String(m.text),
        documentId: String(m.documentId),
      }));
    },
    generate: async (q, ctx) => {
      await sleep(250);
      return ai.generateAnswer(q, ctx, []);
    },
    judge: flag('no-judge')
      ? undefined
      : async (q, ctx, answer, reference) => {
          await sleep(250);
          const res = await model.generateContent(
            `You are grading a RAG answer. Reply ONLY as JSON {"faithful": boolean, "correct": boolean}.\n` +
              `faithful = every claim in the ANSWER is supported by the CONTEXT.\n` +
              `correct = the ANSWER agrees with the REFERENCE answer in substance.\n\n` +
              `QUESTION: ${q}\n\nCONTEXT:\n${ctx.join('\n---\n')}\n\nANSWER: ${answer}\n\n` +
              `REFERENCE: ${reference ?? 'n/a'}`,
          );
          const m = res.response.text().match(/\{[\s\S]*\}/);
          const j = m ? JSON.parse(m[0]) : {};
          return {
            faithful: Boolean(j.faithful),
            correct: reference ? Boolean(j.correct) : undefined,
          };
        },
  };

  try {
    const { results, summary } = await runEval(
      items,
      deps,
      { k, retrieveK },
      (d, t) => process.stdout.write(`\rEvaluating ${d}/${t}`),
    );
    console.log('\n');
    const md = toMarkdown(summary);
    console.log(md);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
    fs.writeFileSync(
      path.join(ROOT, 'results', `eval-${stamp}.json`),
      JSON.stringify({ summary, results }, null, 2),
    );
    fs.writeFileSync(path.join(ROOT, 'results', `eval-${stamp}.md`), md + '\n');
    console.log(`\nSaved eval/results/eval-${stamp}.{json,md}`);
  } finally {
    // remove the eval corpus from the shared collection
    await qdrant.delete('documents', {
      wait: true,
      filter: { must: [{ key: 'documentId', match: { any: docIds } }] },
    });
    console.log('Cleaned eval documents from Qdrant.');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
