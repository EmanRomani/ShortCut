// Slow path, run inside the Run Durable Object's alarm:
// browser agent -> done -> second pass with different inputs -> compile -> verify -> save.
// Self-healing uses the same path with kind "heal": one pass, recompiled from the broken tool.

import puppeteer, { type Browser } from "@cloudflare/puppeteer";
import { createLlm, fromWorkersAi, MODELS, type Llm } from "../ai/llm";
import { runAgent, type AgentResult } from "../agent/loop";
import {
  attachCapture,
  findKeyRequest,
  isMeaningful,
  labelEvents,
  leaves,
  type CapturedRequest,
  type KeyRequestResult,
} from "../capture";
import { baseToolId, baseToolIdFor, compileTool, pickKeyRequest, type CompileRun, type ToolSpec } from "../compiler";
import { indexTool, unindexTool, vectorIdFor, type ToolIndex } from "../router";
import { freshArgs, verifyTool } from "../verifier";
import { parseOrigins } from "../executor";
import { saveVerifiedTool } from "../tools";
import type { Env } from "../types";
import { activeVersion, loadToolSpec, nextVersion, setToolStatus } from "./tools-db";

export type Emit = (type: string, data: unknown) => Promise<void>;

export interface RunnerJob {
  kind: "slow" | "heal";
  instruction: string;
  startingUrl: string;
  /** heal: the tool whose fast-path call failed. */
  toolId?: string;
  /** LLM calls already made for this run in the Worker (routing, site pick); added to done.llmCalls. */
  priorLlmCalls?: number;
}

interface PassResult {
  agent: AgentResult;
  requests: CapturedRequest[];
}

async function runPass(
  browser: Browser,
  opts: { task: string; startUrl: string; pass: 1 | 2; stepOffset: number; llm: Llm; allowed: string[]; emit: Emit; runStart: number },
): Promise<PassResult> {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1280, height: 800 });
    const capture = attachCapture(page, {
      siteUrl: opts.startUrl,
      idPrefix: opts.pass === 1 ? "q" : "l",
      pass: opts.pass,
      onRequest: (data) => opts.emit("request", data),
    });
    const agent = await runAgent({
      page,
      task: opts.task,
      startUrl: opts.startUrl,
      llm: opts.llm,
      allowedOrigins: opts.allowed,
      emitStep: (step) => opts.emit("step", step),
      runStart: opts.runStart,
      stepOffset: opts.stepOffset,
      pass: opts.pass,
    });
    await capture.settle();
    capture.detach();
    return { agent, requests: capture.requests() };
  } finally {
    await page.close().catch(() => {});
  }
}

/** Find the key request; let the model break ties; re-emit request events with key/prereq labels. */
async function resolveKey(llm: Llm, task: string, pass: PassResult, passNo: 1 | 2, emit: Emit): Promise<KeyRequestResult | null> {
  let result = findKeyRequest({
    task,
    answer: pass.agent.answer,
    requests: pass.requests,
    typedValues: pass.agent.typedValues,
    lastTypeAt: pass.agent.lastTypeAt,
  });
  if (result.status === "none") return null;
  let keyReason: string | undefined;
  if (result.status === "ambiguous") {
    const picked = await pickKeyRequest(llm, task, pass.agent.answer, result);
    result = picked.result;
    keyReason = picked.reason;
  }
  for (const data of labelEvents(result, { pass: passNo, keyReason })) await emit("request", data);
  return result;
}

/** Readable values the site returned (event ids, titles, sample ids), for picking other inputs. */
function siteValues(requests: CapturedRequest[]): string[] {
  const out = new Set<string>();
  for (const r of requests) {
    if (r.kind === "dropped" || r.response == null || typeof r.response !== "object") continue;
    for (const l of leaves(r.response)) {
      const lastKey = String(l.keys[l.keys.length - 1] ?? "");
      if (/token|csrf|secret|session|password/i.test(lastKey)) continue;
      if (typeof l.value === "string" && isMeaningful(l.value) && l.value.length <= 60) out.add(l.value);
      if (out.size >= 60) return [...out];
    }
  }
  return [...out];
}

/** Same task with every user-supplied value changed ("learning the shape"). */
async function variantTask(llm: Llm, task: string, answer: string | null, values: string[]): Promise<string | null> {
  try {
    const reply = await llm.json<{ task?: string }>({
      model: MODELS.compile,
      maxTokens: 200,
      schema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
      messages: [
        {
          role: "system",
          content: [
            "Rewrite a browser task so it does the same kind of thing with different inputs.",
            "Change every value the user supplied: names, emails, ids, search terms, and which item it is about.",
            "Pick the new item from siteValues when possible so the task can succeed. Use example.com for emails.",
            'Reply with JSON {"task": "<new task>"}.',
          ].join("\n"),
        },
        { role: "user", content: JSON.stringify({ task, result: answer, siteValues: values.slice(0, 40) }) },
      ],
    });
    const t = reply.task?.trim();
    return t && t.toLowerCase() !== task.trim().toLowerCase() ? t.slice(0, 500) : null;
  } catch {
    return null;
  }
}

