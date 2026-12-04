// Resolving ids a task only names. The agent finds "ColorStack Social" by searching the site, and the
// search response pairs the title with the id the key request needs (cs-social). The compiler records
// where that list lives; the router fetches it later and matches the title named in a new task.

export interface Lookup {
  /** GET URL of the list, without its query string. */
  url: string;
  /** Executor-style path to the array in the response: "$" or "$.events". */
  path: string;
  /** Item field holding the value the key request uses. */
  value: string;
  /** Item field holding the human name a task mentions. */
  label: string;
}

interface Recorded {
  method: string;
  url: string;
  status: number | null;
  response: unknown;
  seq: number;
}

type Item = Record<string, unknown>;

function arrays(value: unknown, path = "$", out: { path: string; items: Item[] }[] = []) {
  if (Array.isArray(value)) {
    const items = value.filter((v): v is Item => !!v && typeof v === "object" && !Array.isArray(v));
    if (items.length) out.push({ path, items });
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) if (/^[A-Za-z_][\w-]*$/.test(k)) arrays(v, `${path}.${k}`, out);
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Find a list request, earlier in the run than the key request, whose items carry `value` next to a name the task mentions. */
export function findLookup(value: string, task: string, requests: Recorded[], keySeq: number, origin: string): Lookup | undefined {
  const t = ` ${norm(task)} `;
  for (const r of requests) {
    if (r.method !== "GET" || r.status !== 200 || r.seq >= keySeq || !r.url.startsWith(origin)) continue;
    for (const { path, items } of arrays(r.response)) {
      for (const item of items) {
        const valueField = Object.keys(item).find((k) => item[k] === value);
        if (!valueField) continue;
        const labels = Object.keys(item).filter((k) => k !== valueField && typeof item[k] === "string" && norm(item[k] as string).length > 2);
        const label = labels.find((k) => t.includes(` ${norm(item[k] as string)} `)) ?? labels.find((k) => /^(title|name|label)$/i.test(k));
        if (!label) continue;
        const u = new URL(r.url);
        return { url: u.origin + u.pathname, path, value: valueField, label };
      }
    }
  }
  return undefined;
}

function readList(data: unknown, path: string): Item[] {
  let cur = data;
  for (const key of path.split(".").slice(1)) cur = cur && typeof cur === "object" ? (cur as Item)[key] : undefined;
  return Array.isArray(cur) ? cur.filter((v): v is Item => !!v && typeof v === "object") : [];
}

export function listValues(data: unknown, lookup: Lookup): string[] {
  return readList(data, lookup.path).map((item) => String(item[lookup.value]));
}

/** Pick the item whose label the task names: an exact phrase wins (longest first), else the best word overlap of at least 60%. */
export function pickFromList(task: string, data: unknown, lookup: Lookup): string | undefined {
  const t = ` ${norm(task)} `;
  const words = new Set(norm(task).split(" "));
  let best: { v: string; score: number } | undefined;
  for (const item of readList(data, lookup.path)) {
    const label = item[lookup.label], v = item[lookup.value];
    if (typeof label !== "string" || (typeof v !== "string" && typeof v !== "number")) continue;
    const n = norm(label);
    const parts = n.split(" ").filter(Boolean);
    const score = t.includes(` ${n} `) ? 1 + n.length / 1000 : parts.filter((w) => words.has(w)).length / parts.length;
    if (score >= 0.6 && (!best || score > best.score)) best = { v: String(v), score };
  }
  return best?.v;
}
