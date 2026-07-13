// Shared, deterministic, safe-to-execute data shapes.
//
// Two small DSLs sit at the heart of the system:
//
//   TransformSpec — how one input record becomes one output record.
//   UISpec        — how a page is laid out from a fixed component registry.
//
// Both are authored by a Bedrock LLM at *design time* and then executed by
// plain, deterministic code at runtime. Because every node is a tagged union
// drawn from a closed set, a hallucinated or malicious spec can only ever
// produce values from these primitives — never arbitrary code.

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

// ---------------------------------------------------------------------------
// Backend: transform expression DSL
// ---------------------------------------------------------------------------

/** A pure expression over a single input record. No I/O, no side effects. */
export type Expr =
  | { op: "get"; path: string } // read input field by dot-path, e.g. "user.name"
  | { op: "const"; value: Json }
  | { op: "concat"; parts: Expr[]; sep?: string }
  | { op: "upper"; value: Expr }
  | { op: "lower"; value: Expr }
  | { op: "trim"; value: Expr }
  | { op: "mul"; value: Expr; by: number }
  | { op: "add"; value: Expr; by: number }
  | { op: "round"; value: Expr; places?: number }
  | { op: "toNumber"; value: Expr }
  | { op: "toString"; value: Expr }
  | { op: "default"; value: Expr; fallback: Json } // fallback when null/undefined
  | { op: "coalesce"; values: Expr[] } // first non-null wins
  | { op: "replace"; value: Expr; find: string; with: string }
  | { op: "slice"; value: Expr; start: number; end?: number }
  | { op: "lookup"; value: Expr; table: Record<string, Json>; fallback?: Json };

export interface FieldSpec {
  name: string;
  expr: Expr;
}

export interface TransformSpec {
  version: 1;
  fields: FieldSpec[];
}

/** Every operator the executor understands. Used to validate LLM output. */
export const KNOWN_OPS = [
  "get",
  "const",
  "concat",
  "upper",
  "lower",
  "trim",
  "mul",
  "add",
  "round",
  "toNumber",
  "toString",
  "default",
  "coalesce",
  "replace",
  "slice",
  "lookup",
] as const;

// ---------------------------------------------------------------------------
// Frontend: generative-UI node DSL
// ---------------------------------------------------------------------------

export type UITone = "neutral" | "good" | "bad";

/** A closed set of renderable components. The LLM can only pick from these. */
export type UINode =
  | { type: "stack"; children: UINode[] }
  | { type: "row"; children: UINode[] }
  | { type: "heading"; text: string; level?: 1 | 2 | 3 }
  | { type: "text"; text: string }
  | { type: "stat"; label: string; value: string }
  | { type: "badge"; text: string; tone?: UITone }
  | { type: "table"; columns: string[]; rows: (string | number)[][] };

export const KNOWN_UI_TYPES = [
  "stack",
  "row",
  "heading",
  "text",
  "stat",
  "badge",
  "table",
] as const;

export interface UISpec {
  version: 1;
  root: UINode;
}
