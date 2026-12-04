import { state, apply, ensureRun, upsertTool, phase, elapsed, isLive, isSettled, toolVersions, toolIds } from "./state.js";
import { pickSource } from "./sources.js";

// USD per million tokens, from the Workers AI pricing page. Check before the demo.
const PRICE = {
  agent: { in: 0.293, out: 2.253 }, // @cf/meta/llama-3.3-70b-instruct-fp8-fast
  router: { in: 0.045, out: 0.384 }, // @cf/meta/llama-3.1-8b-instruct-fp8-fast
};
// Rough tokens per call: an agent step carries the element list, a routing call carries tool descriptions.
const TOKENS = { agent: { in: 2500, out: 60 }, router: { in: 600, out: 40 } };
const cost = (calls, kind) => (calls * (TOKENS[kind].in * PRICE[kind].in + TOKENS[kind].out * PRICE[kind].out)) / 1e6;

// The sheet starts with a batch that tells the whole story: the first RSVP teaches the site,
// the next ones are tool calls, the workshop one heals a broken tool, the package teaches a second site.
const SEED = [
  "RSVP Amani (amani@example.com) to the ColorStack Social",
  "RSVP Priya (priya@example.com) to the Hackathon Mixer",
  "RSVP Jordan (jordan@example.com) to GSU AI Night",
  "RSVP Sam (sam@example.com) to the Cloudflare Workshop",
  "Track package 1Z999AA10123456784",
];

const PHASES = {
  starting: "Starting",
  browsing: "Browsing",
  done: "Slow path done",
  learning: "Learning the shape",
  compiling: "Compiling",
  verifying: "Verifying",
  verified: "Compiled and verified",
  unverified: "Verification failed",
  healing: "Fast path failed, back to the browser",
  "fast-done": "Answered by a compiled tool",
  failed: "Failed",
};

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtMs = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const fmtUsd = (usd) => `$${usd.toFixed(4)}`;
const shortUrl = (url) => {
  try {
    const u = new URL(url);
    return u.host.startsWith("events-demo") || u.host.startsWith("tracker-demo") ? u.pathname + u.search : u.host + u.pathname;
  } catch {
    return url;
  }
};

let source;

// ---------- stage tracker ----------

// Each stage is done, active, failed or todo, read off the run's data.
function stages(run) {
  const steps = Object.values(run.steps);
  const c = run.compile ?? {};
  const checksPass = c.checks?.every((k) => k.pass);
  const at = (done, active, failed = false) => (failed ? "failed" : done ? "done" : active ? "active" : "todo");
  if (run.fast) {
    return [["Match a tool", "done"], ["Call it directly", "done"]];
  }
  const list = [];
  if (run.fastFailed) list.push(["Fast path failed", "failed"]);
  const pass2 = steps.some((s) => s.pass === 2);
  list.push(["Browse", at(!!run.result, true, !run.result && !!run.error)]);
  if (!run.fastFailed && (pass2 || c.diff || !run.result)) list.push(["Learn the shape", at(!!c.diff || (!!c.tool && !pass2), pass2)]);
  list.push(["Compile", at(!!c.tool, !!c.diff)]);
  list.push(["Verify", at(checksPass, !!c.tool, c.checks && !checksPass)]);
  let seenActive = false;
  return list.map(([name, s]) => {
    if (s === "active" && seenActive) return [name, "todo"];
    if (s === "active") seenActive = true;
    return [name, s];
  });
}

function tracker(run) {
  return `<ol class="stages">${stages(run)
    .map(([name, s]) => `<li class="stage ${s}"><span class="dot"></span>${esc(name)}</li>`)
    .join("")}</ol>`;
}

// ---------- run view ----------

function describeAction(step) {
  const a = step.action;
  const target = step.label ?? (a.ref != null ? `element ${a.ref}` : "");
  switch (a.action) {
    case "goto": return `Open ${shortUrl(a.url)}`;
    case "click": return `Click ${target}`;
    case "type": return `Type "${a.text}" into ${target}`;
    case "look": return "Ask for a screenshot";
    case "done": return `Done: ${a.answer}`;
    default: return JSON.stringify(a);
  }
}

const orderedSteps = (run) => Object.values(run.steps).sort((a, b) => (a.pass ?? 1) - (b.pass ?? 1) || a.n - b.n);

