// Verifier: a compiled tool is only saved as verified if it passes both checks.

import { executeTool, ExecutionError } from "../executor";
import { normalize } from "../capture";
import type { ToolSpec } from "../compiler";

export interface CheckResult {
  name: "replay" | "new_input";
  pass: boolean;
  ms: number;
  args: Record<string, unknown>;
  answer?: unknown;
  /** HTTP status of the failure (executor error status), when it failed. */
  status?: number;
  message?: string;
}

export interface VerifyInput {
  tool: ToolSpec;
  /** Arguments the slow run used (compile result runArgs[0]). */
  replayArgs: Record<string, unknown>;
  /** The slow run's final answer. */
  slowAnswer: string | null;
  /** A different set of arguments (e.g. runArgs[1], or freshArgs()). */
  freshArgs: Record<string, unknown> | null;
  /** The app's allowed origins (parseOrigins(env.ALLOWED_ORIGINS)). */
  allowed: string[];
  fetcher?: typeof fetch;
}

export interface VerifyResult {
  verified: boolean;
  checks: CheckResult[];
}

const ACTION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function answerText(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** The tool's answer matches the slow run's if one contains the other (after normalizing). */
export function answersMatch(toolAnswer: unknown, slowAnswer: string | null): boolean {
  if (!slowAnswer) return false;
  const a = normalize(answerText(toolAnswer));
  const b = normalize(slowAnswer);
  if (!a || !b) return false;
  return ` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `);
}

async function check(
  name: CheckResult["name"],
  input: VerifyInput,
  args: Record<string, unknown>,
  accept: (answer: unknown) => string | null,
): Promise<CheckResult> {
  const start = Date.now();
  try {
    // executeTool enforces the 5s timeout, 2xx-only, and a non-empty outputPath value.
    const { answer } = await executeTool(input.tool, args, input.allowed, input.fetcher);
    const problem = accept(answer);
    return { name, pass: !problem, ms: Date.now() - start, args, answer, message: problem ?? undefined };
  } catch (err) {
    const status = err instanceof ExecutionError ? err.status : 500;
    return { name, pass: false, ms: Date.now() - start, args, status, message: (err as Error).message };
  }
}

export async function verifyTool(input: VerifyInput): Promise<VerifyResult> {
  const isAction = ACTION_METHODS.has(input.tool.method.toUpperCase());
  // Action results (confirmation codes) change per call, so non-empty is enough.
  const replay = await check("replay", input, input.replayArgs, (answer) =>
    isAction || answersMatch(answer, input.slowAnswer) ? null : `answer ${answerText(answer)} does not match the slow run's answer`,
  );
  const fresh = input.freshArgs
    ? await check("new_input", input, input.freshArgs, () => null)
    : { name: "new_input" as const, pass: false, ms: 0, args: {}, message: "no fresh arguments to test with" };
  return { verified: replay.pass && fresh.pass, checks: [replay, fresh] };
}
