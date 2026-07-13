// End-to-end ETL demo starting from *unstructured* text:
//   Extract (fuzzy, runtime, batched Haiku) → Transform (deterministic)
//   → Load (durable JSONL).
//
//   npm run demo:extract
//
// Requires AWS credentials + Bedrock access to the configured models.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { jsonlSink } from "./load.js";
import { runPipeline } from "./pipeline.js";

const HERE = dirname(fileURLToPath(import.meta.url));

// One free-text line per order — the kind of input no static rule can parse.
const text = readFileSync(join(HERE, "..", "examples", "notes.txt"), "utf8");
const chunks = text.split("\n").map((l) => l.trim()).filter(Boolean);

const outPath = join(HERE, "..", ".cache", "loaded.jsonl");

const result = await runPipeline({
  chunks,
  extract: {
    fields: [
      { name: "id", description: "the order number" },
      { name: "customer", description: "full customer name" },
      { name: "country", description: "ISO-2 country code, e.g. GB, US, NL" },
      { name: "qty", description: "quantity as a number" },
      { name: "unit_price", description: "unit price as a number" },
      { name: "status", description: "shipped | pending | cancelled" },
    ],
  },
  rule:
    "Title-case the customer name into `name`. Uppercase country into `country`. " +
    "Compute `total` = qty * unit_price rounded to 2 decimals. Map status to " +
    "`state`: shipped->Complete, pending->In progress, cancelled->Void. Keep id.",
  sink: jsonlSink(outPath, { truncate: true }),
});

console.log(`Extracted ${result.extracted} records from unstructured text.`);
console.log("\nCompiled TransformSpec:");
console.log(JSON.stringify(result.spec, null, 2));
console.log("\nTransformed + loaded rows:");
console.log(JSON.stringify(result.rows, null, 2));
console.log(`\nLoaded ${result.loaded} rows -> ${outPath}`);
