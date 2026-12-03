# RAG evaluation

Measures the real ResearchFlow pipeline (chunking, Gemini embeddings, Qdrant retrieval,
grounded generation) so that changes like hybrid search or reranking can be compared
with numbers instead of impressions.

## Metrics

| Metric | What it tells you |
|---|---|
| Recall@1 / Recall@k / Recall@8 | How often the chunk that contains the answer is retrieved |
| MRR | How high the gold chunk ranks on average |
| Valid-citation rate | Answerable questions answered with at least one `[Source N]` pointing at a chunk that was actually provided |
| Correct refusal rate | Unanswerable questions where the model says it cannot find the answer |
| False refusal rate | Answerable questions the model wrongly refuses |
| Faithfulness / correctness | LLM-as-a-judge: claims supported by the context / agrees with the reference answer |

## Run it

1. Put the plain-text content of 3 to 5 documents (papers, reports) in `eval/corpus/*.txt`.
2. Start Qdrant and set `GEMINI_API_KEY` in `backend/.env`:
   `docker compose up -d qdrant`
3. Generate a question set from the corpus (synthetic, reproducible with `--seed`):
   `npm run eval:gen -- --answerable 40 --unanswerable 10`
   Hand-review `eval/dataset.json` for a stricter evaluation.
4. Run the evaluation:
   `npm run eval` (use `--no-judge` to skip LLM grading, `--limit 10` for a quick check)

Results are written to `eval/results/eval-<timestamp>.{json,md}`. The eval corpus is
ingested under ids prefixed `eval:` and deleted from Qdrant afterwards, so real
documents are not affected.

## Comparing changes

Run `npm run eval` before and after a change (retrieval method, chunk size, prompt) on
the same `dataset.json` and compare the two result files. Report the delta, and state the
corpus size and that questions were LLM-generated.

The metric and runner code (`src/eval/`) is unit-tested offline (`npm test`) with fake
retrievers and generators; only `npm run eval` and `npm run eval:gen` call external APIs.
