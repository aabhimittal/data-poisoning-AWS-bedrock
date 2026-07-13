// The one place the LLM legitimately runs at *runtime*: pulling structured
// records out of messy, unstructured input where no static rule could exist
// (free text, inconsistent notes, scraped blurbs). Everything else in this
// project keeps the LLM at design time — this is the deliberate exception.
//
// Discipline that keeps it from becoming the naive "LLM per row" anti-pattern:
//   - the cheap model (Haiku) by default
//   - concurrency capped below the Bedrock quota (mapPool)
//   - every chunk's result cached by content hash, so re-runs are free and the
//     extraction is idempotent

import { MODELS, generateJson } from "./bedrock.js";
import { cached, hashKey } from "./cache.js";
import { mapPool } from "./pool.js";
import { Json } from "./types.js";

export interface ExtractField {
  name: string;
  description?: string;
}

export interface ExtractTarget {
  fields: ExtractField[];
  /** true → a chunk may yield many records; false → exactly one. */
  multiple?: boolean;
}

function fieldList(target: ExtractTarget): string {
  return target.fields
    .map((f) => `- ${f.name}${f.description ? `: ${f.description}` : ""}`)
    .join("\n");
}

function system(target: ExtractTarget): string {
  const shape = target.multiple
    ? `a JSON array of objects`
    : `a single JSON object`;
  return `You extract structured data from unstructured text.
Return ${shape} with exactly these fields (use null when a value is absent):
${fieldList(target)}

Respond with ONLY the JSON. No prose, no code fences. Do not invent values.`;
}

function makeValidator(target: ExtractTarget) {
  const names = target.fields.map((f) => f.name);
  const checkRecord = (v: unknown, where: string) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      throw new Error(`${where}: expected an object`);
    }
    for (const n of names) {
      if (!(n in (v as object))) throw new Error(`${where}: missing field "${n}"`);
    }
  };
  return (value: unknown) => {
    if (target.multiple) {
      if (!Array.isArray(value)) throw new Error("expected a JSON array");
      value.forEach((r, i) => checkRecord(r, `[${i}]`));
    } else {
      checkRecord(value, "record");
    }
  };
}

/** Extract from one text chunk. Cached by (chunk, target). */
function extractChunk(chunk: string, target: ExtractTarget): Promise<Json> {
  const key = hashKey("extract", target.fields, target.multiple ?? false, chunk);
  return cached(key, () =>
    generateJson<Json>({
      model: MODELS.extract,
      system: system(target),
      user: `Text:\n${chunk}\n\nExtract the fields as JSON.`,
      validate: makeValidator(target),
      maxTokens: 2048,
    }),
  );
}

const MAX_CONCURRENCY = Number(process.env.BEDROCK_MAX_CONCURRENCY ?? 4);

/**
 * Extract structured records from many text chunks, concurrency-capped.
 * Flattens per-chunk arrays when `target.multiple` is set.
 */
export async function extractRecords(
  chunks: string[],
  target: ExtractTarget,
): Promise<Json[]> {
  const perChunk = await mapPool(chunks, MAX_CONCURRENCY, (chunk) =>
    extractChunk(chunk, target),
  );
  if (target.multiple) {
    return perChunk.flatMap((r) => (Array.isArray(r) ? r : [r]));
  }
  return perChunk;
}
