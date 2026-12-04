// Router: task -> compiled tool + arguments, or a fallback to the browser.

import { MODELS, type Llm } from "../ai/llm";
import type { InputSchema, ToolSpec } from "../compiler";
import { listValues, pickFromList, type Lookup } from "../compiler/lookup";

/** A verified, non-superseded tool version (one row of D1 `tools`, spec parsed). */
export interface RoutableTool {
  tool: ToolSpec;
  version: number;
}

export interface Thresholds {
  /** At or above: fast path (if arguments are valid). */
  fast: number;
  /** At or above (and below fast): ask the user to confirm. Below: slow path. */
  confirm: number;
}

/** Starting points from the spec; tune on the demo tasks. */
export const DEFAULT_THRESHOLDS: Thresholds = { fast: 0.8, confirm: 0.65 };

export interface RouteInput {
  task: string;
  tools: RoutableTool[];
  /** One Llm per run; its calls() is the run's LLM-call count. */
  llm: Llm;
  /** TOOLS_INDEX binding. Without it (or when it has no vector for a current tool), the model picks from the tool list. */
  index?: ToolIndex;
  thresholds?: Thresholds;
  /** Allowed origins. Lookup lists are fetched only from these. */
  origins?: string[];
}

/** The part of the Vectorize binding the router uses (fits both Vectorize and VectorizeIndex types). */
export interface ToolIndex {
  query(vector: number[], options: { topK: number }): Promise<{ matches: { id: string; score: number }[] }>;
  upsert(vectors: { id: string; values: number[]; metadata?: Record<string, string | number> }[]): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

export interface RouteDecision {
  path: "fast" | "confirm" | "slow";
  toolId?: string;
  version?: number;
  args?: Record<string, unknown>;
  /** Cosine similarity from Vectorize; absent when the model picked the tool. */
  similarity?: number;
  matchedBy?: "vectorize" | "model";
  /** Required arguments the task did not give. */
  missing: string[];
  /** Arguments that failed validation, e.g. "email: not an email address". */
  invalid: string[];
  /** One line for the UI. */
  reason: string;
  llmCalls: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function vectorIdFor(toolId: string, version: number): string {
  return `${toolId}@${version}`;
}

interface Match {
  tool: RoutableTool;
  similarity?: number;
  matchedBy: "vectorize" | "model";
}

async function matchWithVectorize(input: RouteInput, index: ToolIndex): Promise<Match | null> {
  const [vector] = await input.llm.embed([input.task]);
  const res = await index.query(vector, { topK: 5 });
  const byId = new Map(input.tools.map((t) => [vectorIdFor(t.tool.id, t.version), t]));
  // Only verified, current versions are in `tools`; skip stale vectors.
  for (const m of res.matches) {
    const tool = byId.get(m.id);
    if (tool) return { tool, similarity: m.score, matchedBy: "vectorize" };
  }
  return null;
}

async function matchWithModel(input: RouteInput): Promise<Match | null> {
  const list = input.tools.map((t) => ({
    id: t.tool.id,
    description: t.tool.description,
    site: t.tool.domain,
    inputs: Object.keys(t.tool.inputSchema.properties),
  }));
  const reply = await input.llm.json<{ toolId?: string | null }>({
    model: MODELS.route,
    maxTokens: 64,
    schema: { type: "object", properties: { toolId: { type: ["string", "null"] } }, required: ["toolId"] },
    messages: [
      {
        role: "system",
        content:
          'Pick the tool that does the user\'s task, or none. Reply with JSON: {"toolId": "<id>"} or {"toolId": null}. Only pick a tool if it does exactly this kind of task on this kind of site.',
      },
      { role: "user", content: JSON.stringify({ task: input.task, tools: list }) },
    ],
  });
  const tool = input.tools.find((t) => t.tool.id === reply.toolId);
  return tool ? { tool, matchedBy: "model" } : null;
}

async function fillArgs(llm: Llm, task: string, tool: ToolSpec, origins: string[] = []): Promise<Record<string, unknown>> {
  const props: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(tool.inputSchema.properties)) {
    props[name] = { type: [p.type, "null"], description: p.description };
  }
  const reply = await llm.json<Record<string, unknown>>({
    model: MODELS.route,
    maxTokens: 256,
    schema: { type: "object", properties: props, required: Object.keys(props) },
    messages: [
      {
        role: "system",
        content: [
          "Fill the arguments for an API call from the user's task. Reply with one JSON object, one key per input.",
          "Use null for anything the task does not state. Never invent emails, names or ids.",
          "Format values like the examples (e.g. turn an event title into its slug form when the examples are slugs).",
        ].join("\n"),
      },
      { role: "user", content: JSON.stringify({ task, tool: tool.description, inputs: tool.inputSchema.properties }) },
    ],
  });
  const args = reply && typeof reply === "object" ? reply : {};
  // The model garbles long ids when it retypes them (1Z999AA… came back as E999AA…), so an id that
  // appears in the task verbatim is copied out of it by the shape of the tool's example.
  for (const [name, p] of Object.entries(tool.inputSchema.properties)) {
    const shape = idShape(exampleOf(p));
    const found = shape ? [...new Set(task.match(shape) ?? [])] : [];
    if (found.length === 1) args[name] = found[0];
  }
  // A task names "the Hackathon Mixer"; the tool needs its id. Read the site's own list, as the agent did.
  for (const [name, p] of Object.entries(tool.inputSchema.properties)) {
    const lookup = (p as { lookup?: Lookup }).lookup;
    if (!lookup || !origins.includes(new URL(lookup.url).origin)) continue;
    try {
      const res = await fetch(lookup.url, { headers: { accept: "application/json" }, redirect: "manual" });
      if (!res.ok) continue;
      const data = await res.json();
      const picked = pickFromList(task, data, lookup);
      if (picked) args[name] = picked;
      else if (!listValues(data, lookup).includes(String(args[name]))) delete args[name];
    } catch {
      // The list is a convenience; without it the user is asked for the value.
    }
  }
  return args;
}

function exampleOf(p: unknown): string | undefined {
  const { examples, description } = p as { examples?: unknown[]; description?: string };
  if (typeof examples?.[0] === "string") return examples[0];
  return description?.match(/e\.g\.\s*(\S+)/)?.[1];
}

/** A regex for ids shaped like the example: runs of letters and digits, at least 6 long, containing a digit. */
export function idShape(example?: string): RegExp | null {
  if (!example || example.length < 6 || !/\d/.test(example) || !/^[A-Za-z0-9_-]+$/.test(example)) return null;
  const body = example.replace(/[A-Za-z]+|\d+|[_-]/g, (run) =>
    /\d/.test(run) ? `\\d{${run.length}}` : /[A-Za-z]/.test(run) ? `[A-Za-z]{${run.length}}` : `\\${run}`,
  );
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, "g");
}

