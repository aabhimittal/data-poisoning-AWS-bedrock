// A tiny HTTP surface over the pipeline, using only the Node standard library.
// No framework, no per-record LLM calls — /run and /view return cached specs
// executed deterministically.
//
//   POST /api/compile  { rule, sample }        -> TransformSpec
//   POST /api/run      { rule, rows }           -> { spec, rows: transformed }
//   POST /api/view     { intent, rows }         -> UISpec
//   GET  /                                      -> the generative-UI renderer

import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { compileRule } from "./compiler.js";
import { transformBatch } from "./executor.js";
import { extractRecords } from "./extract.js";
import { inferSchema } from "./infer-schema.js";
import { jsonlSink, memorySink, Sink } from "./load.js";
import { runPipeline } from "./pipeline.js";
import { sqliteSink } from "./sinks/sqlite.js";
import { buildView } from "./ui.js";
import { Json } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(HERE, "..", "web");
const INDEX_HTML = join(WEB_DIR, "index.html");

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url ?? "/";

  if (req.method === "GET" && (url === "/" || url === "/index.html")) {
    const html = readFileSync(INDEX_HTML);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }

  // Serve the renderer module(s) — plain .js files under web/, no traversal.
  if (req.method === "GET" && /^\/[\w.-]+\.js$/.test(url)) {
    try {
      const js = readFileSync(join(WEB_DIR, url.slice(1)));
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(js);
    } catch {
      json(res, 404, { error: "not found" });
    }
    return;
  }

  if (req.method !== "POST") {
    json(res, 404, { error: "not found" });
    return;
  }

  const body = await readBody(req);

  if (url === "/api/compile") {
    const sample = Array.isArray(body.rows) ? body.rows[0] : body.sample;
    const spec = await compileRule(String(body.rule ?? ""), sample as Json);
    json(res, 200, spec);
    return;
  }

  if (url === "/api/run") {
    const rows = (body.rows ?? []) as Json[];
    const spec = await compileRule(String(body.rule ?? ""), rows[0] ?? null);
    json(res, 200, { spec, rows: transformBatch(spec, rows) });
    return;
  }

  if (url === "/api/view") {
    const rows = (body.rows ?? []) as Json[];
    const spec = await buildView(String(body.intent ?? "Summarize this data"), rows);
    json(res, 200, spec);
    return;
  }

  if (url === "/api/extract") {
    const chunks = (body.chunks ?? []) as string[];
    // Infer the schema from a sample when no target is supplied.
    const target = body.target ?? (await inferSchema(chunks));
    const rows = await extractRecords(chunks, target);
    json(res, 200, { target, rows });
    return;
  }

  if (url === "/api/infer-schema") {
    const target = await inferSchema(body.sample ?? body.chunks ?? "");
    json(res, 200, target);
    return;
  }

  if (url === "/api/pipeline") {
    // Full E→T→L. Choose a load sink: sqlite, jsonl file, or in-memory.
    let sink: Sink;
    if (body.sqlite) {
      sink = sqliteSink(String(body.sqlite.path), {
        table: body.sqlite.table,
        key: body.sqlite.key,
      });
    } else if (body.loadPath) {
      sink = jsonlSink(String(body.loadPath));
    } else {
      sink = memorySink();
    }
    const result = await runPipeline({
      rows: body.rows,
      chunks: body.chunks,
      extract: body.extract,
      inferExtract: body.inferExtract === true,
      rule: String(body.rule ?? ""),
      sink,
    });
    json(res, 200, {
      spec: result.spec,
      extractTarget: result.extractTarget,
      extracted: result.extracted,
      loaded: result.loaded,
      rows: result.rows,
    });
    return;
  }

  json(res, 404, { error: "not found" });
}

const port = Number(process.env.PORT ?? 3000);
createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    json(res, 500, { error: (err as Error).message });
  });
}).listen(port, () => {
  console.log(`bedrock-llm-etl listening on http://localhost:${port}`);
  console.log(`region=${process.env.AWS_REGION ?? "us-east-1"}`);
});
