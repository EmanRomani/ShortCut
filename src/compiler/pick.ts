// When the key-request finder is unsure (tie, or nothing scored 3+), the compiler
// model picks among the top candidates and gives a reason for the UI.

import { chooseKeyRequest, type KeyRequestResult } from "../capture";
import { MODELS, type Llm } from "../ai/llm";

export interface PickResult {
  result: KeyRequestResult;
  /** Shown in the UI next to the key request. */
  reason: string;
  /** True if the LLM made the choice; false if the finder was already sure or the LLM failed. */
  byLlm: boolean;
}

function clip(v: unknown, n = 400): string {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export async function pickKeyRequest(llm: Llm, task: string, answer: string | null, result: KeyRequestResult): Promise<PickResult> {
  if (result.status === "found" && result.key) {
    return { result, reason: result.key.signals.map((s) => s.detail).join("; "), byLlm: false };
  }
  if (result.status === "none" || result.candidates.length === 0) {
    throw new Error("no candidate requests to pick from");
  }

  const candidates = result.candidates.map((c) => ({
    id: c.request.id,
    request: `${c.request.method} ${c.request.url}`,
    status: c.request.status,
    body: clip(c.request.body, 200),
    response: clip(c.request.response),
    score: c.score,
  }));
  const top = result.candidates[0];
  try {
    const reply = await llm.json<{ requestId?: string; reason?: string }>({
      model: MODELS.compile,
      maxTokens: 256,
      schema: {
        type: "object",
        properties: { requestId: { type: "string" }, reason: { type: "string" } },
        required: ["requestId", "reason"],
      },
      messages: [
        {
          role: "system",
          content:
            "A browser agent did a task on a website. Pick the one HTTP request that did the work (performed the action or returned the answer). Reply with JSON: {requestId, reason}. reason is one short sentence.",
        },
        { role: "user", content: JSON.stringify({ task, answer, candidates }) },
      ],
    });
    if (reply.requestId && result.candidates.some((c) => c.request.id === reply.requestId)) {
      return { result: chooseKeyRequest(result, reply.requestId), reason: String(reply.reason ?? "").slice(0, 200) || "picked by the model", byLlm: true };
    }
  } catch {
    // fall through to the top-scored candidate
  }
  return { result: chooseKeyRequest(result, top.request.id), reason: "model pick failed; used the highest-scoring request", byLlm: false };
}
