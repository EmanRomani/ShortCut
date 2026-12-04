// Key-request finder: ranks captured requests to find the one that did the work,
// and detects prereqs whose response values are reused in it (e.g. a CSRF token).

import { containsPhrase, isMeaningful, isOpaqueToken, leaves, normalize } from "./json";
import { toRequestEvent } from "./capture";
import { BROWSER_HEADERS } from "./filter";
import type {
  CapturedRequest,
  FindKeyRequestInput,
  InjectionPoint,
  KeyRequestResult,
  PrereqLink,
  RequestEventData,
  ScoredRequest,
  Signal,
} from "./types";

export const POINTS = {
  answer_in_response: 5,
  mutating_action: 3,
  task_value_in_request: 3,
  api_path: 1,
  after_last_type: 1,
} as const;

/** A winner needs at least this score and no tie to skip the LLM. */
export const MIN_CONFIDENT_SCORE = 3;
export const MAX_CANDIDATES = 3;

const MUTATING = new Set(["POST", "PUT", "PATCH"]);
const ACTION_WORDS =
  /\b(rsvp|register|sign ?up|signup|submit|book|reserve|create|add|send|buy|order|purchase|apply|subscribe|join|cancel|update|delete|remove|post|save|enroll)\w*\b/i;

export function isActionTask(task: string): boolean {
  return ACTION_WORDS.test(task);
}

function succeeded(r: CapturedRequest): boolean {
  return r.status !== null && r.status >= 200 && r.status < 400;
}

function safeUrl(u: string): URL | null {
  try {
    return new URL(u);
  } catch {
    return null;
  }
}

/** Scalar values the request sends: query params + body leaves, with labels for the UI. */
function requestValues(r: CapturedRequest): { where: string; value: string | number }[] {
  const out: { where: string; value: string | number }[] = [];
  const url = safeUrl(r.url);
  url?.searchParams.forEach((v, k) => out.push({ where: `query.${k}`, value: v }));
  if (typeof r.body === "string") out.push({ where: "body", value: r.body });
  else for (const l of leaves(r.body)) if (l.value !== null && typeof l.value !== "boolean") out.push({ where: `body${l.path.slice(1)}`, value: l.value });
  return out.filter((v) => isMeaningful(v.value));
}

interface Context {
  taskNorm: string;
  answerNorm: string;
  typedNorm: string[];
  isAction: boolean;
  lastTypeAt: number | null;
}

/**
 * Returns a test for "this value came from the user" (task text or a typed field).
 * The compiler uses it for the single-run fallback.
 */
export function userValueMatcher(task: string, typedValues: string[] = []): (v: string | number) => boolean {
  const ctx = makeContext({ task, answer: null, requests: [], typedValues });
  return (v) => isUserValue(v, ctx);
}

/** True if a value comes from the user (task text or a typed field), not from the server. */
function isUserValue(v: string | number, ctx: Context): boolean {
  const s = String(v);
  const n = normalize(s);
  if (!n) return false;
  return containsPhrase(ctx.taskNorm, s) || ctx.typedNorm.some((t) => t === n || containsPhrase(t, s) || containsPhrase(n, t));
}

function answerSignal(r: CapturedRequest, ctx: Context): Signal | null {
  if (!ctx.answerNorm || r.response == null) return null;
  if (typeof r.response === "string") {
    const respNorm = normalize(r.response);
    if (respNorm && containsPhrase(respNorm, ctx.answerNorm)) {
      return { name: "answer_in_response", points: POINTS.answer_in_response, detail: "response text contains the final answer" };
    }
    return null;
  }
  // A response value that shows up in the answer but was not given in the task.
  for (const l of leaves(r.response)) {
    if (!isMeaningful(l.value)) continue;
    if (isUserValue(l.value, ctx)) continue;
    if (containsPhrase(ctx.answerNorm, String(l.value))) {
      return {
        name: "answer_in_response",
        points: POINTS.answer_in_response,
        detail: `response ${l.path} = ${JSON.stringify(l.value)} appears in the answer`,
        path: l.path,
      };
    }
  }
  return null;
}

function taskValueSignal(r: CapturedRequest, ctx: Context): Signal | null {
  const hits = requestValues(r).filter((v) => isUserValue(v.value, ctx));
  if (hits.length === 0) return null;
  return {
    name: "task_value_in_request",
    points: POINTS.task_value_in_request,
    detail: `sends task values: ${hits.map((h) => `${h.where}=${JSON.stringify(h.value)}`).join(", ")}`,
  };
}

function scoreRequest(r: CapturedRequest, ctx: Context): { score: number; signals: Signal[] } {
  const signals: Signal[] = [];
  const answer = answerSignal(r, ctx);
  if (answer) signals.push(answer);
  if (ctx.isAction && MUTATING.has(r.method.toUpperCase())) {
    signals.push({ name: "mutating_action", points: POINTS.mutating_action, detail: `${r.method} on an action task` });
  }
  const taskValue = taskValueSignal(r, ctx);
  if (taskValue) signals.push(taskValue);
  if (safeUrl(r.url)?.pathname.startsWith("/api/")) {
    signals.push({ name: "api_path", points: POINTS.api_path, detail: "path starts with /api/" });
  }
  if (ctx.lastTypeAt != null && r.t > ctx.lastTypeAt) {
    signals.push({ name: "after_last_type", points: POINTS.after_last_type, detail: "issued after the last type action" });
  }
  return { score: signals.reduce((s, x) => s + x.points, 0), signals };
}

