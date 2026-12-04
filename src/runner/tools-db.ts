// D1 helpers for tool versions. Versions use distinct ids (events_rsvp, events_rsvp_v2, ...)
// because tools.id is the primary key (see BACKEND_HANDOFF.md).

import { specFromRow, type ToolRow } from "../tools";
import type { Env } from "../types";
import type { ToolSpec } from "../compiler";
import type { RoutableTool } from "../router";

function versionsQuery(env: Env, baseId: string) {
  const escaped = baseId.replace(/[\\%_]/g, (c) => `\\${c}`);
  return env.DB.prepare("SELECT id, version, status FROM tools WHERE id = ? OR id LIKE ? ESCAPE '\\' ORDER BY version DESC").bind(
    baseId,
    `${escaped}\\_v%`,
  );
}

export async function loadRoutableTools(env: Env): Promise<RoutableTool[]> {
  const rows = await env.DB.prepare("SELECT * FROM tools WHERE status = 'verified' ORDER BY created_at DESC LIMIT 50").all<ToolRow>();
  return rows.results.map((row) => ({ tool: specFromRow(row) as ToolSpec, version: row.version }));
}

export async function loadToolSpec(env: Env, id: string): Promise<{ spec: ToolSpec; version: number; origin: string } | null> {
  const row = await env.DB.prepare("SELECT * FROM tools WHERE id = ?").bind(id).first<ToolRow>();
  return row ? { spec: specFromRow(row) as ToolSpec, version: row.version, origin: row.source_origin } : null;
}

/** The verified version of a tool family, if any. */
export async function activeVersion(env: Env, baseId: string): Promise<{ id: string; version: number } | null> {
  const rows = await versionsQuery(env, baseId).all<{ id: string; version: number; status: string }>();
  return rows.results.find((r) => r.status === "verified") ?? null;
}

/** Id and version for a new row in a tool family. */
export async function nextVersion(env: Env, baseId: string): Promise<{ id: string; version: number }> {
  const rows = await versionsQuery(env, baseId).all<{ id: string; version: number }>();
  const max = rows.results.reduce((m, r) => Math.max(m, r.version), 0);
  if (max === 0) return { id: baseId, version: 1 };
  return { id: `${baseId}_v${max + 1}`, version: max + 1 };
}

export async function setToolStatus(env: Env, id: string, status: "superseded" | "broken"): Promise<void> {
  await env.DB.prepare("UPDATE tools SET status = ? WHERE id = ?").bind(status, id).run();
}
