// Small helpers for walking JSON values and fuzzy text matching.

export type Scalar = string | number | boolean | null;

export type PathKey = string | number;

export interface Leaf {
  /** JSONPath to the value, e.g. $.events[0].id */
  path: string;
  /** Same location as a key list, e.g. ["events", 0, "id"] */
  keys: PathKey[];
  value: Scalar;
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Key list -> JSONPath, in the one format used everywhere in Shortcut. */
export function toJsonPath(keys: PathKey[]): string {
  return keys.reduce<string>(
    (p, k) => (typeof k === "number" ? `${p}[${k}]` : IDENT.test(k) ? `${p}.${k}` : `${p}[${JSON.stringify(k)}]`),
    "$",
  );
}

/** Every scalar value in a JSON value, with its JSONPath. */
export function leaves(value: unknown, keys: PathKey[] = [], out: Leaf[] = []): Leaf[] {
  if (value === undefined) return out;
  if (value === null || typeof value !== "object") {
    out.push({ path: toJsonPath(keys), keys, value: value as Scalar });
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => leaves(v, [...keys, i], out));
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) leaves(v, [...keys, k], out);
  return out;
}

/** Read a value by JSONPath in the format produced by toJsonPath ($, .key, [0], ["key"]). */
export function getByJsonPath(value: unknown, path: string): unknown {
  const keys = parseJsonPath(path);
  if (!keys) return undefined;
  let cur: unknown = value;
  for (const k of keys) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

/** Parse a JSONPath produced by toJsonPath. Returns null if it is not in that format. */
export function parseJsonPath(path: string): PathKey[] | null {
  if (!path.startsWith("$")) return null;
  const keys: PathKey[] = [];
  const re = /\.([A-Za-z_$][A-Za-z0-9_$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/y;
  re.lastIndex = 1;
  while (re.lastIndex < path.length) {
    const m = re.exec(path);
    if (!m) return null;
    if (m[1] !== undefined) keys.push(m[1]);
    else if (m[2] !== undefined) keys.push(Number(m[2]));
    else keys.push(JSON.parse(m[3]) as string);
  }
  return keys;
}

/** Lowercase, collapse every non-alphanumeric run to one space. */
export function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** True if `needle` appears in `haystackNorm` on word boundaries (after normalizing). */
export function containsPhrase(haystackNorm: string, needle: string): boolean {
  const n = normalize(needle);
  if (!n || !haystackNorm) return false;
  return ` ${haystackNorm} `.includes(` ${n} `);
}

/** A value worth matching: a string with 3+ meaningful chars or a number with 3+ digits. */
export function isMeaningful(v: Scalar): v is string | number {
  if (typeof v === "string") return normalize(v).replace(/ /g, "").length >= 3;
  if (typeof v === "number") return Number.isFinite(v) && String(Math.abs(v)).replace(/\D/g, "").length >= 3;
  return false;
}

/**
 * Looks like a server-generated value (token, nonce, id) rather than readable text:
 * no whitespace, 8+ chars, and either 16+ chars or mixed letters and digits.
 */
export function isOpaqueToken(s: string): boolean {
  if (s.length < 8 || /\s/.test(s)) return false;
  return s.length >= 16 || (/[0-9]/.test(s) && /[A-Za-z]/.test(s));
}

/** Parse a request body: JSON, then form-urlencoded, otherwise raw string. */
export function parseBody(raw: string | undefined | null, contentType?: string): unknown {
  if (raw == null || raw === "") return null;
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("json") || /^\s*[{[]/.test(raw)) {
    try {
      return JSON.parse(raw);
    } catch {
      // fall through
    }
  }
  if (ct.includes("application/x-www-form-urlencoded")) {
    const form: Record<string, string> = {};
    new URLSearchParams(raw).forEach((v, k) => (form[k] = v));
    return form;
  }
  return raw;
}

/** Parse a response body as JSON if possible, otherwise keep the text. */
export function parseResponse(text: string, truncated: boolean): unknown {
  if (!truncated && /^\s*[{["]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      // fall through
    }
  }
  return text;
}
