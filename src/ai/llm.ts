// Thin wrapper over the Workers AI binding: counts every env.AI.run call (the
// "LLM calls" metric is per run) and gets JSON back from text models.

/**
 * Model ids, checked against the Workers AI catalog on Dec 4, 2026.
 * The spec's @cf/meta/llama-3.1-8b-instruct-fp8-fast is no longer in the catalog,
 * and the other Llama 3.1/3.2 small models were deprecated on Nov 20, 2026, so
 * routing uses the 70B model for now. Swap `route` for a smaller model once one
 * is tested for JSON output (e.g. @cf/ibm-granite/granite-4.0-h-micro).
 */
export const MODELS = {
  agent: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  compile: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  route: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  embed: "@cf/baai/bge-base-en-v1.5",
} as const;

/** Models listed on the Workers AI JSON Mode page (response_format json_schema). */
const JSON_MODE_MODELS = new Set<string>(["@cf/meta/llama-3.3-70b-instruct-fp8-fast"]);

/** The one method we use from env.AI. env.AI (type Ai) is adapted with fromWorkersAi. */
export interface AiRunner {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface JsonRequest {
  model: string;
  messages: ChatMessage[];
  /** JSON Schema for the reply. Sent as response_format on models that support JSON Mode. */
  schema?: Record<string, unknown>;
  maxTokens?: number;
  /** Message added on the one retry after an unparseable reply. */
  retryHint?: string;
}

export interface LlmOptions {
  /** Called before every env.AI.run. Wire to emit("llm_call", info) for the live counter. */
  onCall?: (info: { model: string; kind: "chat" | "embedding" }) => void | Promise<void>;
}

export class LlmJsonError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
    this.name = "LlmJsonError";
  }
}

export interface Llm {
  /** Ask a text model for one JSON object. Retries once with "Reply with one JSON object only." */
  json<T = unknown>(req: JsonRequest): Promise<T>;
  /** Embed texts with bge-base-en-v1.5 (768 dims). */
  embed(texts: string[]): Promise<number[][]>;
  /** Number of env.AI.run calls made through this instance. */
  calls(): number;
}

/** Adapt the Workers AI binding to AiRunner (its run() is typed per model name). */
export function fromWorkersAi(ai: Ai): AiRunner {
  return { run: (model, inputs) => (ai.run as unknown as AiRunner["run"])(model, inputs) };
}

/** Pull the first JSON object out of model text (handles ```json fences and chatter). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      // fall through
    }
  }
  throw new LlmJsonError("model reply is not JSON", text);
}

function replyOf(out: unknown): unknown {
  if (out && typeof out === "object" && "response" in out) return (out as { response: unknown }).response;
  return out;
}

/** One Llm per run, so calls() is that run's LLM-call count. */
export function createLlm(ai: AiRunner, opts: LlmOptions = {}): Llm {
  let calls = 0;
  const run = async (model: string, inputs: Record<string, unknown>) => {
    calls += 1;
    try {
      await opts.onCall?.({ model, kind: model === MODELS.embed ? "embedding" : "chat" });
    } catch {
      // Counting must never break the call itself.
    }
    return ai.run(model, inputs);
  };

  async function attempt(req: JsonRequest, messages: ChatMessage[], useJsonMode: boolean): Promise<unknown> {
    const inputs: Record<string, unknown> = { messages, max_tokens: req.maxTokens ?? 1024, temperature: 0 };
    if (useJsonMode && req.schema) inputs.response_format = { type: "json_schema", json_schema: req.schema };
    const reply = replyOf(await run(req.model, inputs));
    if (reply && typeof reply === "object") return reply;
    if (typeof reply === "string") return extractJson(reply);
    throw new LlmJsonError("empty model reply", String(reply));
  }

  return {
    async json<T>(req: JsonRequest): Promise<T> {
      const jsonMode = JSON_MODE_MODELS.has(req.model) && !!req.schema;
      try {
        return (await attempt(req, req.messages, jsonMode)) as T;
      } catch (err) {
        // Retry once. Drop JSON Mode on retry: it errors when the model can't meet the schema.
        const retry: ChatMessage[] = [...req.messages, { role: "user", content: req.retryHint ?? "Reply with one JSON object only." }];
        try {
          return (await attempt(req, retry, false)) as T;
        } catch (err2) {
          if (err2 instanceof LlmJsonError) throw err2;
          throw new LlmJsonError(`model call failed: ${(err2 as Error)?.message ?? err2}`, String(err));
        }
      }
    },

    async embed(texts: string[]): Promise<number[][]> {
      const out = (await run(MODELS.embed, { text: texts })) as { data?: number[][] };
      if (!Array.isArray(out?.data) || out.data.length !== texts.length) throw new Error("embedding call returned no vectors");
      return out.data;
    },

    calls: () => calls,
  };
}