/** Places in the key request where a value can be injected, with their current values. */
function injectionSites(key: CapturedRequest): { to: InjectionPoint; value: string; exact: boolean }[] {
  const sites: { to: InjectionPoint; value: string; exact: boolean }[] = [];
  for (const [name, value] of Object.entries(key.headers)) {
    if (!BROWSER_HEADERS.test(name)) sites.push({ to: { in: "header", name }, value, exact: false });
  }
  safeUrl(key.url)?.searchParams.forEach((value, name) => sites.push({ to: { in: "query", name }, value, exact: true }));
  if (typeof key.body === "string") {
    sites.push({ to: { in: "body", path: "$" }, value: key.body, exact: false });
  } else {
    for (const l of leaves(key.body)) if (typeof l.value === "string") sites.push({ to: { in: "body", path: l.path }, value: l.value, exact: true });
  }
  return sites;
}

/**
 * Earlier requests whose response values are reused in the key request.
 * Only server-generated values (tokens, nonces) count; user inputs like an event
 * slug or email stay parameters even if an earlier response also contains them.
 */
function findPrereqs(key: CapturedRequest, all: CapturedRequest[], ctx: Context): PrereqLink[] {
  const sites = injectionSites(key);
  if (sites.length === 0) return [];
  const earlier = all
    .filter((r) => r.kind !== "dropped" && r.seq < key.seq && succeeded(r) && r.response != null && typeof r.response === "object")
    .sort((a, b) => b.seq - a.seq); // closest to the key request first

  const claimed = new Set<string>(); // injection sites already explained by a later prereq
  const links: PrereqLink[] = [];
  for (const r of earlier) {
    const extract: PrereqLink["extract"] = [];
    for (const l of leaves(r.response)) {
      if (typeof l.value !== "string" || !isOpaqueToken(l.value) || isUserValue(l.value, ctx)) continue;
      for (const site of sites) {
        const siteId = JSON.stringify(site.to);
        if (claimed.has(siteId)) continue;
        const match = site.exact ? site.value === l.value : site.value.includes(l.value);
        if (match) {
          extract.push({ from: l.path, to: site.to });
          claimed.add(siteId);
        }
      }
    }
    if (extract.length > 0) links.push({ requestId: r.id, method: r.method, url: r.url, extract });
  }
  return links.sort((a, b) => a.requestId.localeCompare(b.requestId, undefined, { numeric: true }));
}

function makeContext(input: FindKeyRequestInput): Context {
  return {
    taskNorm: normalize(input.task),
    answerNorm: normalize(input.answer ?? ""),
    typedNorm: (input.typedValues ?? []).map(normalize).filter(Boolean),
    isAction: input.isAction ?? isActionTask(input.task),
    lastTypeAt: input.lastTypeAt ?? null,
  };
}

function label(requests: CapturedRequest[], key: ScoredRequest | null): CapturedRequest[] {
  const prereqIds = new Set(key?.prereqs.map((p) => p.requestId) ?? []);
  return requests.map((r) => {
    if (r.kind === "dropped") return { ...r };
    if (key && r.id === key.request.id) return { ...r, kind: "key" };
    if (prereqIds.has(r.id)) return { ...r, kind: "prereq" };
    return { ...r, kind: "captured" };
  });
}

/** Rank a run's requests and pick the key request plus its prereqs. */
export function findKeyRequest(input: FindKeyRequestInput): KeyRequestResult {
  const ctx = makeContext(input);
  const scored: ScoredRequest[] = input.requests
    .filter((r) => r.kind !== "dropped" && succeeded(r))
    .map((r) => {
      const { score, signals } = scoreRequest(r, ctx);
      return { request: r, score, signals, prereqs: findPrereqs(r, input.requests, ctx) };
    })
    .sort((a, b) => b.score - a.score || b.request.seq - a.request.seq);

  const candidates = scored.slice(0, MAX_CANDIDATES);
  if (candidates.length === 0) {
    return { status: "none", key: null, candidates, requests: label(input.requests, null) };
  }
  const [top, second] = candidates;
  const clear = top.score >= MIN_CONFIDENT_SCORE && (!second || top.score > second.score);
  const key = clear ? top : null;
  return { status: clear ? "found" : "ambiguous", key, candidates, requests: label(input.requests, key) };
}

/**
 * Apply the compiler LLM's pick when the result was ambiguous.
 * Returns a "found" result, or throws if the id is not one of the candidates.
 */
export function chooseKeyRequest(result: KeyRequestResult, requestId: string): KeyRequestResult {
  const key = result.candidates.find((c) => c.request.id === requestId);
  if (!key) throw new Error(`request ${requestId} is not a key-request candidate`);
  return { ...result, status: "found", key, requests: label(result.requests, key) };
}

/** `request` events to re-emit so the UI highlights the key request and its prereqs. */
export function labelEvents(result: KeyRequestResult, opts: { pass?: 1 | 2; keyReason?: string } = {}): RequestEventData[] {
  const key = result.key;
  return result.requests
    .filter((r) => r.kind === "key" || r.kind === "prereq")
    .map((r) => {
      let reason: string | undefined;
      if (r.kind === "key") reason = opts.keyReason ?? key?.signals.map((s) => s.detail).join("; ");
      else {
        const link = key?.prereqs.find((p) => p.requestId === r.id);
        reason = link ? `provides ${link.extract.map((e) => `${e.to.in} ${"name" in e.to ? e.to.name : e.to.path}`).join(", ")} to ${key?.request.id}` : undefined;
      }
      return toRequestEvent(r, { pass: opts.pass, reason });
    });
}
