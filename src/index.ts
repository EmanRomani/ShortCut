import { RunDurableObject } from "./run-do";
import type { Env } from "./types";
import { executeTool, ExecutionError, parseOrigins } from "./executor";
import { loadTool, publicTool, type ToolRow } from "./tools";
import { emitPriorCalls, routeTask, runFastTool, startRunner, workerLlm } from "./runner/fast";
import { pickStartingUrl } from "./runner/start-url";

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

const app: {fetch(request: Request, env: Env): Promise<Response>} = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
    }
    if (url.pathname === "/health") return json({ ok: true, service: "shortcut-app" });

    if (url.pathname === "/api/task" && request.method === "POST") {
      const requestStart = Date.now();
      const body = await request.json().catch(() => null) as { task?: string; instruction?: string; startingUrl?: string; forcedMode?: string; mode?: string; toolId?: string; args?: Record<string, unknown>; routingLlmCalls?: number; routingMs?: number } | null;
      if (body?.mode !== undefined) {
        if (!["auto", "slow", "fast"].includes(body.mode)) return json({ error: "mode must be auto, slow, or fast" }, {status:400});
        if (!body.forcedMode && body.mode !== "auto") body.forcedMode = body.mode;
      }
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
      // Router (Austin): auto mode picks fast / confirm / slow; fast mode without a toolId looks one up.
      const llm = workerLlm(env);
      let toolId = body?.toolId;
      let args = body?.args;
      let routeReason: string | undefined;
      let path: "slow" | "fast" = forcedMode ?? (toolId ? "fast" : "slow");
      if (!toolId && forcedMode !== "slow") {
        const decision = await routeTask(env, instruction.trim(), llm);
        routeReason = decision.reason;
        const usable = decision.toolId && decision.missing.length === 0 && decision.invalid.length === 0;
        if (!forcedMode && decision.path === "confirm") {
          return json({ runId: null, path: "confirm", toolId: decision.toolId, args: decision.args, missing: decision.missing, invalid: decision.invalid, reason: decision.reason, llmCalls: decision.llmCalls });
        }
        if (decision.path === "fast" || (forcedMode === "fast" && usable)) {
          path = "fast";
          toolId = decision.toolId;
          args = decision.args;
        }
      }
      let startingUrl = body?.startingUrl || undefined;
      if (path === "slow" && !startingUrl) startingUrl = (await pickStartingUrl(instruction.trim(), allowlist.origins, llm)) ?? undefined;
      await env.DB.prepare("INSERT INTO runs (id, instruction, starting_url, forced_mode, path, status, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)")
        .bind(runId, instruction.trim(), startingUrl ?? null, forcedMode ?? null, path, now).run();
      const stub = env.RUN.get(env.RUN.idFromName(runId));
      const started = await stub.fetch("https://run.internal/start?runId=" + encodeURIComponent(runId), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instruction: instruction.trim(), startingUrl, forcedMode, path }),
      });
      if (!started.ok) return json({ error: "could not start run" }, { status: 500 });
      // Race: the routing that picked this tool happened in /api/race; count it here (metrics only).
      const routingCalls = Math.min(10, Math.max(0, Math.floor(Number(body?.routingLlmCalls) || 0)));
      const routingMs = Math.min(60_000, Math.max(0, Number(body?.routingMs) || 0));
      const llmCalls = llm.calls() + routingCalls;
      if (llmCalls) await emitPriorCalls(stub, llmCalls);
      const fail = (reason: string) => stub.fetch("https://run.internal/fail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, reason }) });
      if (path === "fast" && toolId) {
        await runFastTool(env, stub, { toolId, args: args ?? {}, instruction: instruction.trim(), startingUrl, llmCalls, requestStart: requestStart - routingMs });
      } else if (path === "fast") {
        await fail(routeReason ? `No verified tool can run this task: ${routeReason}` : "No verified tool matches this task");
      } else if (!startingUrl) {
        await fail("missing starting URL");
      } else if (!(await startRunner(stub, { kind: "slow", instruction: instruction.trim(), startingUrl, priorLlmCalls: llmCalls }))) {
        await fail("could not start the browser agent");
      }
      const state = await stub.fetch("https://run.internal/trace").then((response) => response.json()) as { status: string };
      return json({ runId, path, status: state.status, toolId, reason: routeReason }, { status: 202 });
    }

    if (url.pathname === "/api/race" && request.method === "POST") {
      const body = await request.json().catch(() => null) as { task?: unknown; instruction?: unknown; startingUrl?: unknown; toolId?: string; args?: Record<string,unknown> } | null;
      if(body && body.task === undefined) body.task = body.instruction;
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
      // Router (Austin): the dashboard sends only {task}; find the tool and its arguments.
      const routeStart = Date.now();
      let routingLlmCalls = 0;
      if (body && !body.toolId && typeof body.task === "string") {
        const llm = workerLlm(env);
        const decision = await routeTask(env, body.task.trim(), llm);
        routingLlmCalls = llm.calls();
        if (!decision.toolId || decision.path === "slow") return json({ error: `No matching verified Compiled_Tool is available yet. Start a slow run to create one. (${decision.reason})` }, { status: 409 });
        if (decision.missing.length || decision.invalid.length) return json({ error: decision.reason, toolId: decision.toolId, args: decision.args, missing: decision.missing, invalid: decision.invalid }, { status: 409 });
        body.toolId = decision.toolId;
        body.args = decision.args;
      }
      const routingMs = Date.now() - routeStart;
      if(body?.toolId) {
        try {
          const {row,spec}=await loadTool(env,body.toolId);
          const {validate}=await import("./executor");
          const invalid=validate(body.args??{},spec.inputSchema);
          if(invalid.length)return json({error:invalid.join("; ")},{status:400});
          if(!body.startingUrl)body.startingUrl=`${row.source_origin}/`;
          const submissions=await Promise.all(["slow","fast"].map(mode=>app.fetch(new Request(new URL("/api/task",request.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...body,mode,...(mode==="fast"?{routingLlmCalls,routingMs}:{})})}),env)));
          const results=await Promise.all(submissions.map(r=>r.json())) as {runId?:string}[];
          if(submissions.some(r=>!r.ok))return json({error:"Race could not start",results},{status:500});
          return json({slowRunId:results[0].runId,fastRunId:results[1].runId},{status:202});
        } catch(error) { return json({error:error instanceof Error?error.message:"Race could not start"},{status:error instanceof ExecutionError?error.status:500}); }
      }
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
      return json(rows.results.map(row => publicTool(row as unknown as ToolRow)));
    }
    const toolMatch = url.pathname.match(/^\/api\/tools\/([^/]+)(?:\/(call))?$/);
    if (toolMatch && request.method === "POST" && toolMatch[2] === "call") {
      try {
        const body=await request.json().catch(()=>null) as {args?:Record<string,unknown>}|null;
        if(!body?.args || typeof body.args!=="object" || Array.isArray(body.args)) return json({error:"args must be an object"},{status:400});
        const {row,spec}=await loadTool(env,decodeURIComponent(toolMatch[1]));
        const allowed=parseOrigins(env.ALLOWED_ORIGINS??"");
        if(!allowed.includes(row.source_origin))throw new ExecutionError(`origin not allowed: ${row.source_origin}`,403);
        try {
          const result=await executeTool(spec,body.args,allowed);
          await env.DB.prepare("UPDATE tools SET success_count = success_count + 1 WHERE id = ?").bind(row.id).run();
          return json({...result,llmCalls:0});
        } catch(error) {
          if(!(error instanceof ExecutionError) || error.status>=500)await env.DB.prepare("UPDATE tools SET failure_count = failure_count + 1 WHERE id = ?").bind(row.id).run();
          throw error;
        }
      } catch(error) { return json({error:error instanceof Error?error.message:"Tool execution failed"},{status:error instanceof ExecutionError?error.status:500}); }
    }
    if (toolMatch && request.method === "GET" && !toolMatch[2]) {
      const rows = await env.DB.prepare("SELECT * FROM tools WHERE id = ? ORDER BY version DESC").bind(decodeURIComponent(toolMatch[1])).all();
      if (!rows.results.length) return json({ error: `Compiled_Tool '${decodeURIComponent(toolMatch[1])}' was not found` }, { status: 404 });
      return json(rows.results.map(row => publicTool(row as unknown as ToolRow)));
    }

    return env.ASSETS.fetch(request);
  },
};
export default app;
