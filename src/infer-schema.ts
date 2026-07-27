// Design-time: let Bedrock propose the extraction target (the field list) from
// a sample of the unstructured input, so you don't have to hand-write the schema
// for every new source. Called once per source shape and cached — the inferred
// target then drives the runtime extractor in extract.ts.

import { MODELS, generateJson } from "./bedrock.js";
import { cached, hashKey } from "./cache.js";
import { ExtractTarget } from "./extract.js";

const SYSTEM = `You infer a data-extraction schema from a sample of unstructured text.

Return JSON of exactly this shape:
{ "fields": [ { "name": string, "description": string }, ... ], "multiple": boolean }

- "name": a concise snake_case field name for each distinct value present.
- "description": what the field holds, to guide later extraction.
- "multiple": true if a single text chunk typically contains several records.

Propose only fields actually present in the sample. Respond with ONLY the JSON.`;

function validateTarget(value: unknown): asserts value is ExtractTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("schema must be an object");
  }
  const fields = (value as { fields?: unknown }).fields;
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error("schema.fields must be a non-empty array");
  }
  fields.forEach((f, i) => {
    if (!f || typeof f !== "object" || typeof (f as { name?: unknown }).name !== "string") {
      throw new Error(`fields[${i}].name must be a string`);
    }
  });
}

/** Infer an ExtractTarget from one or more text samples. Cached by content. */
export function inferSchema(sample: string | string[]): Promise<ExtractTarget> {
  const chunks = Array.isArray(sample) ? sample : [sample];
  const preview = chunks.slice(0, 5).join("\n");
  const key = hashKey("infer-schema", preview);

  return cached(key, () =>
    generateJson<ExtractTarget>({
      model: MODELS.author,
      system: SYSTEM,
      user: `Sample text:\n${preview}\n\nInfer the extraction schema as JSON.`,
      validate: validateTarget,
      think: true,
      maxTokens: 2048,
    }),
  );
}