const asText = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** runStart: when the run was created (trace.createdAt), so latency counts from the request. */
export async function runJob(env: Env, runId: string, job: RunnerJob, emit: Emit, runStart = Date.now()): Promise<void> {
  const allowed = parseOrigins(env.ALLOWED_ORIGINS ?? "");
  const llm = createLlm(fromWorkersAi(env.AI), { onCall: (info) => emit("llm_call", info) });
  const index = env.TOOLS_INDEX as unknown as ToolIndex | undefined;
  let browser: Browser | undefined;
  let stage = "browser";
  try {
    await emit("status", { status: "running" });
    browser = await puppeteer.launch(env.BROWSER as Parameters<typeof puppeteer.launch>[0], { keep_alive: 120_000 });

    stage = "agent";
    const common = { startUrl: job.startingUrl, llm, allowed, emit, runStart };
    const pass1 = await runPass(browser, { ...common, task: job.instruction, pass: 1, stepOffset: 0 });
    if (pass1.agent.status !== "done" || !pass1.agent.answer) {
      await emit("error", { stage: "agent", message: pass1.agent.message ?? "the agent did not finish", steps: pass1.agent.steps });
      return;
    }
    const answer = pass1.agent.answer;
    await emit("done", { answer, ms: Date.now() - runStart, llmCalls: llm.calls() + (job.priorLlmCalls ?? 0), steps: pass1.agent.steps, path: "slow" });

    // ---- compile ----
    stage = "compile";
    const key1 = await resolveKey(llm, job.instruction, pass1, 1, emit);
    if (!key1) {
      await emit("error", { stage, message: "no API request in this run did the work, so there is nothing to compile" });
      return;
    }
    const previous = job.kind === "heal" && job.toolId ? await loadToolSpec(env, job.toolId) : null;
    const baseId = previous ? baseToolId(previous.spec.id) : baseToolIdFor(key1.key!.request.url);
    if (!previous) {
      const active = await activeVersion(env, baseId);
      if (active) {
        await emit("status", { status: "tool_exists", toolId: active.id });
        return;
      }
    }

    const run1: CompileRun = { task: job.instruction, answer, typedValues: pass1.agent.typedValues, keyResult: key1 };
    let run2: CompileRun | undefined;
    let allRequests = pass1.requests;
    if (!previous) {
      await emit("status", { status: "learning" });
      const variant = await variantTask(llm, job.instruction, answer, siteValues(pass1.requests));
      if (variant) {
        stage = "agent";
        const pass2 = await runPass(browser, { ...common, task: variant, pass: 2, stepOffset: pass1.agent.lastStep });
        allRequests = [...pass1.requests, ...pass2.requests];
        stage = "compile";
        if (pass2.agent.status === "done") {
          const key2 = await resolveKey(llm, variant, pass2, 2, emit);
          if (key2) run2 = { task: variant, answer: pass2.agent.answer, typedValues: pass2.agent.typedValues, keyResult: key2 };
        }
      }
    }
    await browser.close().catch(() => {});
    browser = undefined;

    const compiled = await compileTool({ run1, run2, llm, previous: previous?.spec });
    await emit("compiling", {
      diff: compiled.diff.map((r) => ({ field: r.field, run1: asText(r.run1), run2: asText(r.run2), role: r.role })),
      warnings: compiled.warnings,
    });
    const { id, version } = await nextVersion(env, compiled.tool.id);
    const tool: ToolSpec = { ...compiled.tool, id };
    await emit("compiled", { tool: { ...tool, version }, previous: previous ? { ...previous.spec, version: previous.version } : undefined });

    // ---- verify ----
    stage = "verify";
    const fresh = await freshArgs(llm, tool, compiled.runArgs, siteValues(allRequests));
    const result = await verifyTool({ tool, replayArgs: compiled.runArgs[0], slowAnswer: answer, freshArgs: fresh, allowed });
    await emit("verified", {
      toolId: id,
      verified: result.verified,
      checks: result.checks.map((c) => ({ name: c.name, pass: c.pass, ms: c.ms, message: c.message })),
    });
    if (!result.verified) {
      const failed = result.checks.find((c) => !c.pass)!;
      await emit("error", { stage, message: `${failed.name} check failed: ${failed.message}`, status: failed.status, args: failed.args });
      if (previous) await setToolStatus(env, previous.spec.id, "broken");
      return;
    }
    await saveVerifiedTool(env, tool, { runId, task: job.instruction, version });
    if (previous) {
      await setToolStatus(env, previous.spec.id, "superseded");
      if (index) await unindexTool(index, previous.spec.id, previous.version).catch(() => {});
    }
    if (index) {
      await indexTool(llm, index, tool, version).catch(async (err) => {
        await emit("status", { status: "index_failed", toolId: id, vectorId: vectorIdFor(id, version), message: String(err) });
      });
    }
    await emit("status", { status: "tool_saved", toolId: id, version, supersedes: previous?.spec.id });
  } catch (err) {
    await emit("error", { stage, message: err instanceof Error ? err.message : String(err) }).catch(() => {});
  } finally {
    await browser?.close().catch(() => {});
  }
}
