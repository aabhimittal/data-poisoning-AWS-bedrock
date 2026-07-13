// Design-time: turn a natural-language manipulation rule into a deterministic
// TransformSpec. Called once per (rule, input-shape) and cached. The compiled
// spec is then executed over N records by executor.ts with no further LLM
// involvement.

import { MODELS, generateJson } from "./bedrock.js";
import { cached, hashKey } from "./cache.js";
import { validateSpec } from "./executor.js";
import { Json, KNOWN_OPS, TransformSpec } from "./types.js";

const SYSTEM = `You compile a natural-language data-transformation rule into a
JSON TransformSpec that a deterministic engine executes over many records.

Output shape:
{ "version": 1, "fields": [ { "name": string, "expr": Expr }, ... ] }

An Expr is one of these tagged objects (this is the COMPLETE set — never invent ops):
- { "op": "get", "path": "a.b" }                      read an input field (dot-path)
- { "op": "const", "value": <json> }
- { "op": "concat", "parts": [Expr, ...], "sep"?: string }
- { "op": "upper" | "lower" | "trim", "value": Expr }
- { "op": "mul" | "add", "value": Expr, "by": number }
- { "op": "round", "value": Expr, "places"?: number }
- { "op": "toNumber" | "toString", "value": Expr }
- { "op": "default", "value": Expr, "fallback": <json> }   value if not null, else fallback
- { "op": "coalesce", "values": [Expr, ...] }              first non-null
- { "op": "replace", "value": Expr, "find": string, "with": string }
- { "op": "slice", "value": Expr, "start": number, "end"?: number }
- { "op": "lookup", "value": Expr, "table": { key: <json> }, "fallback"?: <json> }

Known ops: ${KNOWN_OPS.join(", ")}.

Rules:
- Produce every output field the instruction implies. If a field is unchanged,
  use { "op": "get", "path": "<field>" }.
- Compose ops to express the logic; do not add commentary.
- Respond with ONLY the JSON object. No prose, no code fences.`;

export function compileRuleUncached(
  rule: string,
  sample: Json,
): Promise<TransformSpec> {
  const user = `Rule:\n${rule}\n\nSample input record:\n${JSON.stringify(
    sample,
    null,
    2,
  )}\n\nReturn the TransformSpec JSON.`;

  return generateJson<TransformSpec>({
    model: MODELS.author,
    system: SYSTEM,
    user,
    validate: validateSpec,
    think: true,
    maxTokens: 8192,
  });
}

/** Compile + cache. The cache key is the rule plus the input field shape. */
export function compileRule(rule: string, sample: Json): Promise<TransformSpec> {
  const shape =
    sample && typeof sample === "object" && !Array.isArray(sample)
      ? Object.keys(sample).sort()
      : typeof sample;
  const key = hashKey("transform", rule, shape);
  return cached(key, () => compileRuleUncached(rule, sample));
}