function runHead(run) {
  const firstPass = Object.values(run.steps).filter((s) => (s.pass ?? 1) === 1).length;
  const stats = [
    ["Time", `<span data-timer="${run.id}">${fmtMs(elapsed(run))}</span>`],
    ["Model calls", run.llmCalls],
  ];
  if (!run.fast) stats.push(["Steps", `${firstPass}<small>/15</small>`]);
  return `<div class="runhead">
    <div>
      <p class="status ${isLive(run) ? "live" : ""}">${PHASES[phase(run)]}</p>
      <h2 class="task">${esc(run.task)}</h2>
      ${tracker(run)}
    </div>
    <dl class="stats">${stats.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
  </div>`;
}

function browserPane(run) {
  if (run.fast) {
    return `<section class="answer-card">
      <p class="eyebrow">Answer from <code>${esc(run.fast.toolId)}</code>, no browser</p>
      <p class="answer">${esc(run.fast.answer)}</p>
      <dl class="facts">
        <div><dt>Time</dt><dd>${fmtMs(run.fast.ms)}</dd></div>
        <div><dt>Model calls</dt><dd>${run.fast.llmCalls} to route, 0 for the action</dd></div>
      </dl>
    </section>`;
  }
  const last = orderedSteps(run).at(-1);
  const url = last?.url ?? "";
  const body = last
    ? `<img src="${esc(source.shotUrl(last.screenshotKey))}" alt="Browser at step ${last.n}">`
    : `<div class="blank"><span class="spinner"></span><p>${run.fastFailed ? "Opening the browser to recompile" : "Opening the browser"}</p></div>`;
  return `<section class="window">
    <div class="chrome"><span class="url mono">${esc(url || "about:blank")}</span>${last ? `<span class="pill">Step ${last.n}${last.pass === 2 ? ", run 2" : ""}</span>` : ""}</div>
    ${body}
  </section>`;
}

function timeline(run) {
  const steps = orderedSteps(run);
  if (!steps.length) return "";
  const live = isLive(run) || phase(run) === "learning";
  let pass = 0;
  const rows = steps.map((s, i) => {
    const head = (s.pass ?? 1) !== pass ? `<li class="group">${(pass = s.pass ?? 1) === 1 ? "First run" : "Second run, new inputs"}</li>` : "";
    const current = live && i === steps.length - 1;
    return `${head}<li class="step ${current ? "current" : ""} ${s.action.action === "done" ? "final" : ""}"><span class="dot"></span><span class="what">${esc(describeAction(s))}</span><span class="when mono">${fmtMs(s.ms)}</span></li>`;
  });
  return `<section class="card"><h3>Steps</h3><ol class="timeline">${rows.join("")}</ol></section>`;
}

const PASS_TEXT = ["Fast path", "First run", "Second run"];
const KIND_TEXT = { key: "Key", prereq: "Prereq", dropped: "Dropped", captured: "" };

function networkCard(run) {
  const reqs = Object.values(run.requests);
  const counts = { key: 0, dropped: 0 };
  reqs.forEach((r) => (counts[r.kind] = (counts[r.kind] ?? 0) + 1));
  let pass = -1;
  const rows = reqs.map((r) => {
    const head = (r.pass ?? 0) !== pass ? `<li class="group">${PASS_TEXT[(pass = r.pass ?? 0)]}</li>` : "";
    return `${head}<li class="req kind-${r.kind}">
      <span class="method mono">${esc(r.method)}</span>
      <span class="path mono">${esc(shortUrl(r.url))}</span>
      <span class="status mono ${r.status >= 400 ? "bad" : ""}">${r.status}</span>
      ${KIND_TEXT[r.kind] ? `<span class="tag">${KIND_TEXT[r.kind]}</span>` : `<span></span>`}
      ${r.reason && r.kind !== "dropped" ? `<p class="reason">${esc(r.reason)}</p>` : ""}
    </li>`;
  });
  const summary = reqs.length ? `<span class="meta">${reqs.length} captured, ${counts.dropped} dropped</span>` : "";
  return `<section class="card"><h3>Network ${summary}</h3>${
    reqs.length ? `<ul class="network">${rows.join("")}</ul>` : `<p class="empty">Requests show up here as the page makes them.</p>`
  }</section>`;
}

const ROLE_TEXT = { param: "Parameter", constant: "Constant", derived: "From prereq" };

