// Chains the three stages into one call: optional fuzzy Extract (runtime LLM,
// batched), design-time-compiled Transform (deterministic runtime), and Load
// into any Sink. The only LLM cost at runtime is the extraction of records that
// have no static structure — everything downstream is plain code.

import { compileRule } from "./compiler.js";
import { transformBatch } from "./executor.js";
import { ExtractTarget, extractRecords } from "./extract.js";
import { inferSchema } from "./infer-schema.js";
import { loadAll, Sink } from "./load.js";
import { Json, TransformSpec } from "./types.js";

export interface PipelineInput {
  /** Structured records to start from (skip Extract). */
  rows?: Json[];
  /** Unstructured text chunks to Extract into records first. */
  chunks?: string[];
  /** Schema to pull out of `chunks`. Omit + set `inferExtract` to auto-infer. */
  extract?: ExtractTarget;
  /** When `chunks` is given without `extract`, infer the schema via Bedrock. */
  inferExtract?: boolean;
  /** Natural-language manipulation rule for the Transform stage. */
  rule: string;
  /** Where transformed records land. */
  sink: Sink;
}

export interface PipelineResult {
  spec: TransformSpec;
  /** The extraction target used (inferred or supplied), when Extract ran. */
  extractTarget?: ExtractTarget;
  extracted: number;
  loaded: number;
  rows: Json[];
}

export async function runPipeline(input: PipelineInput): Promise<PipelineResult> {
  // E — fuzzy, runtime, batched (only if we were handed raw text).
  let rows: Json[];
  let extractTarget: ExtractTarget | undefined;
  if (input.chunks) {
    extractTarget = input.extract;
    if (!extractTarget) {
      if (!input.inferExtract) {
        throw new Error("`extract` target required (or set `inferExtract`) when `chunks` given");
      }
      // Design-time schema inference (cached), then runtime extraction.
      extractTarget = await inferSchema(input.chunks);
    }
    rows = await extractRecords(input.chunks, extractTarget);
  } else {
    rows = input.rows ?? [];
  }
  const extracted = rows.length;

  // T — compile once (cached), execute deterministically over every row.
  const spec = await compileRule(input.rule, rows[0] ?? null);
  const out = transformBatch(spec, rows);

  // L — durable sink.
  const loaded = await loadAll(input.sink, out);

  return { spec, extractTarget, extracted, loaded, rows: out };
}
