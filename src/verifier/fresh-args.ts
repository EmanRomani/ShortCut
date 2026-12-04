// Picks a second set of arguments for the verifier's new-input check.

import { MODELS, type Llm } from "../ai/llm";
import { validate } from "../executor";
import type { ToolSpec } from "../compiler";

function differs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return Object.keys(a).some((k) => String(a[k]) !== String(b[k]));
}

/**
 * Two-run tools: the second run's arguments. Single-run tools: ask the model for
 * a different valid set, using values seen on the site (e.g. sampleIds from an error).
 */
export async function freshArgs(
  llm: Llm,
  tool: ToolSpec,
  runArgs: Record<string, unknown>[],
  siteValues: string[],
): Promise<Record<string, unknown> | null> {
  const [first, second] = runArgs;
  if (second && differs(second, first) && validate(second, tool.inputSchema).length === 0) return second;
  try {
    const reply = await llm.json<Record<string, unknown>>({
      model: MODELS.route,
      maxTokens: 256,
      messages: [
        {
          role: "system",
          content: [
            "Propose a second, different set of arguments to test an API tool. Reply with one JSON object, one key per input.",
            "Use values that should exist on the site: prefer values from siteValues, and keep the format of the example arguments.",
            "Change every argument. For emails use the example.com domain.",
          ].join("\n"),
        },
        { role: "user", content: JSON.stringify({ tool: tool.description, inputs: tool.inputSchema.properties, exampleArgs: first, siteValues: siteValues.slice(0, 40) }) },
      ],
    });
    if (reply && typeof reply === "object" && validate(reply, tool.inputSchema).length === 0 && differs(reply, first)) return reply;
  } catch {
    // fall through
  }
  return fromExamples(tool, first);
}

/** Fallback: swap in another example value per parameter, and a fresh example.com email. */
function fromExamples(tool: ToolSpec, first: Record<string, unknown>): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...first };
  for (const [name, prop] of Object.entries(tool.inputSchema.properties)) {
    if (prop.format === "email") out[name] = `verify-${Date.now().toString(36)}@example.com`;
    else {
      const other = prop.examples?.find((v) => String(v) !== String(first[name]));
      if (other !== undefined) out[name] = other;
    }
  }
  return differs(out, first) && validate(out, tool.inputSchema).length === 0 ? out : null;
}
