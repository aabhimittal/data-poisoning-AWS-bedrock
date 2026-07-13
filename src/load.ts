// The "L" in ETL: durable sinks for transformed records. A Sink is deliberately
// tiny so a real datastore (Postgres, DynamoDB, S3, a warehouse) drops in behind
// the same interface — the pipeline never knows which sink it's writing to.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Json } from "./types.js";

export interface Sink {
  write(rows: Json[]): Promise<void>;
}

/** Collects rows in memory. Handy for tests and for the HTTP response path. */
export function memorySink(): Sink & { rows: Json[] } {
  const rows: Json[] = [];
  return {
    rows,
    async write(batch) {
      rows.push(...batch);
    },
  };
}

/**
 * Append rows as newline-delimited JSON — a durable, streamable load target.
 * `truncate` starts the file fresh; otherwise appends (safe to call repeatedly).
 */
export function jsonlSink(path: string, opts: { truncate?: boolean } = {}): Sink {
  mkdirSync(dirname(path), { recursive: true });
  if (opts.truncate) writeFileSync(path, "");
  return {
    async write(rows) {
      if (rows.length === 0) return;
      appendFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    },
  };
}

/** Convenience: write a batch and report how many rows landed. */
export async function loadAll(sink: Sink, rows: Json[]): Promise<number> {
  await sink.write(rows);
  return rows.length;
}
