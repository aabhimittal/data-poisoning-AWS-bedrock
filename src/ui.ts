// Design-time (or cached-runtime): turn transformed data + a natural-language
// intent into a UISpec — a JSON description of a page built only from a fixed
// component registry. The frontend renders it with a deterministic mapper, so
// the model can never inject markup: it can only pick nodes from KNOWN_UI_TYPES.

import { MODELS, generateJson } from "./bedrock.js";
import { cached, hashKey } from "./cache.js";
import { Json, KNOWN_UI_TYPES, UINode, UISpec } from "./types.js";

const SYSTEM = `You design a data view as a JSON UISpec that a fixed renderer draws.

Output shape: { "version": 1, "root": UINode }

A UINode is one of (this is the COMPLETE set — never invent types):
- { "type": "stack", "children": [UINode, ...] }        vertical layout
- { "type": "row", "children": [UINode, ...] }           horizontal layout
- { "type": "heading", "text": string, "level"?: 1|2|3 }
- { "type": "text", "text": string }
- { "type": "stat", "label": string, "value": string }   a KPI tile
- { "type": "badge", "text": string, "tone"?: "neutral"|"good"|"bad" }
- { "type": "table", "columns": [string], "rows": [[string|number, ...]] }

Known types: ${KNOWN_UI_TYPES.join(", ")}.

Rules:
- Summarize the data usefully: lead with a row of stat tiles for key aggregates,
  then a table of the rows. Keep tables to the most relevant columns.
- Compute aggregate values yourself from the data provided.
- Respond with ONLY the JSON object. No prose, no code fences.`;

const TYPE_SET = new Set<string>(KNOWN_UI_TYPES);

function validateNode(node: unknown, where: string): asserts node is UINode {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    throw new Error(`${where}: node must be an object`);
  }
  const t = (node as { type?: unknown }).type;
  if (typeof t !== "string" || !TYPE_SET.has(t)) {
    throw new Error(`${where}: unknown node type ${JSON.stringify(t)}`);
  }
  const children = (node as { children?: unknown }).children;
  if (children !== undefined) {
    if (!Array.isArray(children)) throw new Error(`${where}.children must be an array`);
    children.forEach((c, i) => validateNode(c, `${where}.children[${i}]`));
  }
}

export function validateUISpec(spec: unknown): asserts spec is UISpec {
  if (!spec || typeof spec !== "object") throw new Error("UISpec must be an object");
  validateNode((spec as { root?: unknown }).root, "root");
}

/** Cap how much data we send to the model; the renderer shows everything. */
const SAMPLE_LIMIT = 50;

export function buildView(intent: string, rows: Json[]): Promise<UISpec> {
  const sample = rows.slice(0, SAMPLE_LIMIT);
  const columns =
    rows[0] && typeof rows[0] === "object" && !Array.isArray(rows[0])
      ? Object.keys(rows[0]).sort()
      : [];
  const key = hashKey("view", intent, columns, rows.length);

  return cached(key, () =>
    generateJson<UISpec>({
      model: MODELS.author,
      system: SYSTEM,
      user:
        `Intent: ${intent}\n\n` +
        `Row count: ${rows.length}. Showing first ${sample.length}:\n` +
        `${JSON.stringify(sample, null, 2)}\n\nReturn the UISpec JSON.`,
      validate: validateUISpec,
      maxTokens: 8192,
    }),
  );
}
