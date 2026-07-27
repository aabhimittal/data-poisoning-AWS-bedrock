// ETL into a real database. Compile a rule (once), run it deterministically,
// and Load into SQLite via the built-in node:sqlite driver — then query it back
// to prove durability and SQL access.
//
//   npm run demo:sqlite
//
// Requires AWS credentials + Bedrock access (Transform), and Node run with
// --experimental-sqlite (the npm script sets it).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { runPipeline } from "./pipeline.js";
import { sqliteSink } from "./sinks/sqlite.js";
import { Json } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const rows = JSON.parse(
  readFileSync(join(HERE, "..", "examples", "orders.json"), "utf8"),
) as Json[];

const dbPath = join(HERE, "..", ".cache", "orders.db");

const rule =
  "Title-case customer into `name`. Uppercase country. Compute `total` = " +
  "qty * unit_price rounded to 2 decimals. Map status to `state`: " +
  "shipped->Complete, pending->In progress, cancelled->Void. Keep id.";

// E→T→L, upserting by id so re-runs are idempotent.
const result = await runPipeline({
  rows,
  rule,
  sink: sqliteSink(dbPath, { table: "orders", key: "id" }),
});
console.log(`Loaded ${result.loaded} rows -> ${dbPath}`);

// Query the database back — durable and SQL-queryable.
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(dbPath);
console.log("\nSELECT id, name, country, total, state FROM orders:");
console.table(db.prepare("SELECT id, name, country, total, state FROM orders").all());
const agg = db.prepare(
  "SELECT country, ROUND(SUM(CAST(total AS REAL)), 2) AS revenue FROM orders GROUP BY country ORDER BY revenue DESC",
).all();
console.log("\nRevenue by country (SQL aggregate over the loaded data):");
console.table(agg);
db.close();
