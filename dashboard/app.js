import { state, apply, ensureRun, upsertTool, phase, elapsed, isLive, toolVersions, toolIds } from "./state.js";
import { pickSource } from "./sources.js";

// USD per million tokens, from the Workers AI pricing page. Check before the demo.
const PRICE = {
  agent: { in: 0.293, out: 2.253 }, // @cf/meta/llama-3.3-70b-instruct-fp8-fast
  router: { in: 0.045, out: 0.384 }, // @cf/meta/llama-3.1-8b-instruct-fp8-fast
};
// Rough tokens per call: an agent step carries the element list, a routing call carries tool descriptions.
const TOKENS = { agent: { in: 2500, out: 60 }, router: { in: 600, out: 40 } };
const cost = (calls, kind) => (calls * (TOKENS[kind].in * PRICE[kind].in + TOKENS[kind].out * PRICE[kind].out)) / 1e6;

const EXAMPLES = [
  "RSVP Amani (amani@example.com) to the ColorStack Social",
  "Track package 1Z999AA10123456784",
  "RSVP Priya (priya@example.com) to the Hackathon Mixer",
  "RSVP Jordan (jordan@example.com) to GSU AI Night",
  "RSVP Sam (sam@example.com) to the Cloudflare Workshop",
];

const PHASES = {
  starting: "Starting",
  browsing: "Slow path, browsing",
  done: "Slow path done",
  learning: "Learning the shape with new inputs",
  compiling: "Compiling",
  verifying: "Verifying",
  verified: "Compiled and verified",
  unverified: "Verification failed",
  healing: "Fast path failed, back to the browser",
  "fast-done": "Fast path",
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

function stats(run) {
  const steps = Object.values(run.steps).filter((s) => (s.pass ?? 1) === 1).length;
  const items = [
    ["Status", `<span class="sans">${PHASES[phase(run)]}</span>`],
    ["Time", `<span data-timer="${run.id}">${fmtMs(elapsed(run))}</span>`],
    ["LLM calls", run.llmCalls],
  ];
  if (!run.fast) items.push(["Steps", `${steps} <span class="dim">of 15 max</span>`]);
  return `<dl class="stats">${items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}

function browserPane(run) {
  if (run.fast) {
    return `<div class="fast-result">
      <p class="dim">Answer from <code>${esc(run.fast.toolId)}</code>, no browser</p>
      <p class="answer">${esc(run.fast.answer)}</p>
      <p>${fmtMs(run.fast.ms)} · ${run.fast.llmCalls} LLM calls to route and fill arguments, 0 for the action</p>
    </div>`;
  }
  const steps = orderedSteps(run);
  const last = steps.at(-1);
  if (!last) {
    return `<div class="browser empty"><p class="dim">${run.fastFailed ? "Opening the browser" : "Waiting for the first step"}</p></div>`;
  }
  return `<div class="browser">
    <div class="urlbar"><span class="mono">${esc(last.url)}</span><span class="dim">Step ${last.n}${last.pass === 2 ? ", second run" : ""}</span></div>
    <img src="${esc(source.shotUrl(last.screenshotKey))}" alt="Browser at step ${last.n}">
  </div>`;
}

function stepList(run) {
  const steps = orderedSteps(run);
  if (!steps.length) return "";
  let pass = 0;
  const rows = steps.map((s) => {
    const head = (s.pass ?? 1) !== pass ? `<li class="group">${(pass = s.pass ?? 1) === 1 ? "First run" : "Second run, new inputs"}</li>` : "";
    return `${head}<li><span class="n mono">${s.n}</span><span>${esc(describeAction(s))}</span><span class="dim mono">${fmtMs(s.ms)}</span></li>`;
  });
  return `<section class="panel"><h3>Steps</h3><ol class="steps">${rows.join("")}</ol></section>`;
}

const PASS_TEXT = ["Fast path", "First run", "Second run"];
const KIND_TEXT = { key: "Key request", prereq: "Prereq", dropped: "Dropped", captured: "" };

function networkPanel(run) {
  const reqs = Object.values(run.requests);
  const body = reqs.length
    ? (() => {
        let pass = -1;
        return reqs
          .map((r) => {
            const head = (r.pass ?? 0) !== pass ? `<li class="group">${PASS_TEXT[(pass = r.pass ?? 0)]}</li>` : "";
            return `${head}<li class="req kind-${r.kind}">
              <span class="mono method">${esc(r.method)}</span>
              <span class="mono path">${esc(shortUrl(r.url))}</span>
              <span class="mono status ${r.status >= 400 ? "bad" : ""}">${r.status}</span>
              ${KIND_TEXT[r.kind] ? `<span class="kind">${KIND_TEXT[r.kind]}</span>` : ""}
              ${r.reason ? `<p class="reason">${esc(r.reason)}</p>` : ""}
            </li>`;
          })
          .join("");
      })()
    : `<li class="dim pad">Requests show up here as the page makes them.</li>`;
  return `<section class="panel"><h3>Network</h3><ul class="network">${body}</ul></section>`;
}

const ROLE_TEXT = { param: "Parameter", constant: "Constant", derived: "From prereq" };

function compileCard(run) {
  const c = run.compile;
  const parts = [];
  if (run.fastFailed) {
    parts.push(`<div class="alert"><p><b>Fast path failed</b> with ${run.fastFailed.status}. Falling back to the browser to recompile.</p>
      <pre class="mono">${esc(run.fastFailed.body)}</pre></div>`);
  }
  if (c?.diff) {
    parts.push(`<table class="diff"><thead><tr><th>Field</th><th>${run.fastFailed ? "Old tool" : "Run 1"}</th><th>${run.fastFailed ? "New run" : "Run 2"}</th><th>Role</th></tr></thead><tbody>
      ${c.diff.map((d) => `<tr class="role-${d.role} ${d.run1 !== d.run2 ? "changed" : ""}"><td class="mono">${esc(d.field)}</td><td class="mono">${esc(d.run1)}</td><td class="mono">${esc(d.run2)}</td><td>${ROLE_TEXT[d.role]}</td></tr>`).join("")}
    </tbody></table>`);
  }
  if (c?.tool) {
    const prev = toolVersions(c.tool.id).filter((t) => t.version < (c.tool.version ?? 1)).at(-1);
    if (prev) parts.push(versionDiff(prev.tool, c.tool));
    parts.push(`<details ${c.checks ? "" : "open"}><summary><code>${esc(c.tool.id)}</code> v${c.tool.version ?? 1}, ${esc(c.tool.description)}</summary><pre class="mono tool-json">${esc(JSON.stringify(c.tool, null, 2))}</pre></details>`);
  }
  if (c?.checks) {
    parts.push(`<ul class="checks">${c.checks.map((k) => `<li class="${k.pass ? "pass" : "fail"}"><span>${k.pass ? "Passed" : "Failed"}</span> ${esc(k.name)} <span class="dim mono">${fmtMs(k.ms)}</span></li>`).join("")}</ul>`);
  }
  if (run.error) parts.push(`<div class="alert"><p><b>Error in ${esc(run.error.stage)}.</b> ${esc(run.error.message)}</p></div>`);
  if (!parts.length) {
    const waiting = run.result ? "Running the task again with different inputs to find the parameters." : "The tool appears here after the run.";
    parts.push(`<p class="dim">${run.fast ? "This run used a compiled tool." : waiting}</p>`);
  }
  return `<section class="panel"><h3>Compile</h3>${parts.join("")}</section>`;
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
    .map((k) => `<p class="mono"><span class="dim">${esc(k)}</span> <del>${esc(fa[k] ?? "none")}</del> <ins>${esc(fb[k] ?? "none")}</ins></p>`)
    .join("")}</div>`;
}

function runView() {
  if (state.confirm) {
    return `<div class="confirm panel"><p>This looks like <code>${esc(state.confirm.toolId)}</code>. Use the compiled tool?</p>
      <div class="row"><button class="primary" data-confirm="fast">Use ${esc(state.confirm.toolId)}</button><button data-confirm="slow">Run in the browser</button></div></div>`;
  }
  const run = state.runs[state.activeRunId];
  if (!run) {
    return `<div class="empty-state"><p>Pick an example or type a task. The first run goes through a real browser, and Shortcut compiles what it saw into a tool.</p></div>`;
  }
  return `<div class="run-head"><p class="task">${esc(run.task)}</p>${stats(run)}</div>
    <div class="grid">
      <div class="col">${browserPane(run)}${stepList(run)}</div>
      <div class="col">${networkPanel(run)}${compileCard(run)}</div>
    </div>`;
}

// ---------- race view ----------

function raceSide(run, label) {
  if (!run) return "";
  const done = run.fast ?? run.result;
  const isFast = label === "Fast path";
  const shot = orderedSteps(run).at(-1);
  const lane = isFast
    ? `<ul class="network">${Object.values(run.requests).map((r) => `<li class="req kind-${r.kind}"><span class="mono method">${esc(r.method)}</span><span class="mono path">${esc(shortUrl(r.url))}</span><span class="mono status">${r.status}</span></li>`).join("")}</ul>`
    : shot
      ? `<img class="thumb" src="${esc(source.shotUrl(shot.screenshotKey))}" alt="">`
      : "";
  return `<section class="lane ${isFast ? "lane-fast" : ""}">
    <h3>${label}</h3>
    <p class="clock mono" data-timer="${run.id}">${fmtMs(elapsed(run))}</p>
    <dl class="stats"><div><dt>LLM calls</dt><dd>${run.llmCalls}</dd></div>
      <div><dt>Est. cost</dt><dd>${fmtUsd(cost(run.llmCalls, isFast ? "router" : "agent"))}</dd></div>
      ${isFast ? "" : `<div><dt>Steps</dt><dd>${Object.keys(run.steps).length}</dd></div>`}</dl>
    ${lane}
    <p class="answer">${done ? esc(done.answer) : `<span class="dim">Running</span>`}</p>
  </section>`;
}

function raceView() {
  if (!state.race) {
    return `<div class="empty-state"><p>Race runs one task on both paths at the same time: the browser agent and the compiled tool. Type a task above and press Race.</p></div>`;
  }
  const slow = state.runs[state.race.slowRunId];
  const fast = state.runs[state.race.fastRunId];
  const both = slow?.result && fast?.fast;
  const verdict = both
    ? `<div class="verdict"><p class="big">${Math.round(slow.result.ms / fast.fast.ms)}× faster</p>
        <p>${fmtMs(slow.result.ms)} and ${slow.result.llmCalls} LLM calls in the browser. ${fmtMs(fast.fast.ms)} and ${fast.fast.llmCalls} calls with the compiled tool, none of them for the action itself.</p></div>`
    : "";
  return `<div class="run-head"><p class="task">${esc(slow?.task)}</p></div>${verdict}<div class="race">${raceSide(slow, "Slow path")}${raceSide(fast, "Fast path")}</div>`;
}

// ---------- tool library ----------

function toolsView() {
  const ids = toolIds();
  if (!ids.length) return `<div class="empty-state"><p>No tools yet. Run a task to compile your first one.</p></div>`;
  return `<div class="tools">${ids
    .map((id) => {
      const versions = toolVersions(id);
      const cur = versions.at(-1);
      const t = cur.tool;
      const failed = cur.checks?.find((c) => !c.pass);
      const status = cur.verified ? "Verified" : cur.checks ? `Not verified, ${failed?.name.toLowerCase()} check failed` : "Verifying";
      const fields = Object.entries(t.inputSchema.properties)
        .map(([k, p]) => `<label>${esc(k)}<input name="${esc(k)}" placeholder="${esc(p.description ?? (p.format === "email" ? "name@example.com" : ""))}" ${t.inputSchema.required.includes(k) ? "required" : ""}></label>`)
        .join("");
      const history = versions.length > 1 ? versions.slice(1).map((v, i) => versionDiff(versions[i].tool, v.tool)).join("") : "";
      return `<article class="tool panel ${cur.verified ? "" : "unverified"}">
        <header><h3 class="mono">${esc(id)}</h3><span class="dim">v${cur.version} · ${cur.uses} ${cur.uses === 1 ? "use" : "uses"}</span></header>
        <p>${esc(t.description)}</p>
        <p class="dim mono">${esc(t.method)} ${esc(shortUrl(t.urlTemplate))}</p>
        <p class="tool-status">${status} · ${t.inferred === "two-run" ? "parameters from two runs" : "parameters from one run"}</p>
        ${history}
        ${cur.verified ? `<form data-tool="${esc(id)}">${fields}<div class="row"><button class="primary">Call</button><output class="mono"></output></div></form>` : ""}
      </article>`;
    })
    .join("")}</div>`;
}

// ---------- render loop ----------

const VIEWS = { run: runView, race: raceView, tools: toolsView };

function render() {
  const main = $("#view");
  if (state.view === "tools" && main.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  main.innerHTML = VIEWS[state.view]();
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

async function runTask(task, mode) {
  state.notice = null;
  state.confirm = null;
  try {
    const r = await source.startTask(task, mode);
    if (r.path === "confirm") {
      state.confirm = { task, toolId: r.toolId };
    } else {
      ensureRun(r.runId, { task, startedAt: Date.now() });
      state.activeRunId = r.runId;
    }
    state.view = "run";
  } catch (e) {
    state.notice = e.message;
  }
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

function wire() {
  const input = $("#task");
  $("#examples").innerHTML = EXAMPLES.map((e) => `<button type="button" class="chip">${esc(e)}</button>`).join("");
  $("#examples").addEventListener("click", (e) => {
    if (e.target.matches(".chip")) input.value = e.target.textContent;
  });
  $("#taskbar").addEventListener("submit", (e) => {
    e.preventDefault();
    const task = input.value.trim();
    if (!task) return;
    const mode = new FormData(e.target).get("mode");
    if (e.submitter?.value === "race") race(task);
    else runTask(task, mode);
  });
  document.querySelector("nav").addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]")?.dataset.view;
    if (!v) return;
    state.view = v;
    if (v === "tools") refreshTools();
    schedule();
  });
  $("#view").addEventListener("click", (e) => {
    const choice = e.target.closest("[data-confirm]")?.dataset.confirm;
    if (choice) runTask(state.confirm.task, choice);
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
wire();
refreshTools();
render();
