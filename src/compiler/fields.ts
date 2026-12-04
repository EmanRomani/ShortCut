// Splits a captured request into fields (path segments, query params, headers,
// body values) and rebuilds templates from them.

import { BROWSER_HEADERS, SECRET_HEADERS, leaves, toJsonPath, type CapturedRequest, type InjectionPoint, type PathKey, type Scalar } from "../capture";

export type FieldLoc =
  | { in: "path"; index: number }
  | { in: "query"; index: number; name: string }
  | { in: "header"; name: string }
  /** keys = [] means the whole raw (non-JSON) body. */
  | { in: "body"; keys: PathKey[] };

export interface Field {
  id: string;
  loc: FieldLoc;
  value: Scalar;
  secret?: boolean;
}

export interface ParsedRequest {
  method: string;
  origin: string;
  segments: string[];
  query: [string, string][];
  fields: Field[];
  body: unknown;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function bodyFieldId(keys: PathKey[]): string {
  return keys.length === 0 ? "body" : `body${toJsonPath(keys).slice(1)}`;
}

/** Field id the prereq finder's injection point refers to. */
export function fieldIdForInjection(to: InjectionPoint): string {
  if (to.in === "header") return `header.${to.name.toLowerCase()}`;
  if (to.in === "query") return `query.${to.name}`;
  return to.path === "$" ? "body" : `body${to.path.slice(1)}`;
}

export function parseRequest(req: CapturedRequest): ParsedRequest {
  const url = new URL(req.url);
  const segments = url.pathname.split("/").slice(1);
  const query: [string, string][] = [];
  url.searchParams.forEach((value, name) => query.push([name, value]));
  const fields: Field[] = [];

  segments.forEach((s, index) => {
    if (s !== "") fields.push({ id: `path[${index}]`, loc: { in: "path", index }, value: decode(s) });
  });
  const seen = new Map<string, number>();
  query.forEach(([name, value], index) => {
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    fields.push({ id: n === 0 ? `query.${name}` : `query.${name}[${n}]`, loc: { in: "query", index, name }, value });
  });
  for (const [rawName, value] of Object.entries(req.headers)) {
    const name = rawName.toLowerCase();
    if (BROWSER_HEADERS.test(name)) continue;
    fields.push({ id: `header.${name}`, loc: { in: "header", name }, value, secret: SECRET_HEADERS.test(name) || undefined });
  }
  if (typeof req.body === "string") {
    fields.push({ id: "body", loc: { in: "body", keys: [] }, value: req.body });
  } else if (req.body != null) {
    for (const l of leaves(req.body)) fields.push({ id: bodyFieldId(l.keys), loc: { in: "body", keys: l.keys }, value: l.value });
  }
  return { method: req.method.toUpperCase(), origin: url.origin, segments, query, fields, body: req.body };
}

/** How a field is written in the template. */
export type FieldTemplate =
  | { kind: "constant" }
  | { kind: "var"; name: string }
  /** Replace `token` inside the value with {{name}} (e.g. "Bearer <token>"). */
  | { kind: "embedded"; name: string; token: string };

function render(value: Scalar, t: FieldTemplate | undefined): Scalar {
  if (!t || t.kind === "constant") return value;
  if (t.kind === "var") return `{{${t.name}}}`;
  const s = String(value);
  return s === t.token ? `{{${t.name}}}` : s.split(t.token).join(`{{${t.name}}}`);
}

function setAt(root: unknown, keys: PathKey[], value: unknown): void {
  let cur = root as Record<string | number, unknown>;
  for (let i = 0; i < keys.length - 1; i++) cur = cur[keys[i]] as Record<string | number, unknown>;
  cur[keys[keys.length - 1]] = value;
}

export interface Templates {
  urlTemplate: string;
  headersTemplate: Record<string, string>;
  bodyTemplate: unknown;
}

/** Rebuild URL, headers and body with placeholders. Header fields in `dropHeaders` are left out. */
export function buildTemplates(p: ParsedRequest, templates: Map<string, FieldTemplate>, dropHeaders: Set<string>): Templates {
  const byLoc = (pred: (f: Field) => boolean) => p.fields.find(pred);

  const path = p.segments
    .map((s, index) => {
      const f = byLoc((x) => x.loc.in === "path" && x.loc.index === index);
      const t = f && templates.get(f.id);
      return t && t.kind !== "constant" ? String(render(f.value, t)) : s;
    })
    .join("/");
  const qs = p.query
    .map(([name, value], index) => {
      const f = byLoc((x) => x.loc.in === "query" && x.loc.index === index);
      const t = f && templates.get(f.id);
      const v = t && t.kind !== "constant" ? String(render(f.value, t)) : encodeURIComponent(value);
      return `${encodeURIComponent(name)}=${v}`;
    })
    .join("&");

  const headersTemplate: Record<string, string> = {};
  for (const f of p.fields) {
    if (f.loc.in !== "header" || dropHeaders.has(f.id)) continue;
    headersTemplate[f.loc.name] = String(render(f.value, templates.get(f.id)));
  }

  let bodyTemplate: unknown = null;
  if (typeof p.body === "string") {
    const f = byLoc((x) => x.id === "body");
    bodyTemplate = f ? render(f.value, templates.get(f.id)) : p.body;
  } else if (p.body != null) {
    bodyTemplate = structuredClone(p.body);
    for (const f of p.fields) {
      if (f.loc.in !== "body" || f.loc.keys.length === 0) continue;
      const t = templates.get(f.id);
      if (t && t.kind !== "constant") setAt(bodyTemplate, f.loc.keys, render(f.value, t));
    }
  }

  return { urlTemplate: `${p.origin}/${path}${qs ? `?${qs}` : ""}`, headersTemplate, bodyTemplate };
}

/** lowerCamelCase identifier from any label: "x-csrf-token" -> "xCsrfToken". */
export function camel(label: string): string {
  const parts = label.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const id = parts.map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1))).join("");
  return /^[A-Za-z]/.test(id) ? id : `p${id}`;
}

/** Default parameter name for a field when the LLM gives none. */
export function defaultParamName(f: Field, p: ParsedRequest): string {
  switch (f.loc.in) {
    case "body": {
      const keys = f.loc.keys;
      const lastStr = [...keys].reverse().find((k): k is string => typeof k === "string");
      return lastStr ? camel(lastStr) : "body";
    }
    case "query":
      return camel(f.loc.name);
    case "header":
      return camel(f.loc.name.replace(/^x-/i, ""));
    case "path": {
      const prev = p.segments.slice(0, f.loc.index).reverse().find((s) => s !== "");
      if (!prev || /^v\d+$/i.test(prev) || prev === "api") return `segment${f.loc.index}`;
      return `${camel(decode(prev).replace(/(ies)$/i, "y").replace(/s$/i, ""))}Id`;
    }
  }
}

/** Default prereq variable name: "x-csrf-token" -> "csrf". */
export function defaultVarName(f: Field): string {
  const base =
    f.loc.in === "header" || f.loc.in === "query"
      ? f.loc.name
      : f.loc.in === "body"
        ? String([...f.loc.keys].reverse().find((k) => typeof k === "string") ?? "value")
        : "value";
  const trimmed = base.replace(/^x-/i, "").replace(/[-_]?token$/i, "");
  return camel(trimmed || base);
}
