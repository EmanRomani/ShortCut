// All dashboard state, and the one reducer that applies run events to it.
// Events are applied idempotently: a WebSocket that replays its backlog on reconnect is safe.

export const state = {
  view: "home",
  rows: [], // { id, task, runId, confirm: toolId | null, error }
  selected: null, // row id
  batch: false, // true while Run all works through the sheet
  race: null, // { slowRunId, fastRunId }
  runs: {},
  tools: {}, // "id@version" -> { tool, version, verified, superseded, uses, checks }
  tool: null, // tool id open on the Tools page
  toolArgs: {}, // tool id -> { input name -> value } typed on the Tools page
  toolCalls: {}, // tool id -> { status: "calling" | "done" | "error", answer, ms, error }
  notice: null,
};

export function ensureRun(runId, init = {}) {
  state.runs[runId] ??= {
    id: runId,
    task: "",
    startedAt: Date.now(),
    steps: {}, // "pass:n" -> step
    requests: {}, // id -> request, insertion order is arrival order
    compile: null, // { diff, tool, checks }
    result: null, // done data
    fast: null, // fast_done data
    fastFailed: null,
    error: null,
    llmCalls: 0,
  };
  return Object.assign(state.runs[runId], init);
}

const toolKey = (id, version) => `${id}@${version ?? 1}`;

export function upsertTool(row) {
  const key = toolKey(row.tool.id, row.version ?? row.tool.version);
  state.tools[key] = { ...state.tools[key], ...row, version: row.version ?? row.tool.version ?? 1 };
}

export function latestVersion(toolId) {
  return Object.values(state.tools)
    .filter((t) => t.tool.id === toolId)
    .sort((a, b) => b.version - a.version)[0];
}

const handlers = {
  step(run, d) {
    run.steps[`${d.pass ?? 1}:${d.n}`] = d;
    if (d.llmCalls) run.llmCalls = Math.max(run.llmCalls, d.llmCalls);
  },
  request(run, d) {
    run.requests[d.id] = { ...run.requests[d.id], ...d };
  },
  compiling(run, d) {
    run.compile = { ...run.compile, diff: d.diff };
  },
  compiled(run, d) {
    run.compile = { ...run.compile, tool: d.tool };
    upsertTool({ tool: d.tool, version: d.tool.version ?? 1, verified: false, superseded: false, uses: 0, checks: null });
  },
  verified(run, d) {
    run.compile = { ...run.compile, checks: d.checks };
    const version = run.compile.tool?.version ?? latestVersion(d.toolId)?.version ?? 1;
    const verified = d.checks.every((c) => c.pass);
    const row = state.tools[toolKey(d.toolId, version)];
    if (row) Object.assign(row, { verified, checks: d.checks });
    if (verified) {
      for (const t of Object.values(state.tools)) {
        if (t.tool.id === d.toolId && t.version < version) t.superseded = true;
      }
    }
  },
  fast_done(run, d) {
    run.fast = d;
    run.llmCalls = d.llmCalls;
    const row = latestVersion(d.toolId);
    if (row && run.countedUse !== true) {
      row.uses += 1;
      run.countedUse = true;
    }
  },
  fast_failed(run, d) {
    run.fastFailed = d;
  },
  done(run, d) {
    run.result = d;
    run.llmCalls = d.llmCalls;
  },
  error(run, d) {
    run.error = d;
  },
};

export function apply(ev) {
  const run = ensureRun(ev.runId);
  handlers[ev.type]?.(run, ev.data);
}

// What a run is doing right now, derived from its data rather than tracked separately.
export function phase(run) {
  if (run.error && !run.result && !run.fast) return "failed";
  if (run.fast) return "fast-done";
  const steps = Object.values(run.steps);
  const learning = steps.some((s) => s.pass === 2);
  if (run.compile?.checks) return run.compile.checks.every((c) => c.pass) ? "verified" : "unverified";
  if (run.compile?.tool) return "verifying";
  if (run.compile?.diff) return "compiling";
  if (learning) return "learning";
  if (run.result) return "done";
  if (run.fastFailed) return "healing";
  return steps.length || Object.keys(run.requests).length ? "browsing" : "starting";
}

export const elapsed = (run) => {
  if (run.fast) return run.fast.ms;
  if (run.result) return run.result.ms;
  return Date.now() - run.startedAt;
};

export const isLive = (run) => !run.fast && !run.result && !run.error;

// A run is settled once nothing more will happen to it: answered by a tool, compiled and checked, or failed.
export const isSettled = (run) => ["fast-done", "verified", "unverified", "failed"].includes(phase(run));

export function toolVersions(toolId) {
  return Object.values(state.tools)
    .filter((t) => t.tool.id === toolId)
    .sort((a, b) => a.version - b.version);
}

export function toolIds() {
  return [...new Set(Object.values(state.tools).map((t) => t.tool.id))];
}
