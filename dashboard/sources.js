// Two interchangeable sources behind one interface:
//   startTask(task, mode, pick?) -> { runId, path, toolId?, args?, missing? }; pick = { toolId, args } names the tool
//   race(task, pick?)     -> { slowRunId, fastRunId }
//   listTools()           -> ToolRow[]
//   callTool(id, args)    -> { answer, ms }
//   shotUrl(key)          -> image URL for an R2 screenshot key
// Both push run events into the onEvent callback given at creation.

export async function pickSource(onEvent) {
  const forced = new URLSearchParams(location.search).get("source");
  if (forced === "mock") return mockSource(onEvent);
  if (forced === "live") return liveSource(onEvent);
  try {
    const res = await fetch("/api/tools", { signal: AbortSignal.timeout(2500) });
    if (res.ok && res.headers.get("content-type")?.includes("json")) return liveSource(onEvent);
  } catch {}
  return mockSource(onEvent);
}

// The backend returns flat D1 rows; the dashboard keeps { tool, version, verified, ... }.
function toToolRow(r) {
  if (r.tool) return r;
  const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
  const spec = parse(r.request_template) ?? {};
  return {
    tool: { ...spec, id: r.id, version: r.version, domain: r.domain ?? spec.domain, description: r.description ?? spec.description, inputSchema: parse(r.inputSchema) ?? spec.inputSchema, outputPath: r.outputPath ?? spec.outputPath },
    version: r.version ?? 1,
    verified: r.verified ?? r.status === "verified",
    superseded: r.status === "superseded",
    uses: r.uses ?? r.success_count ?? 0,
    lastUsedAt: null,
  };
}

function liveSource(onEvent) {
  const sockets = {};
  const watch = (runId) => {
    if (sockets[runId]) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/runs/${runId}/ws`);
    ws.onmessage = (m) => onEvent(JSON.parse(m.data));
    ws.onclose = () => delete sockets[runId];
    sockets[runId] = ws;
  };
  const post = async (path, body) => {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`${path} returned ${res.status}: ${text}`);
      try { err.body = JSON.parse(text); } catch {}
      throw err;
    }
    return res.json();
  };
  return {
    kind: "live",
    async startTask(task, mode, pick) {
      const r = await post("/api/task", { task, mode, ...pick });
      if (r.path !== "confirm") watch(r.runId);
      return r;
    },
    async race(task, pick) {
      const r = await post("/api/race", { task, ...pick });
      watch(r.slowRunId);
      watch(r.fastRunId);
      return r;
    },
    async listTools() {
      const res = await fetch("/api/tools");
      return res.ok ? (await res.json()).map(toToolRow) : [];
    },
    callTool: (id, args) => post(`/api/tools/${encodeURIComponent(id)}/call`, { args }),
    shotUrl: (key) => {
      // The backend stores step screenshots at runs/{runId}/{n}.png and serves them per run.
      const m = /^runs\/([^/]+)\/(\d+)\.png$/.exec(key);
      return m ? `/api/runs/${encodeURIComponent(m[1])}/screenshots/${m[2]}` : `/api/shots/${key}`;
    },
  };
}

async function mockSource(onEvent) {
  const data = await (await fetch("./mock/events.json")).json();
  const speed = Number(new URLSearchParams(location.search).get("speed")) || 1;
  const tools = new Set();
  let counter = 0;

  const play = (scenario, idMap) => {
    for (const ev of scenario.events) {
      setTimeout(() => {
        const runId = idMap[ev.runId] ?? ev.runId;
        if (ev.type === "verified" && ev.data.checks.every((c) => c.pass)) tools.add(ev.data.toolId);
        onEvent({ ...ev, runId, t: Date.now() });
      }, ev.t / speed);
    }
  };

  const freshIds = (scenario) =>
    Object.fromEntries(Object.values(scenario.runs).map((id) => [id, `${id}_${++counter}`]));

  const choose = (task, mode) => {
    const t = task.toLowerCase();
    if (t.includes("spots")) return "failed";
    if (t.includes("track")) return tools.has("tracker_status") && mode !== "slow" ? "trackerFast" : "tracker";
    if (!tools.has("events_rsvp") || mode === "slow") return "first";
    if (t.includes("cloudflare workshop")) return "heal";
    return "fast";
  };

  const trackerFast = (task) => ({
    runs: { main: "r_tf" },
    events: [
      { type: "request", runId: "r_tf", t: 140, data: { id: "tf1", method: "GET", url: "https://tracker-demo.shortcut-tech-league.workers.dev/api/track", status: 200, kind: "key" } },
      { type: "fast_done", runId: "r_tf", t: 160, data: { toolId: "tracker_status", answer: task.includes("85") ? "In transit" : task.includes("86") ? "Delivered" : "Out for delivery", ms: 160, llmCalls: 2 } },
    ],
  });

  // The recorded fast run always answers for the same event; give each task its own confirmation code.
  const withCode = (scenario, task) => {
    const event = task.match(/ (?:to|for) (?:the )?(.+)$/i)?.[1] ?? "EV";
    const initials = event.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const code = `${initials}-${1000 + Math.floor(Math.random() * 9000)}`;
    return {
      ...scenario,
      events: scenario.events.map((ev) => (ev.type === "fast_done" ? { ...ev, data: { ...ev.data, answer: `Confirmed, code ${code}` } } : ev)),
    };
  };

  return {
    kind: "mock",
    async startTask(task, mode) {
      const name = choose(task, mode);
      if (mode === "fast" && !["fast", "heal", "trackerFast"].includes(name)) {
        throw new Error("No verified tool matches this task yet. Run it on the slow path first.");
      }
      if (mode === "auto" && name === "fast" && /^sign\b/i.test(task)) {
        return { runId: null, path: "confirm", toolId: "events_rsvp" };
      }
      const scenario = name === "trackerFast" ? trackerFast(task) : name === "fast" ? withCode(data.scenarios.fast, task) : data.scenarios[name];
      const ids = freshIds(scenario);
      play(scenario, ids);
      const runId = Object.values(ids)[0];
      const fastPath = name === "fast" || name === "trackerFast" || name === "heal";
      return { runId, path: fastPath ? "fast" : "slow", toolId: name === "trackerFast" ? "tracker_status" : fastPath ? "events_rsvp" : undefined };
    },
    async race() {
      const scenario = data.scenarios.race;
      const ids = freshIds(scenario);
      play(scenario, ids);
      return { slowRunId: ids[scenario.runs.slow], fastRunId: ids[scenario.runs.fast] };
    },
    async listTools() {
      return [];
    },
    async callTool(id, args) {
      await new Promise((r) => setTimeout(r, 240));
      const answer = id === "tracker_status" ? "Out for delivery" : `Confirmed, code ${String(args.eventId ?? "EV").slice(0, 2).toUpperCase()}-${1000 + Math.floor(Math.random() * 9000)}`;
      return { answer, ms: 230 + Math.floor(Math.random() * 90) };
    },
    shotUrl: (key) => `./mock/shots/${data.shots[key]}.png`,
  };
}
