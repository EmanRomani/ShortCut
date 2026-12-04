import { RunDurableObject } from "./run-do";
import type { Env } from "./types";

export { RunDurableObject };

const json = (value: unknown, init: ResponseInit = {}) =>
  Response.json(value, { ...init, headers: { "Access-Control-Allow-Origin": "*", ...init.headers } });

function allowedOrigins(raw: string): { origins: string[]; error?: string } {
  const entries = raw.split(",").map((entry) => entry.trim()).filter(Boolean);
  if (!entries.length) return { origins: [], error: "Allowed_Origin_List is misconfigured: no origins are configured." };
  const origins: string[] = [];
  for (const entry of entries) {
    try {
      const parsed = new URL(entry);
      if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error();
      origins.push(parsed.origin);
    } catch {
      return { origins: [], error: `Allowed_Origin_List is misconfigured: invalid origin '${entry}'.` };
    }
  }
  return { origins: [...new Set(origins)] };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
    }
    if (url.pathname === "/health") return json({ ok: true, service: "shortcut-app" });

    if (url.pathname === "/api/task" && request.method === "POST") {
      const body = await request.json().catch(() => null) as { task?: string; instruction?: string; startingUrl?: string; forcedMode?: string } | null;
      const rawInstruction = body?.instruction ?? body?.task;
      const instruction = typeof rawInstruction === "string" ? rawInstruction : "";
      const errors: string[] = [];
      if (typeof rawInstruction !== "string" || !instruction.trim()) errors.push("instruction must not be empty and must be text");
      if (instruction.length > 2000) errors.push("instruction must be 2000 characters or fewer");
      if (body?.forcedMode !== undefined && !["slow", "fast"].includes(body.forcedMode)) errors.push("forcedMode must be 'slow' or 'fast'");
      const allowlist = allowedOrigins(env.ALLOWED_ORIGINS ?? "");
      if (allowlist.error) errors.push(allowlist.error);
      let startOrigin: string | undefined;
      if (body?.startingUrl !== undefined && typeof body.startingUrl !== "string") {
        errors.push("startingUrl must be text");
      } else if (body?.startingUrl !== undefined && body.startingUrl !== "") {
        try {
          const start = new URL(body.startingUrl);
          if (!/^https?:$/.test(start.protocol) || start.username || start.password) throw new Error();
          startOrigin = start.origin;
          if (!allowlist.origins.includes(startOrigin)) errors.push(`startingUrl origin '${startOrigin}' is not in Allowed_Origin_List`);
        } catch {
          errors.push(`startingUrl '${body.startingUrl}' must be a well-formed http or https URL`);
        }
      }
      if (errors.length) return json({ error: "Task validation failed", invalidFields: errors }, { status: 400 });
      const runId = `r_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const now = Date.now();
      const forcedMode = body?.forcedMode as "slow" | "fast" | undefined;
      // Tool matching is a follow-on component; until it is connected, auto mode queues slow runs.
      const path = forcedMode ?? "slow";
      await env.DB.prepare("INSERT INTO runs (id, instruction, starting_url, forced_mode, path, status, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)")
        .bind(runId, instruction.trim(), body?.startingUrl ?? null, forcedMode ?? null, path, now).run();
      const stub = env.RUN.get(env.RUN.idFromName(runId));
      const started = await stub.fetch("https://run.internal/start?runId=" + encodeURIComponent(runId), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instruction: instruction.trim(), startingUrl: body?.startingUrl, forcedMode, path }),
      });
      if (!started.ok) return json({ error: "could not start run" }, { status: 500 });
      if (forcedMode === "fast") {
        await stub.fetch("https://run.internal/fail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, reason: "no verified Compiled_Tool exists for the Task" }) });
      } else if (path === "slow" && !body?.startingUrl) {
        await stub.fetch("https://run.internal/fail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, reason: "missing starting URL" }) });
      }
      const state = await stub.fetch("https://run.internal/trace").then((response) => response.json()) as { status: string };
      return json({ runId, status: state.status }, { status: 202 });
    }

    if (url.pathname === "/api/race" && request.method === "POST") {
      const body = await request.json().catch(() => null) as { task?: unknown; startingUrl?: unknown } | null;
      const errors: string[] = [];
      if (typeof body?.task !== "string" || !body.task.trim()) errors.push("instruction must not be empty and must be text");
      else if (body.task.length > 2000) errors.push("instruction must be 2000 characters or fewer");
      const allowlist = allowedOrigins(env.ALLOWED_ORIGINS ?? "");
      if (allowlist.error) errors.push(allowlist.error);
      if (body?.startingUrl !== undefined && typeof body.startingUrl !== "string") errors.push("startingUrl must be text");
      else if (typeof body?.startingUrl === "string" && body.startingUrl) {
        try {
          const start = new URL(body.startingUrl);
          if (!/^https?:$/.test(start.protocol) || start.username || start.password) throw new Error();
          if (!allowlist.origins.includes(start.origin)) errors.push(`startingUrl origin '${start.origin}' is not in Allowed_Origin_List`);
        } catch {
          errors.push(`startingUrl '${body.startingUrl}' must be a well-formed http or https URL`);
        }
      }
      if (errors.length) return json({ error: "Race task validation failed", invalidFields: errors }, { status: 400 });
      return json({ error: "No matching verified Compiled_Tool is available yet. Start a slow run to create one." }, { status: 409 });
    }

    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)(\/ws|\/trace|\/screenshots\/(\d+))?$/);
    if (runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const exists = await env.DB.prepare("SELECT id FROM runs WHERE id = ?").bind(runId).first();
      if (!exists) return json({ error: `Run '${runId}' was not found` }, { status: 404 });
      const stub = env.RUN.get(env.RUN.idFromName(runId));
      if (runMatch[2] === "/ws") {
        const wsUrl = new URL("https://run.internal/ws");
        return stub.fetch(new Request(wsUrl, request));
      }
      if (runMatch[2] === "/trace") return stub.fetch("https://run.internal/stored-trace");
      if (runMatch[2]?.startsWith("/screenshots/")) return stub.fetch(`https://run.internal/screenshot/${runMatch[3]}`);
      return stub.fetch("https://run.internal/trace");
    }

    if (url.pathname === "/api/tools" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM tools ORDER BY created_at DESC LIMIT 100").all();
      return json(rows.results.map((row) => ({ ...row, input_schema: JSON.parse(String(row.input_schema)), output_schema: JSON.parse(String(row.output_schema)), request_template: String(row.request_template), required_secrets: JSON.parse(String(row.required_secrets)) })));
    }
    const toolMatch = url.pathname.match(/^\/api\/tools\/([^/]+)(?:\/(call))?$/);
    if (toolMatch && request.method === "POST" && toolMatch[2] === "call") {
      return json({ error: "Fast-path executor is the next integration point." }, { status: 501 });
    }
    if (toolMatch && request.method === "GET" && !toolMatch[2]) {
      const rows = await env.DB.prepare("SELECT * FROM tools WHERE id = ? ORDER BY version DESC").bind(decodeURIComponent(toolMatch[1])).all();
      if (!rows.results.length) return json({ error: `Compiled_Tool '${decodeURIComponent(toolMatch[1])}' was not found` }, { status: 404 });
      return json(rows.results.map((row) => ({ ...row, input_schema: JSON.parse(String(row.input_schema)), output_schema: JSON.parse(String(row.output_schema)), request_template: String(row.request_template), required_secrets: JSON.parse(String(row.required_secrets)) })));
    }

    return env.ASSETS.fetch(request);
  },
};