function compileCard(run) {
  const c = run.compile;
  const parts = [];
  if (run.fastFailed) {
    parts.push(`<div class="alert"><p><b>The compiled call failed</b> with ${run.fastFailed.status}. Going back to the browser to recompile.</p><pre class="mono">${esc(run.fastFailed.body)}</pre></div>`);
  }
  if (c?.diff) {
    parts.push(`<table class="diff"><thead><tr><th>Field</th><th>${run.fastFailed ? "Old tool" : "Run 1"}</th><th>${run.fastFailed ? "New run" : "Run 2"}</th><th>Role</th></tr></thead><tbody>
      ${c.diff.map((d) => `<tr class="role-${d.role}"><td class="mono">${esc(d.field)}</td><td class="mono">${esc(d.run1)}</td><td class="mono">${esc(d.run2)}</td><td><span class="role">${ROLE_TEXT[d.role]}</span></td></tr>`).join("")}
    </tbody></table>`);
  }
  if (c?.tool) {
    const prev = toolVersions(c.tool.id).filter((t) => t.version < (c.tool.version ?? 1)).at(-1);
    if (prev) parts.push(versionDiff(prev.tool, c.tool));
    parts.push(`<details class="tool-json"><summary><code>${esc(c.tool.id)}</code> <span>v${c.tool.version ?? 1}, ${esc(c.tool.description)}</span></summary><pre class="mono">${esc(JSON.stringify(c.tool, null, 2))}</pre></details>`);
  }
  if (c?.checks) {
    parts.push(`<ul class="checks">${c.checks.map((k) => `<li class="${k.pass ? "pass" : "fail"}"><span class="mark"></span>${esc(k.name)}<span class="mono">${fmtMs(k.ms)}</span></li>`).join("")}</ul>`);
  }
  if (run.error) parts.push(`<div class="alert"><p><b>Error in ${esc(run.error.stage)}.</b> ${esc(run.error.message)}</p></div>`);
  if (!parts.length) {
    const waiting = run.fast
      ? "This run used a compiled tool, so there was nothing to compile."
      : run.result
        ? "Running the task again with new inputs to find the parameters."
        : "When the run finishes, the request that did the work becomes a tool here.";
    parts.push(`<p class="empty">${waiting}</p>`);
  }
  return `<section class="card"><h3>Compile</h3>${parts.join("")}</section>`;
}

function versionDiff(a, b) {
  const flat = (t) => ({
    method: t.method,
    url: shortUrl(t.urlTemplate),
    ...Object.fromEntries(Object.entries(t.headersTemplate ?? {}).map(([k, v]) => [`header.${k}`, v])),
    ...Object.fromEntries(Object.entries(t.bodyTemplate ?? {}).map(([k, v]) => [`body.${k}`, String(v)])),
  });
  const fa = flat(a), fb = flat(b);
  const rows = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((k) => fa[k] !== fb[k]);
  if (!rows.length) return "";
  return `<div class="vdiff"><p>Changed since v${a.version ?? 1}</p>${rows
    .map((k) => `<p class="mono"><span>${esc(k)}</span> <del>${esc(fa[k] ?? "none")}</del> <ins>${esc(fb[k] ?? "none")}</ins></p>`)
    .join("")}</div>`;
}

const selectedRow = () => state.rows.find((r) => r.id === state.selected);

function runView() {
  const row = selectedRow();
  if (!row) return state.rows.length ? `<p class="detail-hint">Select a row to see its browser, network traffic and compiled tool.</p>` : "";
  if (row.confirm) {
    return `<section class="confirm">
      <p class="eyebrow">Found a match</p>
      <h2>This looks like <code>${esc(row.confirm)}</code>. Use the compiled tool?</h2>
      <p class="muted">${esc(row.task)}</p>
      <div class="row"><button class="run" data-confirm="fast">Use the tool</button><button class="ghost" data-confirm="slow">Run in the browser</button></div>
    </section>`;
  }
  const run = state.runs[row.runId];
  if (!run) return `<p class="detail-hint">${row.error ? esc(row.error) : "Not run yet. Press Run on the row, or Run all."}</p>`;
  return `${runHead(run)}
    <div class="grid">
      <div class="col">${browserPane(run)}${timeline(run)}</div>
      <div class="col">${networkCard(run)}${compileCard(run)}</div>
    </div>`;
}

// ---------- sheet ----------

