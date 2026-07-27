# Architecture

## The idea in one line

**The LLM authors the transform at design time; deterministic code runs it at
runtime.** Bedrock is a compiler and a fallback, not the engine.

This is the answer to "can we replace conventional ETL APIs with Bedrock LLMs
without rate-limiting issues?" — yes, as long as the LLM is not on the
per-record hot path.

## Why not call the LLM per record?

The naive design ("send each row to a Bedrock model, get the transformed row
back") fails on exactly the axes that matter for backend ETL:

| Concern | LLM per record | This design |
| --- | --- | --- |
| Bedrock rate limits (TPM/RPM) | hit almost immediately at scale | LLM called ~once per rule change |
| Cost | scales with data volume | scales with number of distinct rules |
| Determinism | same input can vary per call | byte-for-byte reproducible |
| Latency | model latency on every row | plain function call per row |
| Code footprint | retry/backoff/queue everywhere | one compile step + one executor |

## Data flow

```
 Unstructured text ─► extract.ts ──(Bedrock Haiku, batched+capped+cached)──► records
                                                                               │
 Natural-language rule ─┐                                                      │
                        ▼                                                       ▼
              compiler.ts ──(Bedrock, once)──► TransformSpec ──► cache.ts    records
                        │                                                       │
                        └───────────────► executor.ts (deterministic) ◄────────┘
                                                │
                                                ▼
                                        transformed records
                                          │              │
                                          ▼              ▼
                                  load.ts (Sink)    ui.ts ──(Bedrock, once)──► UISpec
                                  JSONL / …              │
                                                         ▼
                                      web/index.html renderer (fixed registry) ──► page
```

`pipeline.ts` chains Extract → Transform → Load in one call. Extract is optional:
hand it structured `rows` and only Transform + Load run — no runtime LLM at all.

## Components

- **`src/infer-schema.ts`** — design-time schema inference: Bedrock proposes the
  extraction field list from a text sample, so you don't hand-write the target for
  every new source. Cached per source shape; the inferred target then drives the
  runtime extractor. In the pipeline, set `inferExtract` and omit `extract`.

- **`src/sinks/sqlite.ts`** — a real database Load target on Node's built-in
  `node:sqlite` (no external dep, no native build). Derives its columns from the
  row shape and upserts by `key`. Drops in behind the same `Sink` interface as
  JSONL/in-memory — the pipeline is unchanged. Needs `--experimental-sqlite`.

- **`src/gen-components.ts`** — design-time frontend generation. Bedrock authors
  the renderer module from `web/components.manifest.json`; a validation gate
  requires it to parse, export `render()`, and draw every example node (under a
  tiny DOM stub) before it's written to `web/renderer.gen.js`. The shipped app
  then renders with **zero** runtime LLM calls — the "generate components once,
  ship them" tier of using Bedrock for frontend work. Complements the runtime
  generative-UI tier (`ui.ts`).

- **`src/extract.ts`** — the fuzzy runtime slice: pulls structured records out of
  unstructured text where no static rule could exist. This is the *one* place the
  LLM runs per-record, and it's disciplined — the cheap model (Haiku), concurrency
  capped below the Bedrock quota via `pool.ts`, and every chunk cached by content
  hash so re-runs are free and extraction is idempotent.

- **`src/load.ts`** — the "L": a tiny `Sink` interface with JSONL and in-memory
  implementations. A real datastore (Postgres, DynamoDB, S3, a warehouse) drops in
  behind the same interface.

- **`src/pipeline.ts`** — chains Extract → Transform → Load. Extract is skipped
  when you pass structured `rows`, so the common path has zero runtime LLM calls.

- **`src/pool.ts`** — bounded-concurrency `mapPool`; the quota guard around the
  runtime extraction calls.

- **`src/types.ts`** — two small, closed DSLs. `TransformSpec` is a list of
  named fields, each a pure `Expr` over the input record. `UISpec` is a tree of
  `UINode`s drawn from a fixed component set. Because both are tagged unions
  from a known set, LLM output can only ever produce known primitives.

- **`src/bedrock.ts`** — the single Bedrock entry point (`AnthropicBedrockMantle`,
  `anthropic.`-prefixed model IDs). `generateJson` prompts for JSON, extracts
  and validates it, and does one repair round-trip. The DSLs are recursive,
  which structured-output schemas can't express, so validation is done here in
  code rather than schema-forced.

- **`src/executor.ts`** — the runtime. `transformBatch` maps every record
  through the spec with zero LLM calls. `validateSpec` rejects any spec that
  references an unknown op *before* execution — the guard rail around
  LLM-authored logic.

- **`src/compiler.ts`** — rule + input-shape → `TransformSpec`, cached by a hash
  of `(rule, field names)`. Bedrock is re-invoked only when the rule text or the
  input shape changes.

- **`src/ui.ts`** — transformed data + intent → `UISpec`, cached by
  `(intent, columns, row count)`. Same rate-limit discipline as the compiler.

- **`src/cache.ts`** — content-addressed disk cache. This is what turns "one LLM
  call per record" into "one LLM call per rule change".

- **`src/server.ts`** — stdlib-only HTTP surface: `/api/compile`, `/api/run`,
  `/api/view`, and the renderer at `/`.

- **`web/index.html`** — the generative-UI frontend. A deterministic renderer
  maps each `UINode` to DOM; the model picks nodes, it never emits markup.

## Frontend with Bedrock

Two tiers, both represented here:

1. **Design-time generation** (`gen-components.ts`) — Bedrock authors the
   renderer from the component manifest; it's validated and checked in as
   `web/renderer.gen.js`. Zero runtime LLM calls. `web/renderer.js` is the
   hand-written baseline it replaces.
2. **Runtime generative UI** — the LLM returns a `UISpec` (JSON), not HTML, and
   the fixed registry renders it. Novel and safe: the model can only choose from
   your components. Same caching discipline as the backend.

## The genuinely-fuzzy slice (implemented in `extract.ts`)

Keep the LLM at runtime only where no static rule exists — extracting structure
from messy, unstructured input. `extract.ts` does exactly this: the cheap model
(`BEDROCK_EXTRACT_MODEL`, default `anthropic.claude-haiku-4-5`), concurrency
capped below your Bedrock quota (`BEDROCK_MAX_CONCURRENCY`), and each chunk
cached by content hash. A deterministic rule like "multiply A by 1.2" should
never touch an LLM at runtime — hand structured rows straight to the Transform
stage and Extract is skipped entirely.

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `AWS_REGION` | `us-east-1` | Bedrock region |
| `BEDROCK_AUTHOR_MODEL` | `anthropic.claude-opus-4-8` | rule/UI authoring |
| `BEDROCK_EXTRACT_MODEL` | `anthropic.claude-haiku-4-5` | fuzzy extraction (runtime slice) |
| `BEDROCK_MAX_CONCURRENCY` | `4` | max in-flight extraction calls |
| `SPEC_CACHE_DIR` | `.cache` | spec + extraction cache location |
| `PORT` | `3000` | HTTP server port |

AWS credentials are resolved from the standard environment chain; the account
needs Bedrock model access for the configured model IDs.
