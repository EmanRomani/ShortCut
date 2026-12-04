import type { Env, RunEvent, RunTrace } from "./types";
import { parseOrigins } from "./executor";
import { runJob, type RunnerJob } from "./runner/slow";

/** One instance owns the persisted trace and live event stream for one run. */
export class RunDurableObject {
  private readonly sockets = new Set<WebSocket>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly _env: Env,
  ) {
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          payload TEXT NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS trace (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          payload TEXT NOT NULL
        )
      `);
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS steps (seq INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL)");
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS requests (seq INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL)");
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/start" && request.method === "POST") return this.start(request);
    if (url.pathname === "/trace" && request.method === "GET") return this.getTrace();
    if (url.pathname === "/stored-trace" && request.method === "GET") return this.getStoredTrace();
    const screenshotMatch = url.pathname.match(/^\/screenshot\/(\d+)$/);
    if (screenshotMatch && request.method === "GET") return this.getScreenshot(Number(screenshotMatch[1]));
    if (url.pathname === "/ws") return request.headers.get("upgrade")?.toLowerCase() === "websocket" ? this.openSocket() : new Response("WebSocket upgrade required", {status:426});
    if (url.pathname === "/emit" && request.method === "POST") return this.emitFromWorker(request);
    if (url.pathname === "/fail" && request.method === "POST") return this.fail(request);
    if (url.pathname === "/runner" && request.method === "POST") return this.queueRunner(request);
    return new Response("Not found", { status: 404 });
  }

  /** Austin's runner: store the job and run it from an alarm (alarms may run for up to 15 minutes). */
  private async queueRunner(request: Request): Promise<Response> {
    const job = (await request.json().catch(() => null)) as RunnerJob | null;
    if (!job || (job.kind !== "slow" && job.kind !== "heal") || !job.instruction || !job.startingUrl) {
      return Response.json({ error: "runner job needs kind, instruction and startingUrl" }, { status: 400 });
    }
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return Response.json({ error: "run not found" }, { status: 404 });
    try {
      if (!parseOrigins(this._env.ALLOWED_ORIGINS ?? "").includes(new URL(job.startingUrl).origin)) throw new Error();
    } catch {
      return Response.json({ error: "startingUrl is not an allowed origin" }, { status: 400 });
    }
    if (await this.ctx.storage.get("job")) return Response.json({ error: "runner already queued" }, { status: 409 });
    await this.ctx.storage.put("job", job);
    await this.ctx.storage.setAlarm(Date.now());
    return Response.json({ ok: true });
  }

  async alarm(): Promise<void> {
    const job = await this.ctx.storage.get<RunnerJob>("job");
    if (!job) return;
    // At most once: a retried alarm must not start a second browser run.
    await this.ctx.storage.delete("job");
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return;
    const trace = JSON.parse(row.payload) as RunTrace;
    await runJob(this._env, trace.runId, job, async (type, data) => {
      const response = await this.emitFromWorker(
        new Request("https://run.internal/emit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type, data }) }),
      );
      if (!response.ok) throw new Error(`Could not emit '${type}': HTTP ${response.status}`);
    }, trace.createdAt).catch(() => {});
  }

  private async start(request: Request): Promise<Response> {
    const body = (await request.json()) as { instruction?: string; startingUrl?: string; forcedMode?: "slow" | "fast"; path?: "slow" | "fast" };
    if (!body.instruction?.trim()) return Response.json({ error: "instruction is required" }, { status: 400 });
    const runId = new URL(request.url).searchParams.get("runId") ?? crypto.randomUUID();
    if(this.ctx.storage.sql.exec("SELECT id FROM trace WHERE id = 1").toArray().length) return Response.json({error:"run already started"},{status:409});
    const trace: RunTrace = {
      runId,
      instruction: body.instruction.trim(),
      startingUrl: body.startingUrl,
      forcedMode: body.forcedMode,
      path: body.path,
      steps: [],
      requests: [],
      events: [],
      llmCalls: 0,
      embeddingCalls: 0,
      createdAt: Date.now(),
      status: "queued",
    };
    this.ctx.storage.sql.exec("DELETE FROM events");
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO trace (id, payload) VALUES (1, ?)", JSON.stringify(trace));
    return Response.json({ runId, status: "queued" });
  }

  private getTrace(): Response {
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    return row ? Response.json(JSON.parse(row.payload)) : Response.json({ error: "run not found" }, { status: 404 });
  }

  private async getStoredTrace(): Promise<Response> {
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return Response.json({ error: "run not found" }, { status: 404 });
    const trace = JSON.parse(row.payload) as RunTrace;
    const stored = await this._env.SHOTS.get(`runs/${trace.runId}/trace.json`);
    if (!stored) return Response.json({ error: `Stored trace for Run '${trace.runId}' was not found` }, { status: 404 });
    return new Response(stored.body, { headers: { "Content-Type": "application/json" } });
  }

  private async getScreenshot(stepNumber: number): Promise<Response> {
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return Response.json({ error: "run not found" }, { status: 404 });
    const trace = JSON.parse(row.payload) as RunTrace;
    const object = await this._env.SHOTS.get(`runs/${trace.runId}/${stepNumber}.png`);
    if (!object) return Response.json({ error: `Screenshot for Run '${trace.runId}', Step ${stepNumber} was not found` }, { status: 404 });
    return new Response(object.body, { headers: { "Content-Type": "image/png" } });
  }

  private async fail(request: Request): Promise<Response> {
    const body = await request.json().catch(() => ({})) as { reason?: string; path?: "slow" | "fast" };
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return Response.json({ error: "run not found" }, { status: 404 });
    const trace = JSON.parse(row.payload) as RunTrace;
    trace.status = "failed";
    trace.path = body.path ?? trace.path;
    trace.failureReason = body.reason ?? "run failed";
    trace.ms = Math.max(0, Date.now() - trace.createdAt);
    // The dashboard settles failed runs on error events, including replayed failures.
    const event: RunEvent = { type: "error", runId: trace.runId, t: Date.now(), data: { stage: trace.path ?? "run", message: trace.failureReason } };
    trace.events.push(event);
    this.ctx.storage.sql.exec("INSERT INTO events (payload) VALUES (?)", JSON.stringify(event));
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO trace (id, payload) VALUES (1, ?)", JSON.stringify(trace));
    await this._env.DB.prepare("UPDATE runs SET path = ?, status = 'failed', failure_reason = ?, ended_at = ?, elapsed_ms = ? WHERE id = ?")
      .bind(trace.path ?? "slow", trace.failureReason, Date.now(), trace.ms, trace.runId).run();
    await this._env.DB.prepare("INSERT OR REPLACE INTO metrics (run_id, path, elapsed_ms, llm_calls, embedding_calls, steps, outcome, failure_reason) VALUES (?, ?, ?, ?, ?, ?, 'failed', ?)")
      .bind(trace.runId, trace.path ?? "slow", trace.ms, trace.llmCalls, trace.embeddingCalls, trace.steps.length, trace.failureReason).run().catch(error => { trace.metricsError = String(error); });
    await this.persistTrace(trace);
    this.saveTrace(trace);
    this.broadcast(event);
    return Response.json({ ok: true, status: trace.status });
  }

  private async emitFromWorker(request: Request): Promise<Response> {
    const incoming = (await request.json()) as { type?: string; data?: unknown };
    if (!incoming.type) return Response.json({ error: "event type is required" }, { status: 400 });
    const row = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!row) return Response.json({ error: "run not found" }, { status: 404 });
    const trace = JSON.parse(row.payload) as RunTrace;
    const eventData = redactSensitive(incoming.data ?? {});
    if (incoming.type === "step" && eventData && typeof eventData === "object") {
      const step = eventData as Record<string, unknown>;
      if (typeof step.screenshotBase64 === "string") {
        const screenshotKey = `runs/${trace.runId}/${Number(step.n)}.png`;
        const screenshot = Uint8Array.from(atob(step.screenshotBase64), (character) => character.charCodeAt(0));
        const storageError = await this.putWithRetries(screenshotKey, screenshot, "image/png");
        delete step.screenshotBase64;
        if (storageError) step.storageError = `Could not store screenshot '${screenshotKey}': ${storageError}`;
        else step.screenshotKey = screenshotKey;
      }
    }
    const event: RunEvent = { type: incoming.type, runId: trace.runId, t: Date.now(), data: eventData };
    trace.events.push(event);
    if (event.type === "step") { trace.steps.push(event.data); this.ctx.storage.sql.exec("INSERT INTO steps (payload) VALUES (?)",JSON.stringify(event.data)); }
    if (event.type === "request") { trace.requests.push(event.data); this.ctx.storage.sql.exec("INSERT INTO requests (payload) VALUES (?)",JSON.stringify(event.data)); }
    if(event.type === "llm_call") trace.llmCalls += 1;
    if (event.type === "step" || (event.type === "status" && (event.data as {status?:string}).status === "running")) {
      await this._env.DB.prepare("UPDATE runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ? AND status = 'queued'").bind(Date.now(),trace.runId).run();
    }
    if (event.type === "status" && (event.data as {status?:string}).status === "running") trace.status = "running";
    if (event.type === "step" && trace.status === "queued") trace.status = "running";
    if (event.type === "done" || event.type === "fast_done") {
      const data = event.data as { answer?: string; ms?: number; llmCalls?: number };
      trace.status = "completed";
      trace.answer = typeof data.answer === "string" ? data.answer : JSON.stringify(data.answer);
      trace.ms = Math.max(0, Date.now() - trace.createdAt);
      if(event.type === "fast_done") trace.path = "fast";
      // A failed fast run that healed through the browser finishes on the slow path.
      if(event.type === "done" && (event.data as {path?:string}).path === "slow") trace.path = "slow";
      trace.toolId = (event.data as {toolId?:string}).toolId;
      trace.llmCalls = data.llmCalls ?? trace.llmCalls;
      const endedAt = Date.now();
      await this._env.DB.prepare("UPDATE runs SET path = ?, status = 'completed', answer = ?, ended_at = ?, elapsed_ms = ?, llm_calls = ?, embedding_calls = ?, steps = ? WHERE id = ?")
        .bind(trace.path ?? "slow", trace.answer ?? "", endedAt, trace.ms ?? Math.max(0, endedAt - trace.createdAt), trace.llmCalls, trace.embeddingCalls, trace.steps.length, trace.runId).run();
      await this._env.DB.prepare("UPDATE runs SET tool_id = ? WHERE id = ?").bind(trace.toolId??null,trace.runId).run();
      await this._env.DB.prepare("INSERT OR REPLACE INTO metrics (run_id, path, tool_id, elapsed_ms, llm_calls, embedding_calls, steps, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed')")
        .bind(trace.runId, trace.path ?? "slow", trace.toolId??null, trace.ms ?? Math.max(0, endedAt - trace.createdAt), trace.llmCalls, trace.embeddingCalls, trace.steps.length).run().catch(error => { trace.metricsError = String(error); });
    }
    if (event.type === "error" && trace.status !== "completed") {
      trace.status = "failed";
      const data = event.data as { stage?: string; message?: string };
      trace.failureReason = data.message ?? "run failed";
      trace.ms = Math.max(0, Date.now() - trace.createdAt);
      const endedAt = Date.now();
      await this._env.DB.prepare("UPDATE runs SET path = ?, status = 'failed', failure_reason = ?, ended_at = ?, elapsed_ms = ?, llm_calls = ?, embedding_calls = ?, steps = ? WHERE id = ?")
        .bind(trace.path ?? "slow", trace.failureReason, endedAt, trace.ms, trace.llmCalls, trace.embeddingCalls, trace.steps.length, trace.runId).run();
      await this._env.DB.prepare("INSERT OR REPLACE INTO metrics (run_id, path, elapsed_ms, llm_calls, embedding_calls, steps, outcome, failure_reason) VALUES (?, ?, ?, ?, ?, ?, 'failed', ?)")
        .bind(trace.runId, trace.path ?? "slow", trace.ms, trace.llmCalls, trace.embeddingCalls, trace.steps.length, trace.failureReason).run().catch(error => { trace.metricsError = String(error); });
    }
    this.ctx.storage.sql.exec("INSERT INTO events (payload) VALUES (?)", JSON.stringify(event));
    this.saveTrace(trace);
    if (trace.status === "completed" || trace.status === "failed") {
      await this.persistTrace(trace);
      this.saveTrace(trace);
    }
    this.broadcast(event);
    return Response.json({ ok: true });
  }

  private openSocket(): Response {
    const trace = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM trace WHERE id = 1").toArray()[0];
    if (!trace) return Response.json({ error: "run not found" }, { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    this.sockets.add(server);
    const state = JSON.parse(trace.payload) as RunTrace;
    server.send(JSON.stringify({ type: "run_state", runId: state.runId, t: Date.now(), data: state }));
    const backlog = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM events ORDER BY seq").toArray();
    for (const row of backlog) server.send(row.payload);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketClose(socket: WebSocket): void {
    this.sockets.delete(socket);
  }

  webSocketError(socket: WebSocket): void {
    this.sockets.delete(socket);
  }

  private broadcast(event: RunEvent): void {
    const payload = JSON.stringify(event);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(payload);
      } catch {
        this.sockets.delete(socket);
      }
    }
  }

  private saveTrace(trace: RunTrace): void {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO trace (id, payload) VALUES (1, ?)", JSON.stringify(trace));
  }

  private async persistTrace(trace: RunTrace): Promise<void> {
    const key = `runs/${trace.runId}/trace.json`;
    const storageError = await this.putWithRetries(key, JSON.stringify(redactSensitive(trace)), "application/json");
    if (storageError) (trace as RunTrace & { storageError?: string }).storageError = `Could not store trace '${key}': ${storageError}`;
  }

  private async putWithRetries(key: string, value: string | Uint8Array, contentType: string): Promise<string | undefined> {
    let lastError = "unknown storage error";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this._env.SHOTS.put(key, value, { httpMetadata: { contentType } });
        return undefined;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    return lastError;
  }
}

function redactSensitive(value: unknown, key = ""): unknown {
  if (/(authorization|cookie|token|secret|api[-_]?key|credential|password)/i.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, redactSensitive(childValue, childKey)]));
  }
  return value;
}