function pathCell(row, run) {
  if (row.confirm) return `<span class="faint">Waiting for you</span>`;
  if (!run) return `<span class="faint">Not run</span>`;
  if (run.fast) return `<span class="path-tool">Tool</span> <code>${esc(run.fast.toolId)}</code>`;
  if (run.fastFailed) return `Tool failed, browser`;
  return "Browser";
}

// The sheet has room for a word or two; the run view keeps the full PHASES sentence.
const SHORT = {
  starting: "Starting", browsing: "Browsing", done: "Browsed", learning: "Learning the shape", compiling: "Compiling",
  verifying: "Verifying", verified: "Compiled", unverified: "Checks failed", healing: "Recompiling",
  "fast-done": "Done", failed: "Failed",
};

function statusCell(row, run) {
  if (row.confirm) return `<span class="status-text">Needs a yes</span>`;
  if (row.error) return `<span class="status-text bad">${esc(row.error)}</span>`;
  if (!run) return `<span class="status-text faint">${row.queued ? "Queued" : "Ready"}</span>`;
  const p = phase(run);
  const cls = isSettled(run) ? (p === "failed" || p === "unverified" ? "bad" : "ok") : "live";
  return `<span class="status-text ${cls}">${SHORT[p]}</span>`;
}

function sheetRow(row, i) {
  const run = state.runs[row.runId];
  const answer = run && (run.fast ?? run.result)?.answer;
  const idle = !run && !row.confirm && !row.queued;
  return `<tr data-row="${row.id}" class="${row.id === state.selected ? "selected" : ""} ${run?.fast ? "is-fast" : ""}" aria-selected="${row.id === state.selected}">
    <td class="n mono">${i + 1}</td>
    <td class="task-cell">${esc(row.task)}</td>
    <td class="path-cell">${pathCell(row, run)}</td>
    <td>${statusCell(row, run)}</td>
    <td class="num mono">${run ? `<span data-timer="${run.id}">${fmtMs(elapsed(run))}</span>` : ""}</td>
    <td class="num mono">${run ? run.llmCalls : ""}</td>
    <td class="answer-cell">${answer ? esc(answer) : ""}</td>
    <td class="act">${idle ? `<button type="button" class="row-btn" data-act="run">Run</button><button type="button" class="row-btn" data-act="race" title="Run both paths at once">Race</button><button type="button" class="row-btn x" data-act="remove" aria-label="Remove">×</button>` : ""}</td>
  </tr>`;
}

function sheetSummary() {
  const runs = state.rows.map((r) => state.runs[r.runId]).filter(Boolean);
  if (!runs.length) return `${state.rows.length} ${state.rows.length === 1 ? "task" : "tasks"}. The first one on each site goes through the browser and becomes a tool.`;
  const byTool = runs.filter((r) => r.fast).length;
  const calls = runs.reduce((n, r) => n + r.llmCalls, 0);
  return `${runs.length} of ${state.rows.length} run. ${runs.length - byTool} in the browser, ${byTool} by a compiled tool, ${calls} model calls in all.`;
}

// ---------- race view ----------

function raceLane(run, isFast) {
  if (!run) return "";
  const done = run.fast ?? run.result;
  const shot = orderedSteps(run).at(-1);
  const visual = isFast
    ? `<ul class="network compact">${Object.values(run.requests).map((r) => `<li class="req kind-${r.kind}"><span class="method mono">${esc(r.method)}</span><span class="path mono">${esc(shortUrl(r.url))}</span><span class="status mono">${r.status}</span><span></span></li>`).join("") || `<li class="empty">Matching a tool</li>`}</ul>`
    : shot
      ? `<img class="thumb" src="${esc(source.shotUrl(shot.screenshotKey))}" alt="">`
      : `<div class="thumb blank"><span class="spinner"></span></div>`;
  return `<section class="lane ${isFast ? "fast" : ""} ${done ? "finished" : ""}">
    <p class="eyebrow">${isFast ? "Compiled tool" : "Browser agent"}</p>
    <p class="clock" data-timer="${run.id}">${fmtMs(elapsed(run))}</p>
    <dl class="facts">
      <div><dt>Model calls</dt><dd>${run.llmCalls}</dd></div>
      <div><dt>Est. cost</dt><dd>${fmtUsd(cost(run.llmCalls, isFast ? "router" : "agent"))}</dd></div>
      ${isFast ? "" : `<div><dt>Steps</dt><dd>${Object.keys(run.steps).length}</dd></div>`}
    </dl>
    ${visual}
    <p class="lane-answer">${done ? esc(done.answer) : `<span class="muted">Working</span>`}</p>
  </section>`;
}

