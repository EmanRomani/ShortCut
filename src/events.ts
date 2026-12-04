import type { Env } from "./types";

/** Agent/compiler integration: persist an event before continuing the run. */
export async function emit(env: Env, runId: string, type: string, data: unknown): Promise<void> {
  const stub=env.RUN.get(env.RUN.idFromName(runId));
  const response=await stub.fetch("https://run.internal/emit",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({type,data})});
  if(!response.ok)throw new Error(`Could not emit '${type}' for run '${runId}': HTTP ${response.status}`);
}
