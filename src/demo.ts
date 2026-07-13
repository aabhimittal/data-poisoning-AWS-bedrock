// End-to-end demo: compile a rule once, run it over every record with zero
// further LLM calls, then generate a view of the result.
//
//   npm run demo -- "your manipulation rule here"
//
// Requires AWS credentials in the environment and Bedrock model access.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { compileRule } from "./compiler.js";
import { transformBatch } from "./executor.js";
import { buildView } from "./ui.js";
import { Json } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));

const rule =
  process.argv.slice(2).join(" ") ||
  "Trim and title-case the customer name into `name`. Uppercase country into " +
    "`country`. Compute `total` = qty * unit_price rounded to 2 decimals. Map " +
    "status to `state` where shipped->Complete, pending->In progress, " +
    "cancelled->Void. Keep id.";

const rows = JSON.parse(
  readFileSync(join(HERE, "..", "examples", "orders.json"), "utf8"),
) as Json[];

console.log(`Rule: ${rule}\n`);

// 1. Design time — one Bedrock call, cached thereafter.
const spec = await compileRule(rule, rows[0] ?? null);
console.log("Compiled TransformSpec:");
console.log(JSON.stringify(spec, null, 2));

// 2. Runtime — deterministic, no LLM, no rate limits.
const out = transformBatch(spec, rows);
console.log("\nTransformed rows:");
console.log(JSON.stringify(out, null, 2));

// 3. Generative view of the output.
const view = await buildView("Show a summary dashboard of these orders", out);
console.log("\nGenerated UISpec:");
console.log(JSON.stringify(view, null, 2));
