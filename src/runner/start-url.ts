// The dashboard sends only {task, mode}; pick which allowed site the slow run starts on.

import { MODELS, type Llm } from "../ai/llm";

function stem(origin: string): string {
  return new URL(origin).hostname.split(".")[0].replace(/-demo$/i, "").toLowerCase();
}

/** Keyword match on the site name (tracker <-> "track"), else ask the model. */
export async function pickStartingUrl(task: string, origins: string[], llm: Llm): Promise<string | null> {
  if (origins.length === 0) return null;
  if (origins.length === 1) return `${origins[0]}/`;
  const words = task.toLowerCase().match(/[a-z]+/g) ?? [];
  const hits = origins.filter((o) => {
    const s = stem(o);
    const root = s.slice(0, Math.max(4, s.length - 2)); // tracker -> track, events -> even
    return words.some((w) => w.startsWith(root));
  });
  if (hits.length === 1) return `${hits[0]}/`;
  try {
    const reply = await llm.json<{ site?: string }>({
      model: MODELS.route,
      maxTokens: 64,
      schema: { type: "object", properties: { site: { type: "string", enum: origins } }, required: ["site"] },
      messages: [
        { role: "system", content: 'Pick the website where this task is done. Reply with JSON {"site": "<one of the sites>"}.' },
        { role: "user", content: JSON.stringify({ task, sites: origins }) },
      ],
    });
    if (reply.site && origins.includes(reply.site)) return `${reply.site}/`;
  } catch {
    // fall through
  }
  return `${origins[0]}/`;
}
