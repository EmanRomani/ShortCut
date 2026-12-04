// Slow path: an LLM drives a real browser with a small fixed action set.

import type { Page } from "@cloudflare/puppeteer";
import { MODELS, type Llm } from "../ai/llm";
import { SNAPSHOT_SCRIPT, clearFieldScript, elementLabel, formatElement, type Snapshot } from "./snapshot";

export type AgentAction =
  | { action: "goto"; url: string }
  | { action: "click"; ref: number }
  | { action: "type"; ref: number; text: string }
  | { action: "done"; answer: string };

/** `data` of the `step` event (the Run DO swaps screenshotBase64 for screenshotKey). */
export interface StepEventData {
  n: number;
  action: AgentAction;
  url: string;
  title: string;
  /** ms since the run started. */
  ms: number;
  /** Running total of LLM calls for this run. */
  llmCalls: number;
  pass: 1 | 2;
  /** Element acted on, e.g. 'button "RSVP"'. */
  label?: string;
  /** What happened, e.g. "navigated to /event/cs-social". */
  result: string;
  screenshotBase64?: string;
}

export interface AgentOptions {
  page: Page;
  task: string;
  startUrl: string;
  llm: Llm;
  /** Origins the agent may navigate to (the app's ALLOWED_ORIGINS). */
  allowedOrigins: string[];
  emitStep: (step: StepEventData) => Promise<void>;
  /** Epoch ms the run started; step.ms is relative to it. */
  runStart: number;
  /** Step numbers continue from here (pass 2 must not overwrite pass 1 screenshots). */
  stepOffset?: number;
  pass?: 1 | 2;
  maxSteps?: number;
  maxMs?: number;
  screenshots?: boolean;
}

export interface AgentResult {
  status: "done" | "max_steps" | "timeout" | "error";
  answer: string | null;
  message?: string;
  /** Steps taken in this pass (including the initial navigation). */
  steps: number;
  /** Last step number used, for the next pass's stepOffset. */
  lastStep: number;
  /** Texts typed into fields; the key-request finder treats them as user values. */
  typedValues: string[];
  lastTypeAt: number | null;
  ms: number;
}

export const MAX_STEPS = 15;
export const MAX_MS = 90_000;
const NETWORK_IDLE_MS = 3_000;
const HISTORY = 3;

const ACTION_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["goto", "click", "type", "done"] },
    url: { type: "string" },
    ref: { type: "integer" },
    text: { type: "string" },
    answer: { type: "string" },
  },
  required: ["action"],
};

const SYSTEM = [
  "You control a web browser to complete a task on one website. Each turn you see the current page and reply with exactly one JSON action:",
  '{"action":"goto","url":"<absolute URL on this site>"}',
  '{"action":"click","ref":<element number>}',
  '{"action":"type","ref":<element number>,"text":"<text>"}  (clears the field, then types)',
  '{"action":"done","answer":"<result>"}',
  "Rules:",
  "- Use only element numbers from the current list. Numbers change after every action.",
  "- Fill every field the task needs before clicking the button that submits the form.",
  "- When the page shows the result (a confirmation, a status), reply done and copy the result from the page text exactly, including codes and numbers.",
  "- If the task cannot be completed, reply done with a short explanation.",
  "- Do not change site settings or options the task does not mention.",
].join("\n");

class AgentTimeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AgentTimeout("agent time limit reached")), Math.max(0, ms));
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

async function settle(page: Page): Promise<void> {
  await page.waitForNetworkIdle({ idleTime: 300, timeout: NETWORK_IDLE_MS }).catch(() => {});
}

async function snapshot(page: Page): Promise<Snapshot> {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await page.evaluate(SNAPSHOT_SCRIPT)) as Snapshot;
    } catch (err) {
      // "Execution context was destroyed" while a navigation finishes.
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 500));
      await settle(page);
    }
  }
}

function userPrompt(task: string, snap: Snapshot, history: string[], stepNo: number, maxSteps: number): string {
  const elements = snap.elements.length ? snap.elements.map(formatElement).join("\n") : "(no interactive elements)";
  return [
    `Task: ${task}`,
    `Step ${stepNo} of ${maxSteps}`,
    `URL: ${snap.url}`,
    `Title: ${snap.title}`,
    "",
    "Interactive elements:",
    elements,
    "",
    "Page text:",
    snap.text || "(empty)",
    "",
    "Your last actions:",
    history.length ? history.join("\n") : "(none yet)",
  ].join("\n");
}

/** Check a model reply against the action set and the current snapshot. */
export function parseAction(raw: unknown, snap: Snapshot, allowedOrigins: string[]): { action: AgentAction } | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "reply is not a JSON object" };
  const r = raw as Record<string, unknown>;
  const refOk = (ref: unknown): ref is number => typeof ref === "number" && snap.elements.some((e) => e.ref === ref);
  switch (r.action) {
    case "goto": {
      if (typeof r.url !== "string" || !r.url) return { error: "goto needs a url" };
      let u: URL;
      try {
        u = new URL(r.url, snap.url);
      } catch {
        return { error: `bad url ${r.url}` };
      }
      if (!allowedOrigins.includes(u.origin)) return { error: `${u.origin} is not an allowed site` };
      return { action: { action: "goto", url: u.href } };
    }
    case "click": {
      const ref = typeof r.ref === "string" ? Number(r.ref) : r.ref;
      if (!refOk(ref)) return { error: `no element [${String(r.ref)}] on this page` };
      return { action: { action: "click", ref } };
    }
    case "type": {
      const ref = typeof r.ref === "string" ? Number(r.ref) : r.ref;
      if (!refOk(ref)) return { error: `no element [${String(r.ref)}] on this page` };
      if (typeof r.text !== "string") return { error: "type needs text" };
      return { action: { action: "type", ref, text: r.text } };
    }
    case "done":
      if (typeof r.answer !== "string" || !r.answer.trim()) return { error: "done needs an answer" };
      return { action: { action: "done", answer: r.answer.trim() } };
    default:
      return { error: `unknown action ${JSON.stringify(r.action)}` };
  }
}

