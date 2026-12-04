/** Shared contract with the compiler. No model calls occur in this module. */
export interface Schema {
  type?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
  format?: string;
  additionalProperties?: boolean;
}
export interface ToolSpec {
  id: string;
  domain?: string;
  description?: string;
  method: string;
  urlTemplate: string;
  headersTemplate?: Record<string, string>;
  bodyTemplate?: unknown;
  prereqs?: { method: string; url: string; extract: Record<string, string> }[];
  inputSchema: Schema;
  outputSchema?: Schema;
  outputPath?: string;
}

export class ExecutionError extends Error {
  constructor(message: string, public status = 422) { super(message); }
}

export function parseOrigins(raw: string): string[] {
  const entries = raw.split(",").map(x => x.trim()).filter(Boolean);
  if (!entries.length) throw new ExecutionError("Allowed_Origin_List is misconfigured: no origins configured", 400);
  return entries.map(entry => {
    try {
      const u = new URL(entry);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.pathname !== "/" || u.search || u.hash) throw Error();
      return u.origin;
    } catch { throw new ExecutionError(`Allowed_Origin_List is misconfigured: invalid origin '${entry}'`, 400); }
  });
}

export function validate(value: unknown, schema: Schema, path = "args"): string[] {
  const errors: string[] = [];
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path} must be an object`];
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in obj)) errors.push(`${path}.${key} is required`);
    for (const [key, child] of Object.entries(obj)) {
      if (schema.properties?.[key]) errors.push(...validate(child, schema.properties[key], `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) return [`${path} must be an array`];
    if (schema.items) value.forEach((v, i) => errors.push(...validate(v, schema.items!, `${path}[${i}]`)));
  } else if (schema.type === "integer" ? !Number.isInteger(value) : schema.type === "null" ? value !== null : schema.type && typeof value !== schema.type) {
    errors.push(`${path} must be ${schema.type}`);
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} must match an allowed value`);
  if (schema.format === "email" && (typeof value !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) errors.push(`${path} must be an email`);
  return errors;
}

/** Deliberately supports only property/index paths, never evaluated expressions. */
export function readPath(value: unknown, path: string): unknown {
  if (!/^\$(?:\.[A-Za-z_][\w-]*|\[\d+\])*$/.test(path)) throw new ExecutionError(`Unsupported output path '${path}'`);
  const parts = path.slice(1).match(/[A-Za-z_][\w-]*|\d+/g) ?? [];
  return parts.reduce<unknown>((v, key) => v != null && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined, value);
}

function fill(value: unknown, args: Record<string, unknown>, encode = false): unknown {
  if (typeof value === "string") {
    const exact = value.match(/^\{\{([\w]+)\}\}$/);
    const lookup = (key: string): unknown => {
      if (!Object.hasOwn(args, key) || args[key] === undefined) throw new ExecutionError(`Missing template parameter '${key}'`);
      return args[key];
    };
    if (exact && !encode) return lookup(exact[1]);
    return value.replace(/\{\{([\w]+)\}\}/g, (_, key: string) => encode ? encodeURIComponent(String(lookup(key))) : String(lookup(key)));
  }
  if (Array.isArray(value)) return value.map(v => fill(v, args));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, fill(v, args)]));
  return value;
}

export async function executeTool(tool: ToolSpec, args: Record<string, unknown>, allowed: string[], fetcher: typeof fetch = fetch): Promise<{answer: unknown; ms: number}> {
  const errors = validate(args, tool.inputSchema);
  if (errors.length) throw new ExecutionError(errors.join("; "), 400);
  const start = Date.now();
  const values: Record<string, unknown> = { ...args };
  const base = new URL(tool.urlTemplate.replace(/\{\{[\w]+\}\}/g, "placeholder"));
  const check = (url: URL) => {
    if (!allowed.includes(url.origin) || url.username || url.password) throw new ExecutionError(`origin not allowed: ${url.origin}`, 403);
  };
  check(base);
  // Validate every static destination before even fetching a prerequisite.
  for (const pre of tool.prereqs ?? []) check(new URL(pre.url, base));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const requestJson = async (url: URL, init: RequestInit): Promise<unknown> => {
    check(url);
    const response = await fetcher(url.href, { ...init, redirect: "manual", signal: controller.signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location) check(new URL(location, url));
      throw new ExecutionError("Redirects are not replayed; recompile using the final API URL", 502);
    }
    if (!response.ok) throw new ExecutionError(`Upstream returned HTTP ${response.status}`, 502);
    return response.json();
  };
  try {
    for (const pre of tool.prereqs ?? []) {
      const data = await requestJson(new URL(String(fill(pre.url, values, true)), base), { method: pre.method });
      for (const [name, path] of Object.entries(pre.extract)) {
        const result = readPath(data, path);
        if (result == null) throw new ExecutionError(`Prerequisite output '${path}' is missing`);
        values[name] = result;
      }
    }
    const url = new URL(String(fill(tool.urlTemplate, values, true)));
    const headers = fill(tool.headersTemplate ?? {}, values) as Record<string, string>;
    const body = tool.bodyTemplate === undefined ? undefined : JSON.stringify(fill(tool.bodyTemplate, values));
    if (body && !Object.keys(headers).some(k => k.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
    const data = await requestJson(url, { method: tool.method, headers, body });
    if (tool.outputSchema) {
      const invalid = validate(data, tool.outputSchema, "response");
      if (invalid.length) throw new ExecutionError(invalid.join("; "), 502);
    }
    const answer = readPath(data, tool.outputPath ?? "$");
    if (answer === undefined || answer === null || answer === "") throw new ExecutionError("outputPath resolved to an empty value", 502);
    return { answer, ms: Date.now() - start };
  } catch (error) {
    if (error instanceof ExecutionError) throw error;
    throw new ExecutionError(controller.signal.aborted ? "Tool call timed out after 5 seconds" : "Tool request failed", 502);
  } finally { clearTimeout(timer); }
}