function raceView() {
  if (!state.race) {
    return `<div class="blankslate"><h2>Race both paths</h2><p>Press Race on a row in Tasks. The browser agent and the compiled tool start at the same moment, each with its own clock.</p></div>`;
  }
  const slow = state.runs[state.race.slowRunId];
  const fast = state.runs[state.race.fastRunId];
  const both = slow?.result && fast?.fast;
  const verdict = both
    ? `<section class="verdict"><p class="big">${Math.round(slow.result.ms / fast.fast.ms)}× faster</p>
        <p>${fmtMs(slow.result.ms)} and ${slow.result.llmCalls} model calls in the browser. ${fmtMs(fast.fast.ms)} and ${fast.fast.llmCalls} with the compiled tool, none of them for the action.</p></section>`
    : "";
  return `<div class="runhead"><div><p class="status ${both ? "" : "live"}">${both ? "Finished" : "Racing"}</p><h2 class="task">${esc(slow?.task)}</h2></div></div>
    ${verdict}<div class="race">${raceLane(slow, false)}${raceLane(fast, true)}</div>`;
}

// ---------- tool library ----------

function toolsView() {
  const ids = toolIds();
  if (!ids.length) return `<div class="blankslate"><h2>No tools yet</h2><p>Run a task on the slow path and Shortcut compiles your first one.</p></div>`;
  return `<div class="tools">${ids
    .map((id) => {
      const versions = toolVersions(id);
      const cur = versions.at(-1);
      const t = cur.tool;
      const failed = cur.checks?.find((c) => !c.pass);
      const status = cur.verified ? "Verified" : cur.checks ? `Not verified, ${failed?.name.toLowerCase()} failed` : "Verifying";
      const fields = Object.entries(t.inputSchema.properties)
        .map(([k, p]) => `<label><span>${esc(k)}</span><input name="${esc(k)}" placeholder="${esc(p.description ?? (p.format === "email" ? "name@example.com" : ""))}" ${t.inputSchema.required.includes(k) ? "required" : ""}></label>`)
        .join("");
      const history = versions.length > 1 ? versions.slice(1).map((v, i) => versionDiff(versions[i].tool, v.tool)).join("") : "";
      return `<article class="tool ${cur.verified ? "" : "unverified"}">
        <div class="tool-top">
          <span class="badge ${cur.verified ? "ok" : "no"}">${status}</span>
          <span class="muted">v${cur.version} · ${cur.uses} ${cur.uses === 1 ? "use" : "uses"}</span>
        </div>
        <h3 class="mono">${esc(id)}</h3>
        <p>${esc(t.description)}</p>
        <p class="endpoint mono"><b>${esc(t.method)}</b> ${esc(shortUrl(t.urlTemplate))}</p>
        ${history}
        ${cur.verified ? `<form data-tool="${esc(id)}">${fields}<div class="row"><button class="run">Call</button><output class="mono"></output></div></form>` : ""}
      </article>`;
    })
    .join("")}</div>`;
}

// ---------- render loop ----------

const VIEWS = { run: runView, race: raceView, tools: toolsView };

function render() {
  const main = $("#view");
  if (state.view === "tools" && main.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  document.body.dataset.view = state.view;
  main.innerHTML = VIEWS[state.view]();
  $("#rows").innerHTML = state.rows.map(sheetRow).join("");
  $("#sheet-summary").textContent = sheetSummary();
  $("#run-all").disabled = state.batch || !state.rows.some((r) => !r.runId && !r.confirm);
  $("#run-all").textContent = state.batch ? "Running" : "Run all";
  document.querySelectorAll("nav [data-view]").forEach((b) => b.setAttribute("aria-current", b.dataset.view === state.view));
  $("#tool-count").textContent = toolIds().length || "";
  $("#notice").textContent = state.notice ?? "";
}

let queued = false;
const schedule = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    render();
  });
};

setInterval(() => {
  document.querySelectorAll("[data-timer]").forEach((el) => {
    const run = state.runs[el.dataset.timer];
    if (run && isLive(run)) el.textContent = fmtMs(elapsed(run));
  });
}, 100);

