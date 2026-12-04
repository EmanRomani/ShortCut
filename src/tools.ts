import { ExecutionError, type ToolSpec } from "./executor";
import type { Env } from "./types";

export interface ToolRow {
  id: string; name: string; description: string; input_schema: string;
  output_schema: string; request_template: string; required_secrets: string;
  source_origin: string; source_run_id: string; source_task: string;
  version: number; status: string; success_count: number; failure_count: number; created_at: number;
}
export function specFromRow(row: ToolRow): ToolSpec {
  const template = JSON.parse(row.request_template) as Partial<ToolSpec> & {url?:string;headers?:Record<string,string>;body?:unknown};
  return {
    ...template, id: row.id, method: template.method ?? "GET",
    urlTemplate: template.urlTemplate ?? template.url ?? "",
    headersTemplate: template.headersTemplate ?? template.headers,
    bodyTemplate: template.bodyTemplate ?? template.body,
    inputSchema: JSON.parse(row.input_schema), outputSchema: JSON.parse(row.output_schema),
  };
}
export function publicTool(row: ToolRow) {
  const spec = specFromRow(row);
  return {
    tool: {
      ...spec,
      version: row.version,
      domain: spec.domain ?? new URL(row.source_origin).host,
      description: spec.description ?? row.description,
      prereqs: spec.prereqs ?? [],
      headersTemplate: spec.headersTemplate ?? {},
      inputSchema: {
        ...spec.inputSchema,
        required: spec.inputSchema.required ?? [],
        properties: spec.inputSchema.properties ?? {},
      },
      outputPath: spec.outputPath ?? "$",
    },
    version: row.version,
    verified: row.status === "verified",
    superseded: row.status === "superseded",
    uses: row.success_count,
    // No last-used timestamp is persisted in the current schema.
    lastUsedAt: null,
  };
}
export async function loadTool(env: Env, id: string): Promise<{row:ToolRow;spec:ToolSpec}> {
  const row=await env.DB.prepare("SELECT * FROM tools WHERE id = ?").bind(id).first<ToolRow>();
  if(!row)throw new ExecutionError(`Compiled_Tool '${id}' was not found`,404);
  if(row.status!=="verified")throw new ExecutionError("Only verified tools may execute",409);
  if(JSON.parse(row.required_secrets).length)throw new ExecutionError("This executor supports public demo tools only; secret resolution is not connected",409);
  return {row,spec:specFromRow(row)};
}

/** Called by Austin's verifier inside the Worker, never exposed as a public verify endpoint. */
export async function saveVerifiedTool(env: Env, spec: ToolSpec, source: {runId:string;task:string;version?:number}): Promise<void> {
  const origin=new URL(spec.urlTemplate).origin;
  await env.DB.prepare(`INSERT INTO tools (id,name,description,input_schema,output_schema,request_template,required_secrets,source_origin,source_run_id,source_task,version,status,created_at)
    VALUES (?,?,?,?,?,?,'[]',?,?,?,?, 'verified',?)`)
    .bind(spec.id,spec.id,spec.description??spec.id,JSON.stringify(spec.inputSchema),JSON.stringify(spec.outputSchema??{}),JSON.stringify(spec),origin,source.runId,source.task,source.version??1,Date.now()).run();
}