/** Run one pass of the agent. Never throws; failures come back as status + message. */
export async function runAgent(opts: AgentOptions): Promise<AgentResult> {
  const { page, llm } = opts;
  const maxSteps = opts.maxSteps ?? MAX_STEPS;
  const maxMs = opts.maxMs ?? MAX_MS;
  const pass = opts.pass ?? 1;
  const started = Date.now();
  const deadline = started + maxMs;
  const typedValues: string[] = [];
  let lastTypeAt: number | null = null;
  const history: string[] = [];
  let n = opts.stepOffset ?? 0;
  let steps = 0;

  const result = (status: AgentResult["status"], answer: string | null, message?: string): AgentResult => ({
    status,
    answer,
    message,
    steps,
    lastStep: n,
    typedValues,
    lastTypeAt,
    ms: Date.now() - started,
  });

  const record = async (action: AgentAction, label: string | undefined, resultText: string) => {
    n += 1;
    steps += 1;
    let screenshotBase64: string | undefined;
    if (opts.screenshots !== false) {
      screenshotBase64 = (await page.screenshot({ type: "png", encoding: "base64" }).catch(() => undefined)) as string | undefined;
    }
    await opts
      .emitStep({
        n,
        action,
        url: page.url(),
        title: await page.title().catch(() => ""),
        ms: Date.now() - opts.runStart,
        llmCalls: llm.calls(),
        pass,
        label,
        result: resultText,
        screenshotBase64,
      })
      .catch(() => {});
    history.push(`${steps}. ${JSON.stringify(action)} -> ${resultText}`);
  };

  try {
    // Step 1: open the site. No model call needed.
    await withTimeout(page.goto(opts.startUrl, { waitUntil: "load", timeout: 20_000 }), deadline - Date.now());
    await settle(page);
    await record({ action: "goto", url: opts.startUrl }, undefined, `opened ${opts.startUrl}`);

    while (steps < maxSteps) {
      if (Date.now() >= deadline) return result("timeout", null, `stopped after ${Math.round(maxMs / 1000)}s`);
      const snap = await withTimeout(snapshot(page), deadline - Date.now());

      let parsed: { action: AgentAction } | { error: string };
      try {
        const reply = await withTimeout(
          llm.json<unknown>({
            model: MODELS.agent,
            schema: ACTION_SCHEMA,
            maxTokens: 200,
            retryHint: "Reply with one JSON action only.",
            messages: [
              { role: "system", content: SYSTEM },
              { role: "user", content: userPrompt(opts.task, snap, history.slice(-HISTORY), steps + 1, maxSteps) },
            ],
          }),
          deadline - Date.now(),
        );
        parsed = parseAction(reply, snap, opts.allowedOrigins);
      } catch (err) {
        if (err instanceof AgentTimeout) throw err;
        parsed = { error: `unreadable reply (${(err as Error).message})` };
      }

      if ("error" in parsed) {
        // Wasted step: counts toward the cap, shown to the model next turn.
        steps += 1;
        history.push(`${steps}. invalid -> ${parsed.error}`);
        continue;
      }

      const action = parsed.action;
      const el = "ref" in action ? snap.elements.find((e) => e.ref === action.ref) : undefined;
      const label = el ? elementLabel(el) : undefined;

      if (action.action === "done") {
        await record(action, undefined, "finished");
        return result("done", action.answer);
      }

      let resultText: string;
      try {
        if (action.action === "goto") {
          await withTimeout(page.goto(action.url, { waitUntil: "load", timeout: 20_000 }), deadline - Date.now());
          resultText = `navigated to ${action.url}`;
        } else {
          const handle = await page.$(`[data-sc-ref="${action.ref}"]`);
          if (!handle) throw new Error(`element [${action.ref}] is gone`);
          if (action.action === "click") {
            await handle.click();
            resultText = `clicked ${label}`;
          } else {
            await page.evaluate(clearFieldScript(action.ref));
            await page.keyboard.type(action.text);
            typedValues.push(action.text);
            lastTypeAt = Date.now();
            resultText = `typed ${JSON.stringify(action.text)} into ${label}`;
          }
          await handle.dispose().catch(() => {});
        }
      } catch (err) {
        if (err instanceof AgentTimeout) throw err;
        resultText = `failed: ${(err as Error).message}`;
      }
      await settle(page);
      const before = snap.url;
      if (page.url() !== before && !resultText.startsWith("navigated")) resultText += `; now at ${page.url()}`;
      await record(action, label, resultText);
    }
    return result("max_steps", null, `no answer after ${maxSteps} steps`);
  } catch (err) {
    if (err instanceof AgentTimeout) return result("timeout", null, `stopped after ${Math.round(maxMs / 1000)}s`);
    return result("error", null, (err as Error).message);
  }
}
