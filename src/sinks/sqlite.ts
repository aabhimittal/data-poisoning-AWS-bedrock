// A real database Load target, built on Node's built-in `node:sqlite` (no
// external dependency, no native build step). Drops in behind the same `Sink`
// interface as the JSONL and in-memory sinks — the pipeline is unchanged.
//
// Requires Node >= 22.5 run with `--experimental-sqlite` (see package.json
// scripts, which set it via NODE_OPTIONS).

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Sink } from "../load.js";
import { Json } from "../types.js";

interface SqliteOptions {
  table?: string;
  /** Column to use as PRIMARY KEY; writes then upsert instead of append. */
  key?: string;
}

// Minimal shape we use from node:sqlite (typed loosely to avoid a hard dep).
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): unknown };
  close(): void;
}

async function openDb(path: string): Promise<DatabaseSync> {
  try {
    const mod = (await import("node:sqlite")) as {
      DatabaseSync: new (p: string) => DatabaseSync;
    };
    return new mod.DatabaseSync(path);
  } catch (err) {
    throw new Error(
      "node:sqlite unavailable — run Node >= 22.5 with --experimental-sqlite " +
        `(original error: ${(err as Error).message})`,
    );
  }
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

// Store every value as faithful text (node:sqlite binds JS numbers as REAL, so
// binding the raw number would turn integers into "2.0" under TEXT affinity).
// Objects/arrays are JSON-encoded so nesting survives the round-trip.
function cell(v: Json): string | null {
  if (v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function sqliteSink(path: string, opts: SqliteOptions = {}): Sink {
  const table = opts.table ?? "records";
  mkdirSync(dirname(path), { recursive: true });

  let db: DatabaseSync | null = null;
  let columns: string[] | null = null;

  return {
    async write(rows) {
      if (rows.length === 0) return;
      if (!db) db = await openDb(path);

      // Derive the schema from the first batch's row shape (once).
      if (!columns) {
        const first = rows[0];
        if (!first || typeof first !== "object" || Array.isArray(first)) {
          throw new Error("sqliteSink expects object rows");
        }
        columns = Object.keys(first);
        const defs = columns
          .map((c) => `${ident(c)} TEXT${c === opts.key ? " PRIMARY KEY" : ""}`)
          .join(", ");
        db.exec(`CREATE TABLE IF NOT EXISTS ${ident(table)} (${defs})`);
      }

      const cols = columns;
      const verb = opts.key ? "INSERT OR REPLACE" : "INSERT";
      const stmt = db.prepare(
        `${verb} INTO ${ident(table)} (${cols.map(ident).join(", ")}) ` +
          `VALUES (${cols.map(() => "?").join(", ")})`,
      );
      for (const row of rows) {
        const rec = (row ?? {}) as Record<string, Json>;
        stmt.run(...cols.map((c) => cell(c in rec ? rec[c]! : null)));
      }
    },
  };
}
