// The only module that talks to Amazon Bedrock. Every LLM call in the system
// funnels through here, so rate-limit discipline and cost control live in one
// place. Callers use this at *design time* (compiling a rule, building a view)
// and cache the result — never per-record.

import { AnthropicBedrockMantle } from "@anthropic-ai/bedrock-sdk";

// Bedrock model IDs carry an `anthropic.` prefix. Override per environment.
export const MODELS = {
  // Strong model for authoring transforms / UI specs.
  author: process.env.BEDROCK_AUTHOR_MODEL ?? "anthropic.claude-opus-4-8",
  // Cheap, fast model for the fuzzy per-record extraction fallback.
  extract: process.env.BEDROCK_EXTRACT_MODEL ?? "anthropic.claude-haiku-4-5",
} as const;

let client: AnthropicBedrockMantle | null = null;

function getClient(): AnthropicBedrockMantle {
  if (!client) {
    client = new AnthropicBedrockMantle({
      awsRegion: process.env.AWS_REGION ?? "us-east-1",
    });
  }
  return client;
}

/** Pull the first `{...}` or `[...]` JSON value out of a model response. */
export function extractJson(text: string): unknown {
  // Strip ```json fences if present.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1]! : text).trim();

  // Find the first balanced JSON object/array.
  const start = body.search(/[{[]/);
  if (start === -1) throw new Error("no JSON found in model output");
  const open = body[start]!;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) {
      return JSON.parse(body.slice(start, i + 1));
    }
  }
  throw new Error("unbalanced JSON in model output");
}

/** Strip a leading ```lang fence / trailing ``` from a code block, if present. */
export function stripFences(text: string): string {
  const m = text.match(/```(?:[\w-]+)?\s*\n([\s\S]*?)```/);
  return (m ? m[1]! : text).trim();
}

interface GenerateTextOptions {
  model: string;
  system: string;
  user: string;
  /** Runs on the fence-stripped text; throw to trigger one repair retry. */
  validate: (code: string) => void | Promise<void>;
  maxTokens?: number;
  think?: boolean;
}

/**
 * Ask Bedrock for a block of text/code (not JSON), fence-stripped and validated,
 * with one repair round-trip. Used by the design-time component generator.
 */
export async function generateText(opts: GenerateTextOptions): Promise<string> {
  const c = getClient();
  const messages: { role: "user" | "assistant"; content: string }[] = [
    { role: "user", content: opts.user },
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await c.messages.create({
      model: opts.model,
      max_tokens: opts.maxTokens ?? 4096,
      system: opts.system,
      ...(opts.think ? { thinking: { type: "adaptive" } } : {}),
      messages,
    });
    const raw = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const code = stripFences(raw);
    try {
      await opts.validate(code);
      return code;
    } catch (err) {
      if (attempt === 1) throw err;
      messages.push({ role: "assistant", content: raw });
      messages.push({
        role: "user",
        content: `That was invalid: ${(err as Error).message}. Return ONLY corrected code.`,
      });
    }
  }
  throw new Error("unreachable");
}

interface GenerateJsonOptions {
  model: string;
  system: string;
  user: string;
  /** Runs on the parsed JSON; throw to trigger a single repair retry. */
  validate: (value: unknown) => void;
  maxTokens?: number;
  /** Adaptive thinking improves authoring quality; leave off for cheap tasks. */
  think?: boolean;
}

/**
 * Ask Bedrock for a JSON value and validate it. The transform/UI DSLs are
 * recursive, which structured-output schemas can't express, so we prompt for
 * JSON and validate deterministically here — with one repair round-trip.
 */
export async function generateJson<T>(opts: GenerateJsonOptions): Promise<T> {
  const c = getClient();
  const messages: { role: "user" | "assistant"; content: string }[] = [
    { role: "user", content: opts.user },
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await c.messages.create({
      model: opts.model,
      max_tokens: opts.maxTokens ?? 4096,
      system: opts.system,
      ...(opts.think ? { thinking: { type: "adaptive" } } : {}),
      messages,
    });

    const text = res.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("");

    try {
      const value = extractJson(text);
      opts.validate(value);
      return value as T;
    } catch (err) {
      if (attempt === 1) throw err;
      // Feed the error back for a single self-repair.
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "user",
        content:
          `That was invalid: ${(err as Error).message}. ` +
          `Return ONLY corrected JSON, no prose, no code fences.`,
      });
    }
  }
  throw new Error("unreachable");
}
