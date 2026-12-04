// Records every request a Browser Rendering page makes during a slow run.

import type { HTTPRequest, HTTPResponse, Page } from "@cloudflare/puppeteer";
import { DEFAULT_ANALYTICS_PATTERNS, dropReasonFor } from "./filter";
import { parseBody, parseResponse } from "./json";
import type { CapturedRequest, RequestEventData } from "./types";

export const MAX_RESPONSE_CHARS = 8 * 1024;

export interface CaptureOptions {
  /** Any URL on the site under test; only requests to this hostname are kept. */
  siteUrl: string;
  /**
   * Called once per request: immediately for dropped ones, otherwise when it
   * finishes (response body read, or failed).
   * Wire this to the Run DO: (data) => emit("request", data). settle() waits for it.
   */
  onRequest?: (data: RequestEventData) => void | Promise<void>;
  maxResponseChars?: number;
  analyticsPatterns?: RegExp[];
  /** Request id prefix: q1, q2, ... by default. Use another prefix for a second pass. */
  idPrefix?: string;
  /** Tagged on every event. */
  pass?: 1 | 2;
}

export interface RequestCapture {
  /** Snapshot of every request so far, in issue order. */
  requests(): CapturedRequest[];
  /** Wait until all pending response bodies have been read. Call before ranking. */
  settle(): Promise<void>;
  /** Stop listening to the page. */
  detach(): void;
}

export function toRequestEvent(r: CapturedRequest, extra: { pass?: 1 | 2; reason?: string } = {}): RequestEventData {
  const data: RequestEventData = { id: r.id, method: r.method, url: r.url, status: r.status, kind: r.kind };
  if (extra.pass) data.pass = extra.pass;
  const reason = extra.reason ?? (r.dropReason ? `dropped: ${r.dropReason.replace("_", " ")}` : r.error);
  if (reason) data.reason = reason;
  if (r.kind !== "dropped") {
    data.headers = r.headers;
    data.body = r.body;
    data.response = r.response;
  }
  return data;
}

/** Attach to a page before the first goto. */
export function attachCapture(page: Page, opts: CaptureOptions): RequestCapture {
  const siteHostname = new URL(opts.siteUrl).hostname;
  const maxChars = opts.maxResponseChars ?? MAX_RESPONSE_CHARS;
  const patterns = opts.analyticsPatterns ?? DEFAULT_ANALYTICS_PATTERNS;

  const byRequest = new Map<HTTPRequest, CapturedRequest>();
  const list: CapturedRequest[] = [];
  const pending = new Set<Promise<void>>();
  let seq = 0;

  const track = (p: Promise<void>) => {
    pending.add(p);
    p.finally(() => pending.delete(p));
  };

  const emit = (r: CapturedRequest) => {
    try {
      const out = opts.onRequest?.(toRequestEvent(r, { pass: opts.pass }));
      // A broken listener must not break capture.
      if (out) track(Promise.resolve(out).catch(() => {}));
    } catch {
      // ignore
    }
  };

  const onRequest = (req: HTTPRequest) => {
    const method = req.method();
    const url = req.url();
    const resourceType = req.resourceType();
    const dropReason = dropReasonFor({ resourceType, url, method }, siteHostname, patterns);
    seq += 1;
    const rec: CapturedRequest = {
      id: `${opts.idPrefix ?? "q"}${seq}`,
      seq,
      t: Date.now(),
      method,
      url,
      resourceType,
      headers: {},
      body: null,
      status: null,
      response: null,
      responseTruncated: false,
      kind: dropReason ? "dropped" : "captured",
    };
    if (dropReason) {
      rec.dropReason = dropReason;
      // Emit right away: dropped requests are only shown faded, and some never get a response.
      emit(rec);
    } else {
      rec.headers = { ...req.headers() };
      rec.body = parseBody(req.postData(), rec.headers["content-type"]);
    }
    byRequest.set(req, rec);
    list.push(rec);
  };

  const onResponse = (res: HTTPResponse) => {
    const rec = byRequest.get(res.request());
    if (!rec) return;
    rec.status = res.status();
    if (rec.kind === "dropped") return;
    track(
      (async () => {
        try {
          const text = await res.text();
          const truncated = text.length > maxChars;
          rec.responseTruncated = truncated;
          rec.response = parseResponse(truncated ? text.slice(0, maxChars) : text, truncated);
        } catch {
          // Redirects and some aborted responses have no readable body.
        }
        emit(rec);
      })(),
    );
  };

  const onFailed = (req: HTTPRequest) => {
    const rec = byRequest.get(req);
    if (!rec || rec.kind === "dropped") return;
    rec.status = null;
    rec.error = req.failure()?.errorText ?? "request failed";
    emit(rec);
  };

  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);

  return {
    requests: () => list.map((r) => ({ ...r })),
    async settle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    detach() {
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("requestfailed", onFailed);
    },
  };
}
