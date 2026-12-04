// Fast path from the Worker: route a task to a verified tool, call it, and hand
// failures to self-healing.

import { createLlm, fromWorkersAi, type Llm } from "../ai/llm";
import { executeTool, ExecutionError, parseOrigins } from "../executor";
import { loadTool } from "../tools";
import { route, type RouteDecision, type ToolIndex } from "../router";
import type { Env } from "../types";
import { loadRoutableTools } from "./tools-db";
import type { RunnerJob } from "./slow";

export function workerLlm(env: Env): Llm {
  return createLlm(fromWorkersAi(env.AI));
}

export async function routeTask(env: Env, task: string, llm: Llm): Promise<RouteDecision> {
  const tools = await loadRoutableTools(env);
  let origins: string[] = [];
  try { origins = parseOrigins(env.ALLOWED_ORIGINS ?? ""); } catch { /* no lookups without an allowlist */ }
  return route({ task, tools, llm, index: env.TOOLS_INDEX as unknown as ToolIndex, origins });
}

type Stub = { fetch(input: string, init?: RequestInit): Promise<Response> };

async function post(stub: Stub, path: string, body: unknown): Promise<Response> {
  return stub.fetch(`https://run.internal${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** Record LLM calls made before the run existed (routing, site pick) on the run's counter. */
export async function emitPriorCalls(stub: Stub, calls: number): Promise<void> {
  for (let i = 0; i < calls; i++) await post(stub, "/emit", { type: "llm_call", data: { kind: "chat", stage: "routing" } });
}

/** Start the slow-path runner (browser agent) for a run that has been /start-ed. */
export async function startRunner(stub: Stub, job: RunnerJob): Promise<boolean> {
  const res = await post(stub, "/runner", job);
  return res.ok;
}

/**
 * Call a verified tool for a run. On an upstream failure (the site changed), emit
 * fast_failed and start self-healing in the same run. Returns true if it answered.
 */
export async function runFastTool(
  env: Env,
  stub: Stub,
  opts: { toolId: string; args: Record<string, unknown>; instruction: string; startingUrl?: string; llmCalls: number; requestStart: number },
): Promise<boolean> {
  const allowed = parseOrigins(env.ALLOWED_ORIGINS ?? "");
  let origin: string | undefined;
  try {
    const { row, spec } = await loadTool(env, opts.toolId);
    origin = row.source_origin;
    const result = await executeTool(spec, opts.args, allowed);
    await env.DB.prepare("UPDATE tools SET success_count = success_count + 1 WHERE id = ?").bind(opts.toolId).run();
    await post(stub, "/emit", {
      type: "fast_done",
      data: { toolId: opts.toolId, answer: result.answer, ms: Date.now() - opts.requestStart, toolMs: result.ms, llmCalls: opts.llmCalls, args: opts.args },
    });
    return true;
  } catch (error) {
    const status = error instanceof ExecutionError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Tool execution failed";
    // 5xx from the executor = the site answered badly, timed out, or the output moved: heal.
    // 4xx = bad arguments or an unusable tool: just fail the run.
    const heal = status >= 500 && origin !== undefined;
    if (heal) {
      await env.DB.prepare("UPDATE tools SET failure_count = failure_count + 1 WHERE id = ?").bind(opts.toolId).run();
      await post(stub, "/emit", { type: "fast_failed", data: { toolId: opts.toolId, status, body: message } });
      const ok = await startRunner(stub, { kind: "heal", toolId: opts.toolId, instruction: opts.instruction, startingUrl: opts.startingUrl ?? `${origin}/` });
      if (ok) return false;
    }
    await post(stub, "/fail", { path: "fast", reason: message });
    return false;
  }
}