/** Check and coerce arguments against the tool's inputSchema. */
export function validateArgs(schema: InputSchema, raw: Record<string, unknown>): { args: Record<string, unknown>; missing: string[]; invalid: string[] } {
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const [name, p] of Object.entries(schema.properties)) {
    let v = raw[name];
    if (typeof v === "string") v = v.trim();
    if (v === undefined || v === null || v === "") {
      if (schema.required.includes(name)) missing.push(name);
      continue;
    }
    if (p.type === "string" && (typeof v === "number" || typeof v === "boolean")) v = String(v);
    if (p.type === "number" && typeof v === "string" && v !== "" && Number.isFinite(Number(v))) v = Number(v);
    if (p.type === "boolean" && (v === "true" || v === "false")) v = v === "true";
    if (typeof v !== p.type) {
      invalid.push(`${name}: expected ${p.type}`);
      continue;
    }
    if (p.format === "email" && !EMAIL.test(v as string)) {
      invalid.push(`${name}: not an email address`);
      continue;
    }
    args[name] = v;
  }
  return { args, missing, invalid };
}

/** Decide fast / confirm / slow for a task. Never throws on model errors; falls back to slow. */
export async function route(input: RouteInput): Promise<RouteDecision> {
  const th = input.thresholds ?? DEFAULT_THRESHOLDS;
  const base = { missing: [] as string[], invalid: [] as string[] };
  const done = (d: Omit<RouteDecision, "llmCalls" | "missing" | "invalid"> & Partial<RouteDecision>): RouteDecision => ({
    ...base,
    ...d,
    llmCalls: input.llm.calls(),
  });

  if (input.tools.length === 0) return done({ path: "slow", reason: "no verified tools yet" });

  let match: Match | null = null;
  try {
    if (input.index) {
      try {
        match = await matchWithVectorize(input, input.index);
      } catch {
        match = null;
      }
    }
    // Vectorize is eventually consistent: a just-verified tool may not be queryable yet.
    if (!match) match = await matchWithModel(input);
  } catch (err) {
    return done({ path: "slow", reason: `routing failed (${(err as Error).message}); using the browser` });
  }
  if (!match) return done({ path: "slow", reason: "no tool matches this task" });

  const { tool, similarity, matchedBy } = match;
  const ids = { toolId: tool.tool.id, version: tool.version, similarity, matchedBy };
  const sim = similarity === undefined ? "picked by the model" : `similarity ${similarity.toFixed(2)}`;
  if (similarity !== undefined && similarity < th.confirm) {
    return done({ path: "slow", ...ids, reason: `best match ${tool.tool.id} is too weak (${sim})` });
  }

  let raw: Record<string, unknown>;
  try {
    raw = await fillArgs(input.llm, input.task, tool.tool, input.origins);
  } catch (err) {
    return done({ path: "confirm", ...ids, reason: `matched ${tool.tool.id} (${sim}) but filling arguments failed: ${(err as Error).message}` });
  }
  const { args, missing, invalid } = validateArgs(tool.tool.inputSchema, raw);
  const confident = similarity === undefined || similarity >= th.fast;

  if (confident && missing.length === 0 && invalid.length === 0) {
    return done({ path: "fast", ...ids, args, reason: `matched ${tool.tool.id} (${sim})` });
  }
  const why = [
    !confident ? sim : "",
    missing.length ? `missing ${missing.join(", ")}` : "",
    invalid.length ? invalid.join("; ") : "",
  ]
    .filter(Boolean)
    .join("; ");
  return done({ path: "confirm", ...ids, args, missing, invalid, reason: `Use ${tool.tool.id}? (${why})` });
}

/** Add a verified tool version to TOOLS_INDEX. Call when a tool is saved as verified. */
export async function indexTool(llm: Llm, index: ToolIndex, tool: ToolSpec, version: number): Promise<void> {
  const [values] = await llm.embed([tool.description]);
  await index.upsert([{ id: vectorIdFor(tool.id, version), values, metadata: { toolId: tool.id, version, domain: tool.domain } }]);
}

/** Remove a superseded tool version from TOOLS_INDEX. */
export async function unindexTool(index: ToolIndex, toolId: string, version: number): Promise<void> {
  await index.deleteByIds([vectorIdFor(toolId, version)]);
}
