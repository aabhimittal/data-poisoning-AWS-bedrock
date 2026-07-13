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
 Natural-language rule ─┐
                        ▼
              compiler.ts ──(Bedrock, once)──► TransformSpec  ──► cache.ts (disk, hashed)
                        │
                        ▼
   Records ────► executor.ts (deterministic, no LLM) ────► transformed records
                        │
                        ▼
                 ui.ts ──(Bedrock, once)──► UISpec ──► cache.ts
                        │
                        ▼
      web/index.html renderer (fixed component registry) ──► page
```

## Components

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

1. **Design-time generation** — you can generate the renderer components with
   Bedrock and check them in. Zero runtime LLM calls, fully cacheable. (The
   `web/index.html` renderer is the hand-written equivalent.)
2. **Runtime generative UI** — the LLM returns a `UISpec` (JSON), not HTML, and
   the fixed registry renders it. Novel and safe: the model can only choose from
   your components. Same caching discipline as the backend.

## The genuinely-fuzzy slice

Keep the LLM at runtime only where no static rule exists — extracting structure
from messy, unstructured input. When you need it, batch it and use the cheap
model (`BEDROCK_EXTRACT_MODEL`, default `anthropic.claude-haiku-4-5`) with
concurrency capped below your Bedrock quota. A deterministic rule like
"multiply A by 1.2" should never touch an LLM at runtime.

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `AWS_REGION` | `us-east-1` | Bedrock region |
| `BEDROCK_AUTHOR_MODEL` | `anthropic.claude-opus-4-8` | rule/UI authoring |
| `BEDROCK_EXTRACT_MODEL` | `anthropic.claude-haiku-4-5` | fuzzy extraction fallback |
| `SPEC_CACHE_DIR` | `.cache` | compiled-spec cache location |
| `PORT` | `3000` | HTTP server port |

AWS credentials are resolved from the standard environment chain; the account
needs Bedrock model access for the configured model IDs.
