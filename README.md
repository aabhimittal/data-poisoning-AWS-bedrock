# data-poisoning-AWS-bedrock

LLM-compiled ETL and generative UI on **Amazon Bedrock** (Claude).

Instead of calling an LLM once per record (which hits Bedrock rate limits, costs
scale with data volume, and output is non-deterministic), the LLM **compiles a
natural-language rule into a deterministic transform spec once**, and plain code
executes that spec over every record. The same idea drives the frontend: the LLM
emits a UI spec that a fixed renderer draws.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the design and rationale.

## Quick start

```bash
npm install

# AWS creds in the environment + Bedrock model access for the configured IDs
export AWS_REGION=us-east-1

# CLI: compile a rule, run it over sample data, generate a view
npm run demo

# or with your own rule:
npm run demo -- "Uppercase the country field and compute total = qty * unit_price"

# Web UI (generative frontend): http://localhost:3000
npm run dev
```

## What each piece does

| Path | Role |
| --- | --- |
| `src/infer-schema.ts` | text sample → extraction schema via Bedrock (design-time, cached) |
| `src/extract.ts` | unstructured text → records via Bedrock — the one **runtime** LLM slice, batched + cached |
| `src/compiler.ts` | rule → `TransformSpec` via Bedrock, **cached** |
| `src/executor.ts` | runs a spec over records — **no LLM, no rate limits** |
| `src/load.ts` | in-memory + JSONL sinks behind one `Sink` interface |
| `src/sinks/sqlite.ts` | real database sink on built-in `node:sqlite` (upsert by key) |
| `src/pipeline.ts` | chains Extract → Transform → Load (schema inference optional) |
| `src/ui.ts` | data + intent → `UISpec` via Bedrock, cached |
| `src/gen-components.ts` | **design-time**: Bedrock authors the renderer, validated + checked in |
| `src/pool.ts` | bounded-concurrency map (keeps extraction under the Bedrock quota) |
| `src/bedrock.ts` | the only Bedrock client (Mantle, `anthropic.`-prefixed IDs) |
| `src/cache.ts` | content-addressed disk cache of specs, schemas, extractions |
| `src/server.ts` | stdlib HTTP surface (see below) |
| `web/renderer.js` | the fixed-registry renderer (hand-written baseline) |
| `web/components.manifest.json` | node-type registry the generator reads |
| `web/index.html` | generative-UI page |

Demos: `npm run demo` (structured), `npm run demo:extract` (unstructured →
JSONL), `npm run demo:sqlite` (→ SQLite, queried back), `npm run gen:components`
(Bedrock authors `web/renderer.gen.js`, zero runtime UI calls).

## HTTP API

```
POST /api/compile       { rule, sample }              -> TransformSpec
POST /api/run           { rule, rows }                -> { spec, rows: transformed }
POST /api/infer-schema  { sample }                    -> ExtractTarget
POST /api/extract       { chunks, target? }           -> { target, rows }   (target inferred if omitted)
POST /api/pipeline      { chunks?|rows?, extract?, inferExtract?, rule,
                          loadPath? | sqlite:{path,table?,key?} }
                        -> { spec, extractTarget?, extracted, loaded, rows }
POST /api/view          { intent, rows }              -> UISpec
GET  /  /renderer.js                                  -> generative-UI page + renderer
```

## Configuration

`AWS_REGION`, `BEDROCK_AUTHOR_MODEL` (default `anthropic.claude-opus-4-8`),
`BEDROCK_EXTRACT_MODEL` (default `anthropic.claude-haiku-4-5`),
`BEDROCK_MAX_CONCURRENCY` (default `4`), `SPEC_CACHE_DIR`, `PORT`.
The SQLite sink needs Node ≥ 22.5 with `--experimental-sqlite` (the `dev` and
`demo:sqlite` scripts set it). See ARCHITECTURE.md.