// ---------- actions ----------

let rowSeq = 0;
const addRow = (task) => {
  const row = { id: `row${++rowSeq}`, task, runId: null, confirm: null, error: null, queued: false };
  state.rows.push(row);
  return row;
};
const sheetMode = () => document.querySelector('.modes input:checked').value;

async function runRow(row, mode = sheetMode()) {
  state.notice = null;
  row.error = null;
  row.confirm = null;
  row.queued = false;
  try {
    const r = await source.startTask(row.task, mode);
    if (r.path === "confirm") row.confirm = r.toolId;
    else {
      ensureRun(r.runId, { task: row.task, startedAt: Date.now() });
      row.runId = r.runId;
    }
  } catch (e) {
    row.error = e.message;
  }
  schedule();
}

const settled = (row) =>
  new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const run = state.runs[row.runId];
      if (!run || isSettled(run) || Date.now() - started > 120000) resolve();
      else setTimeout(check, 150);
    };
    check();
  });

// One at a time, so a tool compiled by one row is there for the rows after it.
async function runAll() {
  const todo = state.rows.filter((r) => !r.runId && !r.confirm);
  if (!todo.length) return;
  state.batch = true;
  todo.forEach((r) => (r.queued = true));
  for (const row of todo) {
    state.selected = row.id;
    await runRow(row);
    await settled(row);
  }
  state.batch = false;
  schedule();
}

async function race(task) {
  state.notice = null;
  try {
    const r = await source.race(task);
    const now = Date.now();
    ensureRun(r.slowRunId, { task, startedAt: now });
    ensureRun(r.fastRunId, { task, startedAt: now });
    state.race = r;
    state.view = "race";
  } catch (e) {
    state.notice = e.message;
  }
  schedule();
}

function moveSelection(delta) {
  if (!state.rows.length) return;
  const i = state.rows.findIndex((r) => r.id === state.selected);
  const next = Math.min(state.rows.length - 1, Math.max(0, i + delta));
  state.selected = state.rows[i < 0 ? 0 : next].id;
  schedule();
}

function wire() {
  const input = $("#task");
  $("#add").addEventListener("submit", (e) => e.preventDefault());
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const task = input.value.trim();
    if (!task) return;
    const row = addRow(task);
    input.value = "";
    state.selected = row.id;
    if (e.metaKey || e.ctrlKey) runRow(row);
    schedule();
  });
  $("#run-all").addEventListener("click", runAll);
  $("#rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-row]");
    if (!tr) return;
    const row = state.rows.find((r) => r.id === tr.dataset.row);
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "remove") {
      state.rows = state.rows.filter((r) => r !== row);
      if (state.selected === row.id) state.selected = null;
    } else if (act === "race") {
      race(row.task);
      return;
    } else {
      state.selected = row.id;
      if (act === "run") runRow(row);
    }
    schedule();
  });
  document.addEventListener("keydown", (e) => {
    if (state.view !== "run" || e.target.closest("input, textarea, select")) return;
    if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); moveSelection(1); }
    else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); moveSelection(-1); }
    else if (e.key === "Enter") {
      const row = selectedRow();
      if (row && !row.runId && !row.confirm) runRow(row);
    } else if (e.key === "/") { e.preventDefault(); input.focus(); }
  });
  document.querySelector("nav").addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]")?.dataset.view;
    if (!v) return;
    state.view = v;
    if (v === "tools") refreshTools();
    schedule();
  });
  document.querySelector(".logo").addEventListener("click", () => {
    state.view = "run";
    schedule();
  });
  $("#view").addEventListener("click", (e) => {
    const choice = e.target.closest("[data-confirm]")?.dataset.confirm;
    if (choice) runRow(selectedRow(), choice);
  });
  $("#view").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const out = form.querySelector("output");
    out.textContent = "Calling";
    try {
      const r = await source.callTool(form.dataset.tool, Object.fromEntries(new FormData(form)));
      out.textContent = `${r.answer} · ${fmtMs(r.ms)}`;
    } catch (err) {
      out.textContent = err.message;
    }
  });
}

async function refreshTools() {
  for (const row of await source.listTools()) upsertTool(row);
  schedule();
}

source = await pickSource((ev) => {
  apply(ev);
  schedule();
});
document.body.dataset.source = source.kind;
SEED.forEach(addRow);
wire();
refreshTools();
render();
