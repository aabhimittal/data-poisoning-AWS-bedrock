// Deterministic runtime engine. This is the hot path — it runs over every
// record with zero LLM calls, so it never hits Bedrock rate limits and is
// byte-for-byte reproducible.

import {
  Expr,
  FieldSpec,
  Json,
  KNOWN_OPS,
  TransformSpec,
} from "./types.js";

/** Read a dot-path (e.g. "a.b.c") out of a record. */
function getPath(record: Json, path: string): Json {
  let cur: Json = record;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
      return null;
    }
    cur = key in cur ? cur[key]! : null;
  }
  return cur;
}

function toNumber(v: Json): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  return NaN;
}

function toStr(v: Json): string {
  if (v === null) return "";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** Evaluate one expression against one input record. Pure and total. */
export function evalExpr(expr: Expr, record: Json): Json {
  switch (expr.op) {
    case "get":
      return getPath(record, expr.path);
    case "const":
      return expr.value;
    case "concat":
      return expr.parts.map((p) => toStr(evalExpr(p, record))).join(expr.sep ?? "");
    case "upper":
      return toStr(evalExpr(expr.value, record)).toUpperCase();
    case "lower":
      return toStr(evalExpr(expr.value, record)).toLowerCase();
    case "trim":
      return toStr(evalExpr(expr.value, record)).trim();
    case "mul":
      return toNumber(evalExpr(expr.value, record)) * expr.by;
    case "add":
      return toNumber(evalExpr(expr.value, record)) + expr.by;
    case "round": {
      const f = 10 ** (expr.places ?? 0);
      return Math.round(toNumber(evalExpr(expr.value, record)) * f) / f;
    }
    case "toNumber": {
      const n = toNumber(evalExpr(expr.value, record));
      return Number.isNaN(n) ? null : n;
    }
    case "toString":
      return toStr(evalExpr(expr.value, record));
    case "default": {
      const v = evalExpr(expr.value, record);
      return v === null ? expr.fallback : v;
    }
    case "coalesce": {
      for (const e of expr.values) {
        const v = evalExpr(e, record);
        if (v !== null) return v;
      }
      return null;
    }
    case "replace":
      return toStr(evalExpr(expr.value, record)).split(expr.find).join(expr.with);
    case "slice": {
      const s = toStr(evalExpr(expr.value, record));
      return s.slice(expr.start, expr.end);
    }
    case "lookup": {
      const key = toStr(evalExpr(expr.value, record));
      return key in expr.table ? expr.table[key]! : (expr.fallback ?? null);
    }
  }
}

/** Apply a full spec to one record. */
export function transformRecord(spec: TransformSpec, record: Json): Json {
  const out: { [k: string]: Json } = {};
  for (const field of spec.fields) {
    out[field.name] = evalExpr(field.expr, record);
  }
  return out;
}

/** Apply a spec to a batch of records. This is the whole runtime — no LLM. */
export function transformBatch(spec: TransformSpec, records: Json[]): Json[] {
  return records.map((r) => transformRecord(spec, r));
}

// ---------------------------------------------------------------------------
// Validation — reject a spec the executor can't safely run *before* running it.
// This is the guard rail around LLM-authored code.
// ---------------------------------------------------------------------------

const OP_SET = new Set<string>(KNOWN_OPS);

function validateExpr(expr: unknown, where: string): asserts expr is Expr {
  if (!expr || typeof expr !== "object" || Array.isArray(expr)) {
    throw new Error(`${where}: expression must be an object`);
  }
  const op = (expr as { op?: unknown }).op;
  if (typeof op !== "string" || !OP_SET.has(op)) {
    throw new Error(`${where}: unknown op ${JSON.stringify(op)}`);
  }
  // Recurse into any nested expressions.
  const e = expr as Record<string, unknown>;
  if (e.value !== undefined) validateExpr(e.value, `${where}.value`);
  for (const listKey of ["parts", "values"] as const) {
    if (e[listKey] !== undefined) {
      if (!Array.isArray(e[listKey])) throw new Error(`${where}.${listKey} must be an array`);
      (e[listKey] as unknown[]).forEach((c, i) => validateExpr(c, `${where}.${listKey}[${i}]`));
    }
  }
}

/** Throws if the spec references an unknown op or is malformed. */
export function validateSpec(spec: unknown): asserts spec is TransformSpec {
  if (!spec || typeof spec !== "object") throw new Error("spec must be an object");
  const s = spec as Record<string, unknown>;
  if (!Array.isArray(s.fields)) throw new Error("spec.fields must be an array");
  s.fields.forEach((f, i) => {
    if (!f || typeof f !== "object") throw new Error(`fields[${i}] must be an object`);
    const field = f as Record<string, unknown>;
    if (typeof field.name !== "string" || field.name === "") {
      throw new Error(`fields[${i}].name must be a non-empty string`);
    }
    validateExpr(field.expr, `fields[${i}].expr`);
  });
}

export type { FieldSpec };
