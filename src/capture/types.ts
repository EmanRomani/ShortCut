// Shared shapes for request capture and key-request finding.
// CapturedRequest is a superset of the request entry in the run trace contract
// (runs/{runId}/trace.json): {id, method, url, headers, body, status, response, kind}.

export type RequestKind = "captured" | "key" | "prereq" | "dropped";

export type DropReason = "resource_type" | "other_domain" | "analytics" | "preflight" | "bad_url";

export interface CapturedRequest {
  /** Stable id within a run: q1, q2, ... */
  id: string;
  /** Order in which the browser issued the request. */
  seq: number;
  /** Epoch ms when the request was issued. */
  t: number;
  method: string;
  url: string;
  /** Puppeteer resource type: xhr, fetch, image, script, ... */
  resourceType: string;
  /** Request headers, lowercase keys. Empty for dropped requests. */
  headers: Record<string, string>;
  /** Parsed JSON or form body if possible, otherwise the raw string. null if none. */
  body: unknown;
  /** HTTP status, or null if the request failed or has no response yet. */
  status: number | null;
  /** Parsed JSON response if possible, otherwise text (truncated). null for dropped requests. */
  response: unknown;
  responseTruncated: boolean;
  kind: RequestKind;
  dropReason?: DropReason;
  /** Browser error text when the request failed (requestfailed). */
  error?: string;
}

/** `data` payload of the `request` WebSocket event. */
export interface RequestEventData {
  id: string;
  method: string;
  url: string;
  status: number | null;
  kind: RequestKind;
  /** 2 for the "learning the shape" rerun. */
  pass?: 1 | 2;
  /** Why it was ranked key / prereq, or why it was dropped. */
  reason?: string;
  /** Full capture for the trace (kept requests only). The Run DO redacts token/cookie keys. */
  headers?: Record<string, string>;
  body?: unknown;
  response?: unknown;
}

export type SignalName =
  | "answer_in_response"
  | "mutating_action"
  | "task_value_in_request"
  | "api_path"
  | "after_last_type";

export interface Signal {
  name: SignalName;
  points: number;
  /** Human-readable reason, shown in the UI. */
  detail: string;
  /** For answer_in_response on JSON responses: JSONPath of the matching value. */
  path?: string;
}

/** Where a prereq value lands in the key request. */
export type InjectionPoint =
  | { in: "header"; name: string }
  | { in: "query"; name: string }
  | { in: "body"; path: string };

export interface PrereqLink {
  requestId: string;
  method: string;
  url: string;
  /** Each entry: JSONPath in the prereq response -> place it is reused in the key request. */
  extract: { from: string; to: InjectionPoint }[];
}

export interface ScoredRequest {
  request: CapturedRequest;
  score: number;
  signals: Signal[];
  prereqs: PrereqLink[];
}

export interface FindKeyRequestInput {
  /** Task in plain language, e.g. "RSVP Amani to the ColorStack Social". */
  task: string;
  /** The agent's final answer from the `done` action. null if the run timed out. */
  answer: string | null;
  /** All requests from the run, including dropped ones. */
  requests: CapturedRequest[];
  /** Texts the agent typed into fields (from `type` actions). Treated like task values. */
  typedValues?: string[];
  /** Epoch ms of the last `type` action. */
  lastTypeAt?: number | null;
  /** Override action detection (RSVP, submit, ...). Defaults to a keyword check on the task. */
  isAction?: boolean;
}

export interface KeyRequestResult {
  /**
   * found: one clear winner scoring 3+.
   * ambiguous: tie at the top or nothing scored 3+; send `candidates` to the compiler LLM.
   * none: no candidate requests at all.
   */
  status: "found" | "ambiguous" | "none";
  key: ScoredRequest | null;
  /** Top 3 candidates, highest score first. */
  candidates: ScoredRequest[];
  /** Copy of the input requests with kinds set to key / prereq when status is found. */
  requests: CapturedRequest[];
}
