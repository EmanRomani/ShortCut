// Turns the key request (+ prereqs) from one or two slow runs into a parameterized tool.
// Parameters come from diffing two runs; the LLM only names them and writes descriptions.

import { getByJsonPath, isOpaqueToken, leaves, userValueMatcher, type CapturedRequest, type Scalar, type ScoredRequest } from "../capture";
import { MODELS, type Llm } from "../ai/llm";
import {
  buildTemplates,
  defaultParamName,
  defaultVarName,
  fieldIdForInjection,
  parseRequest,
  type Field,
  type FieldTemplate,
  type ParsedRequest,
} from "./fields";
import { findLookup } from "./lookup";
import type { CompileResult, CompileRun, DiffRow, FieldRole, InputProperty, InputSchema, ToolPrereq, ToolSpec } from "./types";

export interface CompileInput {
  run1: CompileRun;
  /** Same task with different inputs. Omit for the single-run fallback. */
  run2?: CompileRun;
  llm: Llm;
  /** Self-healing: the tool being replaced. Its id and parameter names are reused. */
  previous?: ToolSpec;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME = /^[a-z][A-Za-z0-9]{0,39}$/;
/** Paths src/executor.ts readPath() accepts. */
const EXECUTOR_PATH = /^\$(?:\.[A-Za-z_][\w-]*|\[\d+\])*$/;
const MAX_RESPONSE_FIELDS = 30;

interface Derived {
  varName: string;
  prereqId: string;
  from: string;
  token: string;
}

function keyOf(run: CompileRun): ScoredRequest {
  const key = run.keyResult.key;
  if (run.keyResult.status !== "found" || !key) {
    throw new Error("compile needs a found key request; resolve ambiguous results with pickKeyRequest first");
  }
  return key;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Field id -> prereq variable, for every value the key request takes from a prereq response. */
function derivedFields(key: ScoredRequest, requests: CapturedRequest[], parsed: ParsedRequest): Map<string, Derived> {
  const out = new Map<string, Derived>();
  const used = new Set<string>();
  for (const link of key.prereqs) {
    const prereq = requests.find((r) => r.id === link.requestId);
    for (const { from, to } of link.extract) {
      const fieldId = fieldIdForInjection(to);
      const field = parsed.fields.find((f) => f.id === fieldId);
      const token = getByJsonPath(prereq?.response, from);
      if (!field || typeof token !== "string" || !EXECUTOR_PATH.test(from)) continue;
      let varName = defaultVarName(field);
      for (let i = 2; used.has(varName); i++) varName = `${defaultVarName(field)}${i}`;
      used.add(varName);
      out.set(fieldId, { varName, prereqId: link.requestId, from, token });
    }
  }
  return out;
}

function prereqSpecs(key: ScoredRequest, derived: Map<string, Derived>, origin: string): ToolPrereq[] {
  return key.prereqs
    .map((link) => {
      const extract: Record<string, string> = {};
      for (const d of derived.values()) if (d.prereqId === link.requestId) extract[d.varName] = d.from;
      const u = new URL(link.url);
      return { method: link.method.toUpperCase(), url: u.origin === origin ? u.pathname + u.search : link.url, extract };
    })
    .filter((p) => Object.keys(p.extract).length > 0);
}

interface Classified {
  diff: DiffRow[];
  params: Field[];
  /** Single-run only: fields the LLM may promote to params. */
  candidates: Field[];
  /** run2 value per param field id, for examples. */
  run2Values: Map<string, Scalar>;
  dropHeaders: Set<string>;
  warnings: string[];
}

function classifyTwoRun(p1: ParsedRequest, p2: ParsedRequest, derived: Map<string, Derived>, run1: CompileRun, run2: CompileRun): Classified {
  const isUser1 = userValueMatcher(run1.task, run1.typedValues);
  const isUser2 = userValueMatcher(run2.task, run2.typedValues);
  const f2 = new Map(p2.fields.map((f) => [f.id, f]));
  const out: Classified = { diff: [], params: [], candidates: [], run2Values: new Map(), dropHeaders: new Set(), warnings: [] };

  for (const f of p1.fields) {
    const other = f2.get(f.id);
    const v2 = other ? other.value : null;
    let role: FieldRole;
    if (derived.has(f.id)) role = "derived";
    else if (f.secret) {
      out.dropHeaders.add(f.id);
      out.warnings.push(`dropped credential header ${f.id}; compiled tools never store captured secrets`);
      continue;
    } else if (other && deepEqual(f.value, v2)) role = "constant";
    else if (
      other &&
      typeof f.value === "string" &&
      typeof v2 === "string" &&
      isOpaqueToken(f.value) &&
      isOpaqueToken(v2) &&
      !isUser1(f.value) &&
      !isUser2(v2)
    ) {
      // Changes between runs but the user never supplied it: a per-request nonce, not a parameter.
      role = "constant";
      out.warnings.push(`${f.id} changes per request but no prereq provides it; kept run 1's value (verification will catch it if it matters)`);
    } else {
      role = "param";
      out.params.push(f);
      if (other) out.run2Values.set(f.id, v2);
      else out.warnings.push(`${f.id} only appears in run 1; made it an optional parameter`);
    }
    out.diff.push({ field: f.id, run1: f.value, run2: v2, role });
  }
  for (const f of p2.fields) {
    if (!p1.fields.some((x) => x.id === f.id)) out.warnings.push(`${f.id} only appears in run 2; left out of the tool`);
  }
  return out;
}

function classifySingleRun(p1: ParsedRequest, derived: Map<string, Derived>, run1: CompileRun): Classified {
  const isTaskOrTyped = userValueMatcher(run1.task, run1.typedValues);
  const isTyped = userValueMatcher("", run1.typedValues);
  // Path segments like "rsvp" often repeat a word of the task ("RSVP Amani to ..."), so
  // they only count as user values if the agent typed them; otherwise the LLM decides.
  const isUser = (f: Field, v: string | number) => (f.loc.in === "path" ? isTyped(v) : isTaskOrTyped(v));
  const out: Classified = { diff: [], params: [], candidates: [], run2Values: new Map(), dropHeaders: new Set(), warnings: [] };
  for (const f of p1.fields) {
    let role: FieldRole;
    if (derived.has(f.id)) role = "derived";
    else if (f.secret) {
      out.dropHeaders.add(f.id);
      out.warnings.push(`dropped credential header ${f.id}; compiled tools never store captured secrets`);
      continue;
    } else if ((typeof f.value === "string" || typeof f.value === "number") && isUser(f, f.value)) {
      role = "param";
      out.params.push(f);
    } else {
      role = "constant";
      if (f.loc.in !== "header") out.candidates.push(f);
    }
    out.diff.push({ field: f.id, run1: f.value, run2: null, role });
  }
  return out;
}

interface Naming {
  description?: string;
  params?: { field?: string; name?: string; description?: string }[];
  outputPath?: string;
}

const NAMING_SCHEMA = {
  type: "object",
  properties: {
    description: { type: "string" },
    params: {
      type: "array",
      items: {
        type: "object",
        properties: { field: { type: "string" }, name: { type: "string" }, description: { type: "string" } },
        required: ["field", "name", "description"],
      },
    },
    outputPath: { type: "string" },
  },
  required: ["description", "params"],
};

function clip(v: unknown, n = 80): unknown {
  return typeof v === "string" && v.length > n ? `${v.slice(0, n)}…` : v;
}

async function askNames(
  llm: Llm,
  input: CompileInput,
  key: ScoredRequest,
  c: Classified,
  responseFields: { path: string; value: unknown }[] | null,
): Promise<Naming> {
  const payload = {
    task: input.run1.task,
    secondTask: input.run2?.task,
    request: `${key.request.method} ${key.request.url}`,
    params: c.params.map((f) => ({ field: f.id, run1: clip(f.value), run2: clip(c.run2Values.get(f.id)) })),
    candidates: c.candidates.length ? c.candidates.map((f) => ({ field: f.id, value: clip(f.value) })) : undefined,
    responseFields: responseFields ?? undefined,
    previousParamNames: input.previous ? Object.keys(input.previous.inputSchema.properties) : undefined,
  };
  const rules = [
    "You name the inputs of an HTTP API tool that was compiled from a browser run.",
    "Reply with one JSON object: {description, params: [{field, name, description}], outputPath?}.",
    "description: one line starting with a verb, saying what the tool does, e.g. \"RSVP a person to an event by event id\".",
    "params: one entry per item in `params`, keeping its `field`. name is lowerCamelCase (eventId, email). description is short and may give an example value.",
    payload.candidates
      ? "candidates are fields seen once. Add a candidate to params only if a user would change it between calls (which item, a search term). Leave fixed values out."
      : "",
    payload.responseFields ? "outputPath: pick the JSONPath from responseFields that holds the answer to the task." : "",
    payload.previousParamNames ? "Reuse previousParamNames where the meaning matches." : "",
  ]
    .filter(Boolean)
    .join("\n");
  return llm.json<Naming>({
    model: MODELS.compile,
    schema: NAMING_SCHEMA,
    messages: [
      { role: "system", content: rules },
      { role: "user", content: JSON.stringify(payload) },
    ],
  });
}

function propertyFor(f: Field, run2: Scalar | undefined, description: string | undefined): InputProperty {
  const values = [f.value, run2].filter((v): v is string | number | boolean => v !== null && v !== undefined);
  const type = typeof f.value === "number" ? "number" : typeof f.value === "boolean" ? "boolean" : "string";
  const prop: InputProperty = { type };
  if (description) prop.description = description;
  if (values.some((v) => typeof v === "string" && EMAIL.test(v))) prop.format = "email";
  else if (values.length) prop.examples = [...new Set(values)];
  return prop;
}

/** Strip a version suffix: events_rsvp_v3 -> events_rsvp. */
export function baseToolId(id: string): string {
  return id.replace(/_v\d+$/, "");
}

/** The id the compiler will give a tool built from this key request URL (before versioning). */
export function baseToolIdFor(url: string): string {
  const u = new URL(url);
  return toolIdFor(u.origin, u.pathname.split("/").slice(1));
}

function toolIdFor(origin: string, segments: string[]): string {
  const host = new URL(origin).hostname.split(".")[0].replace(/-demo$/i, "");
  const last = [...segments].reverse().find((s) => s && /^[A-Za-z][A-Za-z0-9_-]*$/.test(s) && !/^v\d+$/i.test(s) && s !== "api") ?? "call";
  return `${host}_${last}`.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
}

/** Compile one or two runs into a tool. Never throws on LLM problems; falls back to default names. */
export async function compileTool(input: CompileInput): Promise<CompileResult> {
  const key1 = keyOf(input.run1);
  const p1 = parseRequest(key1.request);
  const derived = derivedFields(key1, input.run1.keyResult.requests, p1);
  const warnings: string[] = [];

  let inferred: ToolSpec["inferred"] = "single-run";
  let c: Classified;
  if (input.run2) {
    const key2 = keyOf(input.run2);
    const p2 = parseRequest(key2.request);
    const sameEndpoint = p1.method === p2.method && p1.origin === p2.origin && p1.segments.length === p2.segments.length;
    if (sameEndpoint) {
      const derived2 = derivedFields(key2, input.run2.keyResult.requests, p2);
      for (const [id, d] of derived2) if (!derived.has(id)) derived.set(id, d);
      c = classifyTwoRun(p1, p2, derived, input.run1, input.run2);
      inferred = "two-run";
    } else {
      warnings.push(`runs hit different endpoints (${p1.method} ${key1.request.url} vs ${p2.method} ${key2.request.url}); used single-run inference`);
      c = classifySingleRun(p1, derived, input.run1);
    }
  } else {
    c = classifySingleRun(p1, derived, input.run1);
  }
  warnings.push(...c.warnings);

  // outputPath: the response value that matched the answer, else ask the LLM.
  const answerPath = key1.signals.find((s) => s.name === "answer_in_response")?.path;
  const response = key1.request.response;
  const responseFields =
    !answerPath && response && typeof response === "object"
      ? leaves(response)
          .slice(0, MAX_RESPONSE_FIELDS)
          .map((l) => ({ path: l.path, value: clip(l.value, 60) }))
      : null;

  let naming: Naming = {};
  try {
    naming = await askNames(input.llm, input, key1, c, responseFields);
  } catch (err) {
    warnings.push(`LLM naming failed (${(err as Error).message}); used default names`);
  }

  // Promote single-run candidates the LLM picked, plus (self-healing) any whose default
  // name matches a parameter of the tool being replaced.
  const candidateIds = new Set(c.candidates.map((f) => f.id));
  const previousNames = new Set(input.previous ? Object.keys(input.previous.inputSchema.properties) : []);
  const promote = (f: Field) => {
    c.params.push(f);
    candidateIds.delete(f.id);
    const row = c.diff.find((r) => r.field === f.id);
    if (row) row.role = "param";
  };
  for (const n of naming.params ?? []) {
    if (n.field && candidateIds.has(n.field)) promote(c.candidates.find((x) => x.id === n.field)!);
  }
  for (const f of [...c.candidates]) {
    if (candidateIds.has(f.id) && previousNames.has(defaultParamName(f, p1))) promote(f);
  }

  // Names: LLM's if valid and unique, else defaults.
  const taken = new Set([...derived.values()].map((d) => d.varName));
  const names = new Map<string, string>();
  const descs = new Map<string, string>();
  for (const f of c.params) {
    const n = naming.params?.find((x) => x.field === f.id);
    let name = n?.name && NAME.test(n.name) && !taken.has(n.name) ? n.name : defaultParamName(f, p1);
    const base = name;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    names.set(f.id, name);
    if (typeof n?.description === "string" && n.description.trim()) descs.set(f.id, n.description.trim().slice(0, 200));
  }

  const templates = new Map<string, FieldTemplate>();
  for (const [id, d] of derived) {
    const f = p1.fields.find((x) => x.id === id)!;
    templates.set(id, f.value === d.token ? { kind: "var", name: d.varName } : { kind: "embedded", name: d.varName, token: d.token });
  }
  for (const f of c.params) templates.set(f.id, { kind: "var", name: names.get(f.id)! });

  const { urlTemplate, headersTemplate, bodyTemplate } = buildTemplates(p1, templates, c.dropHeaders);

  const inputSchema: InputSchema = { type: "object", required: [], properties: {} };
  for (const f of c.params) {
    const name = names.get(f.id)!;
    const prop = propertyFor(f, c.run2Values.get(f.id), descs.get(f.id));
    // Self-healing: keep the old version's example values (the verifier draws fresh inputs from them).
    const oldExamples = input.previous?.inputSchema.properties[name]?.examples;
    if (prop.examples && oldExamples) prop.examples = [...new Set([...prop.examples, ...oldExamples])].slice(0, 5);
    const lookup = typeof f.value === "string" ? findLookup(f.value, input.run1.task, input.run1.keyResult.requests, key1.request.seq, p1.origin) : undefined;
    const keptLookup = lookup ?? input.previous?.inputSchema.properties[name]?.lookup;
    if (keptLookup) prop.lookup = keptLookup;
    inputSchema.properties[name] = prop;
    const optional = inferred === "two-run" && !c.run2Values.has(f.id);
    if (!optional) inputSchema.required.push(name);
  }

  let outputPath = answerPath ?? "$";
  if (!answerPath && responseFields && naming.outputPath) {
    if (responseFields.some((r) => r.path === naming.outputPath)) outputPath = naming.outputPath;
    else warnings.push(`LLM outputPath ${naming.outputPath} is not in the response; used $`);
  }
  if (!EXECUTOR_PATH.test(outputPath)) {
    warnings.push(`outputPath ${outputPath} uses syntax the executor can't read; used $`);
    outputPath = "$";
  }

  const runArgs: Record<string, unknown>[] = [{}];
  if (inferred === "two-run") runArgs.push({});
  for (const f of c.params) {
    const name = names.get(f.id)!;
    runArgs[0][name] = f.value;
    if (runArgs[1] && c.run2Values.has(f.id)) runArgs[1][name] = c.run2Values.get(f.id);
  }

  const description =
    typeof naming.description === "string" && naming.description.trim()
      ? naming.description.trim().split("\n")[0].slice(0, 200)
      : `${p1.method} ${new URL(key1.request.url).pathname}`;

  const tool: ToolSpec = {
    id: input.previous ? baseToolId(input.previous.id) : toolIdFor(p1.origin, p1.segments),
    domain: new URL(p1.origin).hostname,
    description,
    prereqs: prereqSpecs(key1, derived, p1.origin),
    method: p1.method,
    urlTemplate,
    headersTemplate,
    inputSchema,
    outputPath,
    inferred,
  };
  if (bodyTemplate !== null) tool.bodyTemplate = bodyTemplate;
  return { tool, diff: c.diff, warnings, runArgs };
}
