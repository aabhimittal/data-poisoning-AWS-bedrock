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
| `src/compiler.ts` | rule → `TransformSpec` via Bedrock, **cached** |
| `src/executor.ts` | runs a spec over records — **no LLM, no rate limits** |
| `src/ui.ts` | data + intent → `UISpec` via Bedrock, cached |
| `src/bedrock.ts` | the only Bedrock client (Mantle, `anthropic.`-prefixed IDs) |
| `src/cache.ts` | content-addressed disk cache of compiled specs |
| `src/server.ts` | stdlib HTTP: `/api/compile`, `/api/run`, `/api/view` |
| `web/index.html` | generative-UI renderer (fixed component registry) |

## HTTP API

```
POST /api/compile  { rule, sample }   -> TransformSpec
POST /api/run      { rule, rows }     -> { spec, rows: transformed }
POST /api/view     { intent, rows }   -> UISpec
```

## Configuration

`AWS_REGION`, `BEDROCK_AUTHOR_MODEL` (default `anthropic.claude-opus-4-8`),
`BEDROCK_EXTRACT_MODEL` (default `anthropic.claude-haiku-4-5`), `SPEC_CACHE_DIR`,
`PORT`. See ARCHITECTURE.md.
