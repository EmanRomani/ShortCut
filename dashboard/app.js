import { state, apply, ensureRun, upsertTool, phase, elapsed, isLive, isSettled, toolVersions, toolIds, latestVersion } from "./state.js";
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

const RACE = "race";
const selectedRow = () => state.rows.find((r) => r.id === state.selected);

function argFields(toolId, names) {
  const props = latestVersion(toolId)?.tool.inputSchema?.properties ?? {};
  return names.map((name) => {
    const ex = props[name]?.examples?.filter((v) => typeof v === "string") ?? [];
    const hint = ex.length ? `e.g. ${ex.join(", ")}` : props[name]?.description ?? "";
    return `<label><span class="mono">${esc(name)}</span><input name="${esc(name)}" placeholder="${esc(hint)}" autocomplete="off" spellcheck="false"></label>`;
  }).join("");
}

function runView() {
  const row = selectedRow();
  if (!row) return "";
  if (row.confirm) {
    const missing = row.missing ?? [];
    const fields = argFields(row.confirm, missing);
    return `<section class="confirm">
      <p class="eyebrow">Found a match</p>
      <h2>This looks like <code>${esc(row.confirm)}</code>. Use the compiled tool?</h2>
      <p class="muted">${esc(row.task)}</p>
      ${missing.length ? `<form class="confirm-args" data-confirm-args><p>The task doesn't say ${missing.length === 1 ? "this one" : "these"}, so fill ${missing.length === 1 ? "it" : "them"} in:</p>${fields}</form>` : ""}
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
  if (run.fastFailed) return "Browser, healed";
  if (run.path === "fast") return `<span class="path-tool">Tool</span>`;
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

// The race view is a fixed skeleton per race. paintRace() fills it in place, from events and from the clock tick,
// so the runners, bars and feed can animate instead of being rebuilt on every event.
const EXPECTED_STEPS = 8;
const seenAt = new Map();
const seen = (key) => {
  if (!seenAt.has(key)) seenAt.set(key, Date.now());
  return seenAt.get(key);
};

function raceView() {
  const { slowRunId, fastRunId } = state.race;
  const lane = (kind, name) => `<div class="track-row ${kind}" id="track-${kind}">
      <span class="track-name">${name}</span>
      <div class="track-line"><b class="track-fill"></b><i class="runner"></i><span class="finish"></span></div>
      <span class="track-time mono"></span>
    </div>`;
  return `<div class="race-view" data-race-key="${slowRunId}:${fastRunId}">
    <header class="race-head">
      <div><p class="status live" id="race-status">Racing</p><h2 class="task">${esc(state.runs[slowRunId]?.task)}</h2></div>
      <button type="button" class="ghost" id="race-again" data-rerace hidden>Race again</button>
    </header>
    <div class="track">${lane("fast", "Compiled tool")}${lane("slow", "Browser agent")}</div>
    <div class="race-verdict" id="race-verdict" hidden></div>
    <div class="lanes">
      <section class="rlane fast">
        <header class="rlane-head"><h3>Compiled tool</h3><p id="fast-sub">Matching the task to a tool</p></header>
        <ol class="waterfall" id="waterfall"><li class="empty"><span class="spinner"></span>Matching a tool</li></ol>
        <div class="rresult" id="result-fast" hidden></div>
      </section>
      <section class="rlane slow">
        <header class="rlane-head"><h3>Browser agent</h3><p id="slow-sub">Opening the site</p></header>
        <div class="rframe">
          <div class="rframe-bar"><i></i><i></i><i></i><span class="mono" id="frame-url"></span></div>
          <div class="rframe-view" id="frame-view"><span class="spinner"></span></div>
        </div>
        <ol class="rfeed" id="feed-slow"></ol>
        <p class="ranswer" id="answer-slow"></p>
      </section>
    </div>
  </div>`;
}

const calls = (n) => `${n} model ${n === 1 ? "call" : "calls"}`;

// How far along the track a run is, 0 to 1. The browser creeps between steps so the runner never sits still.
function progress(run, isFast) {
  if (isFast) return run.fast ? 1 : Math.min(0.85, Object.keys(run.requests).length * 0.35);
  if (run.result) return 1;
  const steps = orderedSteps(run).filter((s) => (s.pass ?? 1) === 1);
  if (!steps.length) return 0.02;
  const last = steps.at(-1);
  const creep = Math.min(0.85, (Date.now() - seen(`${run.id}:step:${last.n}`)) / 4000);
  return Math.min(0.95, (steps.length - 1 + creep) / EXPECTED_STEPS);
}

function paintTrack(kind, run, isFast) {
  const row = $(`#track-${kind}`);
  const done = isFast ? run.fast : run.result;
  row.style.setProperty("--p", progress(run, isFast).toFixed(4));
  row.classList.toggle("done", !!done);
  row.querySelector(".track-time").textContent = fmtMs(elapsed(run));
}

function appendKeyed(list, key, html) {
  if (list.querySelector(`[data-k="${key}"]`)) return false;
  list.querySelector(".empty")?.remove();
  list.insertAdjacentHTML("beforeend", html.replace("<li", `<li data-k="${key}"`));
  return true;
}

function paintSlow(run) {
  const done = run.result;
  const steps = orderedSteps(run).filter((s) => (s.pass ?? 1) === 1);
  if (steps.length) $("#slow-sub").textContent = `${done ? "Done in" : "Step"} ${steps.length}${done ? " steps" : ""}, ${calls(run.llmCalls)}, ${fmtUsd(cost(run.llmCalls, "agent"))}`;
  const last = steps.at(-1);
  if (last) {
    $("#frame-url").textContent = shortUrl(last.url ?? "");
    const view = $("#frame-view");
    const src = source.shotUrl(last.screenshotKey);
    if (view.dataset.src !== src) {
      view.dataset.src = src;
      view.innerHTML = `<img src="${esc(src)}" alt="">`;
    }
  }
  const feed = $("#feed-slow");
  let added = false;
  for (const s of steps) {
    added = appendKeyed(feed, `${s.n}`, `<li><span class="n mono">${s.n}</span><span class="what">${esc(describeAction(s))}</span></li>`) || added;
  }
  feed.querySelectorAll("li").forEach((li, i, all) => li.classList.toggle("now", !done && i === all.length - 1));
  if (added) feed.scrollTop = feed.scrollHeight;
  $("#answer-slow").innerHTML = done ? `<span class="faint">Answer</span> ${esc(done.answer)}` : "";
}

function paintFast(run, slow) {
  const done = run.fast;
  if (done) $("#fast-sub").innerHTML = `Called <code>${esc(done.toolId)}</code>, ${calls(run.llmCalls)}, ${fmtUsd(cost(run.llmCalls, "router"))}`;

  // Each request's bar runs from the previous arrival to its own, on a scale of the tool's whole run.
  const list = $("#waterfall");
  const reqs = Object.values(run.requests);
  const total = done ? done.ms : Math.max(400, elapsed(run));
  let prev = 0;
  reqs.forEach((r, i) => {
    const at = Math.min(total, seen(`${run.id}:req:${r.id}`) - run.startedAt);
    const from = Math.min(prev, at);
    prev = at;
    const tag = r.kind === "key" ? "Key request" : r.kind === "prereq" ? "Prereq" : r.status;
    appendKeyed(list, r.id, `<li class="wf kind-${r.kind}" style="--from:${((from / total) * 100).toFixed(1)}%;--w:${Math.max(6, ((at - from) / total) * 100).toFixed(1)}%;--i:${i}">
      <span class="method mono">${esc(r.method)}</span><span class="path mono">${esc(shortUrl(r.url))}</span><span class="tag">${tag}</span>
      <span class="wf-track"><b></b></span></li>`);
  });

  const box = $("#result-fast");
  box.hidden = !done;
  if (!done) return;
  const behind = slow.result ? null : orderedSteps(slow).filter((s) => (s.pass ?? 1) === 1).length;
  const lead = elapsed(slow) - done.ms;
  if (!box.dataset.ready) {
    box.dataset.ready = "1";
    box.innerHTML = `<p class="eyebrow">Answer</p><p class="answer">${esc(done.answer)}</p><p class="lead" id="lead"></p>`;
  }
  $("#lead").innerHTML = behind != null
    ? `Done. The browser is still on step ${Math.max(1, behind)}, <span class="mono">${fmtMs(lead)}</span> behind.`
    : `Finished <span class="mono">${fmtMs(lead)}</span> before the browser.`;
}

function compareRow(label, slowV, fastV, fmt) {
  const max = Math.max(slowV, fastV) || 1;
  const w = (v) => `${Math.max(1.2, (v / max) * 100).toFixed(1)}%`;
  return `<div class="cmp">
    <span class="cmp-label">${label}</span>
    <div class="cmp-bars"><span class="bar slow" style="--w:${w(slowV)}"></span><span class="bar fast" style="--w:${w(fastV)}"></span></div>
    <span class="cmp-vals mono"><span>${fmt(slowV)}</span><span class="fast">${fmt(fastV)}</span></span>
  </div>`;
}

function paintRace() {
  const root = document.querySelector(".race-view");
  if (!root) return;
  const slow = state.runs[state.race.slowRunId];
  const fast = state.runs[state.race.fastRunId];
  if (!slow || !fast) return;
  paintTrack("slow", slow, false);
  paintTrack("fast", fast, true);
  paintSlow(slow);
  paintFast(fast, slow);

  const both = slow.result && fast.fast;
  root.classList.toggle("finished", !!both);
  const status = $("#race-status");
  status.textContent = both ? "Finished" : fast.fast ? "Compiled tool finished, browser still going" : "Racing";
  status.classList.toggle("live", !both);
  $("#race-again").hidden = !both;
  const verdict = $("#race-verdict");
  if (both && verdict.hidden) {
    verdict.hidden = false;
    verdict.innerHTML = `<p class="big">${Math.round(slow.result.ms / fast.fast.ms)}× faster</p>
      <div class="compare">
        ${compareRow("Time", slow.result.ms, fast.fast.ms, fmtMs)}
        ${compareRow("Model calls", slow.result.llmCalls, fast.fast.llmCalls, String)}
        ${compareRow("Est. cost", cost(slow.result.llmCalls, "agent"), cost(fast.fast.llmCalls, "router"), fmtUsd)}
      </div>`;
  }
}

// ---------- tool library ----------

const SEND = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8h10M8.5 4l4 4-4 4"/></svg>`;
const CHECKS = { Replay: "Sent the recorded request again", "New input": "Called it with inputs the browser never typed" };

function toolStatus(cur) {
  if (cur.verified) return ["ok", "Verified"];
  if (cur.checks) return ["bad", "Failed checks"];
  return ["busy", "Verifying"];
}

const pathOf = (url) => url.replace(/^https?:\/\/[^/]+/, "") || "/";

// The request a call sends, with the typed inputs filled in where the templates ask for them.
function requestPreview(t, args) {
  const extracted = new Set((t.prereqs ?? []).flatMap((p) => Object.keys(p.extract ?? {})));
  const fill = (text) =>
    esc(text).replace(/\{\{(\w+)\}\}/g, (_, k) =>
      args[k] ? `<span class="v">${esc(args[k])}</span>` : `<span class="${extracted.has(k) ? "x" : "hole"}">{{${k}}}</span>`);
  const lines = [];
  for (const p of t.prereqs ?? []) {
    lines.push(`<span class="c"># first, to get ${esc(Object.keys(p.extract ?? {}).join(", ") || "a token")}</span>`);
    lines.push(`<span class="m">${esc(p.method)}</span> ${fill(pathOf(p.url))}`, "");
  }
  lines.push(`<span class="m">${esc(t.method)}</span> ${fill(pathOf(t.urlTemplate))}`);
  lines.push(`<span class="k">host:</span> ${esc(t.domain ?? "")}`);
  for (const [k, v] of Object.entries(t.headersTemplate ?? {})) lines.push(`<span class="k">${esc(k)}:</span> ${fill(String(v))}`);
  const body = Object.entries(t.bodyTemplate ?? {});
  if (body.length) {
    lines.push("", "{");
    body.forEach(([k, v], i) => lines.push(`  <span class="k">"${esc(k)}"</span>: "${fill(String(v))}"${i < body.length - 1 ? "," : ""}`));
    lines.push("}");
  }
  return lines.join("\n");
}

// The path a call takes, as a row of chips: inputs, any prereq, the key request, the answer.
function callFlow(t) {
  const inputs = Object.keys(t.inputSchema.properties);
  const chips = [
    `<li><span class="flow-k">Inputs</span><span class="mono">${esc(inputs.join(", "))}</span></li>`,
    ...(t.prereqs ?? []).map((p) => `<li><span class="flow-k">Prereq</span><span class="mono">${esc(p.method)} ${esc(pathOf(p.url))}</span></li>`),
    `<li class="key"><span class="flow-k">Key request</span><span class="mono">${esc(t.method)} ${esc(pathOf(t.urlTemplate).split("?")[0])}</span></li>`,
    `<li><span class="flow-k">Answer</span><span class="mono">${esc(t.outputPath ?? "response")}</span></li>`,
  ];
  return `<ol class="flow">${chips.join("")}</ol>`;
}

function toolDetail(id) {
  const versions = toolVersions(id);
  const cur = versions.at(-1);
  const t = cur.tool;
  const [cls, label] = toolStatus(cur);
  const args = state.toolArgs[id] ?? {};
  const call = state.toolCalls[id];
  const fields = Object.entries(t.inputSchema.properties)
    .map(([k, p]) => `<label><span>${esc(k)}${t.inputSchema.required.includes(k) ? "" : ' <i class="faint">optional</i>'}</span>
      <input name="${esc(k)}" value="${esc(args[k] ?? "")}" placeholder="${esc(p.description ?? (p.format === "email" ? "name@example.com" : ""))}" autocomplete="off" ${t.inputSchema.required.includes(k) ? "required" : ""} ${cur.verified ? "" : "disabled"}></label>`)
    .join("");
  const response = !call
    ? `<p class="resp-empty">Call it to see the answer here. No browser opens and no model runs.</p>`
    : call.status === "calling"
      ? `<p class="resp-empty"><span class="spinner"></span>Calling ${esc(t.domain)}</p>`
      : call.status === "error"
        ? `<p class="resp-error">${esc(call.error)}</p>`
        : `<p class="resp-answer">${esc(call.answer)}</p><p class="resp-meta"><span class="mono">${fmtMs(call.ms)}</span>, no browser, no model calls</p>`;
  const checks = cur.checks
    ? `<ul class="checks">${cur.checks.map((c) => `<li class="${c.pass ? "pass" : "fail"}"><span class="tick"></span><span><b>${esc(c.name)}</b>${CHECKS[c.name] ? ` <span class="faint">${esc(CHECKS[c.name])}</span>` : ""}</span><span class="mono">${c.ms != null ? fmtMs(c.ms) : ""}</span></li>`).join("")}</ul>`
    : `<p class="faint">Running its checks</p>`;
  const history = versions
    .map((v, i) => `<li class="${v === cur ? "now" : ""}"><span class="ver mono">v${v.version}</span><div><p>${i === 0 ? "Compiled from a browser run" : "Recompiled after the site changed"}</p>${i > 0 ? versionDiff(versions[i - 1].tool, v.tool) : ""}</div></li>`)
    .reverse()
    .join("");
  return `<article class="tool-detail" data-tool-id="${esc(id)}">
    <header class="td-head">
      <div>
        <h2 class="mono">${esc(id)}</h2>
        <p>${esc(t.description)}</p>
      </div>
      <dl class="td-meta">
        <div><dt>Status</dt><dd><span class="status-text ${cls}">${label}</span></dd></div>
        <div><dt>Version</dt><dd>v${cur.version}</dd></div>
        <div><dt>Calls</dt><dd>${cur.uses}</dd></div>
        <div><dt>Site</dt><dd class="mono">${esc(t.domain ?? "")}</dd></div>
      </dl>
    </header>
    ${callFlow(t)}
    <section class="td-try">
      <form data-tool="${esc(id)}" class="td-form">
        <h3>Try it</h3>
        ${fields}
        <button class="run call-btn" ${cur.verified && call?.status !== "calling" ? "" : "disabled"}>${call?.status === "calling" ? `<span class="spinner"></span>Calling` : `${SEND}Call ${esc(id)}`}</button>
        ${cur.verified ? "" : `<p class="faint">It failed verification, so it can't be called.</p>`}
      </form>
      <div class="td-io">
        <div class="td-req"><p class="td-label">Request</p><pre class="mono" id="req-preview">${requestPreview(t, args)}</pre></div>
        <div class="td-resp ${call?.status ?? ""}"><p class="td-label">Response</p>${response}</div>
      </div>
    </section>
    <section class="td-cols">
      <div><h3>Checks</h3>${checks}</div>
      <div><h3>History</h3><ol class="history">${history}</ol></div>
    </section>
  </article>`;
}

function toolsView() {
  const ids = toolIds();
  if (!ids.length) {
    return `<div class="blankslate"><h2>No tools yet</h2><p>Run a task in the sheet. The first run on a site goes through the browser and compiles a tool you can call from here.</p><button class="ghost" data-go="sheet-home">Go to tasks</button></div>`;
  }
  const sel = ids.includes(state.tool) ? state.tool : ids[0];
  const verified = ids.filter((id) => latestVersion(id).verified).length;
  const list = ids
    .map((id) => {
      const cur = latestVersion(id);
      const [cls, label] = toolStatus(cur);
      return `<li><button type="button" data-pick-tool="${esc(id)}" aria-current="${id === sel}">
        <span class="tl-top"><span class="mono">${esc(id)}</span><span class="method-chip ${esc(cur.tool.method)}">${esc(cur.tool.method)}</span></span>
        <span class="tl-meta"><span class="status-text ${cls}">${label}</span><span>v${cur.version}, ${cur.uses} ${cur.uses === 1 ? "call" : "calls"}</span></span>
      </button></li>`;
    })
    .join("");
  return `<div class="tools-page">
    <header class="tools-head">
      <h1>Tools</h1>
      <p>${verified} of ${ids.length} ${ids.length === 1 ? "tool" : "tools"} verified. Each one is a typed API compiled from a browser run.</p>
    </header>
    <div class="tools-grid">
      <nav class="tool-list" aria-label="Tools"><ul>${list}</ul></nav>
      ${toolDetail(sel)}
    </div>
  </div>`;
}

// ---------- home ----------

const ART = {
  tasks: `<svg viewBox="0 0 300 180" aria-hidden="true">
    <rect x="40" y="26" width="220" height="40" rx="20" fill="#fff" stroke="#f6c9a5" stroke-dasharray="4 4"/>
    <circle cx="62" cy="46" r="8" fill="#fbd9bb"/><rect x="80" y="41" width="96" height="10" rx="5" fill="#fbe3cf"/><rect x="186" y="41" width="40" height="10" rx="5" fill="#ececea"/>
    <rect x="28" y="86" width="244" height="110" rx="14" fill="#fff" stroke="#e4e4e0"/>
    <g class="art-rows">
      <rect x="48" y="104" width="120" height="8" rx="4" fill="#ececea"/><rect x="186" y="102" width="66" height="12" rx="3" fill="#d3d3ce"/>
      <rect x="48" y="128" width="100" height="8" rx="4" fill="#ececea"/><rect x="186" y="128" width="12" height="8" rx="2" fill="#f38020"/>
      <rect x="48" y="150" width="112" height="8" rx="4" fill="#ececea"/><rect x="186" y="150" width="12" height="8" rx="2" fill="#f38020"/>
    </g>
  </svg>`,
  race: `<svg viewBox="0 0 300 180" aria-hidden="true">
    <line x1="232" y1="30" x2="232" y2="150" stroke="#d3d3ce" stroke-dasharray="4 4"/>
    <rect x="40" y="52" width="220" height="30" rx="15" fill="#fff" stroke="#e4e4e0"/>
    <rect class="lane-slow" x="52" y="62" width="120" height="10" rx="5" fill="#d3d3ce"/>
    <rect x="40" y="98" width="220" height="30" rx="15" fill="#fff" stroke="#f6c9a5"/>
    <rect class="lane-fast" x="52" y="108" width="180" height="10" rx="5" fill="#f38020"/>
    <circle cx="232" cy="113" r="11" fill="#f38020"/><path d="M227 113l3.5 3.5 6-7" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`,
  tools: `<svg viewBox="0 0 300 180" aria-hidden="true">
    <rect x="96" y="-10" width="108" height="22" rx="8" fill="none" stroke="#dcdcd7" stroke-dasharray="4 4"/>
    <rect x="96" y="168" width="108" height="30" rx="8" fill="none" stroke="#dcdcd7" stroke-dasharray="4 4"/>
    <rect x="-12" y="52" width="26" height="76" rx="8" fill="none" stroke="#dcdcd7" stroke-dasharray="4 4"/>
    <rect x="286" y="52" width="26" height="76" rx="8" fill="none" stroke="#dcdcd7" stroke-dasharray="4 4"/>
    <rect x="44" y="32" width="212" height="118" rx="12" fill="#fff" stroke="#e4e4e0"/>
    <line x1="44" y1="54" x2="256" y2="54" stroke="#ececea"/>
    <circle cx="58" cy="43" r="3" fill="#dcdcd7"/><circle cx="68" cy="43" r="3" fill="#dcdcd7"/><circle cx="78" cy="43" r="3" fill="#dcdcd7"/>
    <rect x="76" y="78" width="148" height="30" rx="8" fill="#fdf1e6"/>
    <text x="90" y="98" font-family="IBM Plex Mono, monospace" font-size="12" fill="#f38020" font-weight="500">POST</text>
    <text x="128" y="98" font-family="IBM Plex Mono, monospace" font-size="12" fill="#1a1a1a">/api/rsvp</text>
    <rect x="96" y="120" width="54" height="7" rx="3.5" fill="#ececea"/><rect x="156" y="120" width="48" height="7" rx="3.5" fill="#ececea"/>
  </svg>`,
};

// The logo mark, lying on the tools card. It sleeps while nothing runs and watches while something does.
function buddy() {
  const awake = Object.values(state.runs).some(isLive);
  return `<div class="buddy ${awake ? "awake" : ""}" aria-hidden="true">
    <svg viewBox="0 0 80 54" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <g class="body">
        <rect x="4" y="10" width="66" height="36" rx="9" fill="#fff" stroke="#f5c49c" stroke-width="1.5"/>
        <path d="M4.75 20H69.25" stroke="#fbe3cf" stroke-width="1.5"/>
        <circle class="led" cx="11.5" cy="15" r="1.7"/><circle cx="17" cy="15" r="1.7" fill="#dcdcd6"/><circle cx="22.5" cy="15" r="1.7" fill="#dcdcd6"/>
        <g class="shut" stroke="#1a1a1a" stroke-width="1.6"><path d="M24 30.5q2.5 2.6 5 0"/><path d="M40 30.5q2.5 2.6 5 0"/></g>
        <g class="open" fill="#1a1a1a"><circle cx="26.5" cy="31" r="1.9"/><circle cx="42.5" cy="31" r="1.9"/></g>
        <g fill="#fbe1cc"><ellipse cx="21" cy="36.5" rx="3" ry="1.7"/><ellipse cx="48" cy="36.5" rx="3" ry="1.7"/></g>
      </g>
      <g fill="#fff" stroke="#f5c49c" stroke-width="1.5"><path d="M20 44.5c0 3.3 2.3 5.3 5 5.3s5-2 5-5.3"/><path d="M39 44.5c0 3.3 2.3 5.3 5 5.3s5-2 5-5.3"/></g>
    </svg>
    <span class="zz"><i>z</i><i>z</i><i>z</i></span>
  </div>`;
}

function homeView() {
  const n = toolIds().length;
  return `<section class="home">
    <h1>Start something</h1>
    <div class="choices">
      <article class="choice">
        <button class="art" data-go="sheet" tabindex="-1" aria-hidden="true">${ART.tasks}</button>
        <h2>Run tasks</h2>
        <p>Add tasks in plain English. The first one on each site runs in a real browser and becomes a tool. The rest are direct calls.</p>
        <button class="ghost" data-go="sheet">Add a task</button>
      </article>
      <article class="choice">
        <div class="art">${ART.race}</div>
        <h2>Race both paths</h2>
        <p>Start the browser agent and the compiled tool on the same task at the same moment, each with its own clock.</p>
        <form class="race-form" data-race><input name="task" placeholder="Type a task to race" autocomplete="off" value="${esc(state.racePending?.task ?? "")}">${state.racePending ? `<div class="confirm-args"><p>The task doesn't say ${state.racePending.missing.length === 1 ? "this one" : "these"}, so fill ${state.racePending.missing.length === 1 ? "it" : "them"} in for <code>${esc(state.racePending.toolId)}</code>:</p>${argFields(state.racePending.toolId, state.racePending.missing)}<button class="run">Race</button></div>` : ""}</form>
      </article>
      <article class="choice">
        ${buddy()}
        <button class="art" data-go="tools" tabindex="-1" aria-hidden="true">${ART.tools}</button>
        <h2>Call a compiled tool</h2>
        <p>Every verified tool is a typed API. Fill in its inputs and call it directly, with no browser and no model in the loop.</p>
        <button class="ghost" data-go="tools">${n ? `Browse ${n} ${n === 1 ? "tool" : "tools"}` : "Browse tools"}</button>
      </article>
    </div>
  </section>`;
}

// ---------- render loop ----------

// Home is the task sheet and the three ways in; the selected run opens in the side panel.
const VIEWS = { home: () => "", tools: toolsView };

function inspectorView() {
  if (state.selected === RACE) {
    return `<div class="insp-bar">
    <span>Race</span>
    <span class="insp-keys"><kbd>Esc</kbd> to close</span>
    <button type="button" class="insp-close" data-close aria-label="Close the race">×</button>
  </div>
  <div class="insp-body">${raceView()}</div>`;
  }
  const i = state.rows.findIndex((r) => r.id === state.selected);
  return `<div class="insp-bar">
    <span>Task ${i + 1} of ${state.rows.length}</span>
    <span class="insp-keys"><kbd>J</kbd> <kbd>K</kbd> to move, <kbd>Esc</kbd> to close</span>
    <button type="button" class="insp-close" data-close aria-label="Close the run panel">×</button>
  </div>
  <div class="insp-body">${runView()}</div>`;
}
const CRUMB = { tools: "Tools" };

const PLAY = `<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3 1.8v8.4c0 .5.5.8.9.5l6.4-4.2a.6.6 0 000-1L3.9 1.3c-.4-.3-.9 0-.9.5z" fill="currentColor"/></svg>`;

// Slides the mode pill under the checked option.
function placeModePill() {
  const label = document.querySelector(".modes label:has(input:checked)");
  const modes = label.parentElement;
  modes.style.setProperty("--x", `${label.offsetLeft}px`);
  modes.style.setProperty("--w", `${label.offsetWidth}px`);
}

function render() {
  const main = $("#view");
  // Don't rebuild a view out from under someone typing in it.
  if (state.view === "tools" && main.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  document.body.dataset.view = state.view;
  const home = $("#home");
  const homeHtml = state.view === "home" ? homeView() : "";
  // Only swap the markup when it changed, so hover states and the buddy's animations don't restart on every event.
  if (home.dataset.html !== homeHtml && (state.view !== "home" || !home.contains(document.activeElement))) {
    home.innerHTML = homeHtml;
    home.dataset.html = homeHtml;
  }
  const viewHtml = VIEWS[state.view]();
  if (main.dataset.html !== viewHtml) {
    main.innerHTML = viewHtml;
    main.dataset.html = viewHtml;
  }
  const racing = state.selected === RACE && !!state.race;
  const inspecting = state.view === "home" && (racing || !!selectedRow());
  document.body.classList.toggle("inspecting", inspecting);
  const panel = $("#inspector");
  const panelHtml = inspecting ? inspectorView() : "";
  if (panel.dataset.html !== panelHtml) {
    panel.innerHTML = panelHtml;
    panel.dataset.html = panelHtml;
  }
  if (inspecting && racing) paintRace();
  $("#rows").innerHTML = state.rows.map(sheetRow).join("");
  $("#sheet-summary").textContent = sheetSummary();
  $("#run-all").disabled = state.batch || !state.rows.some((r) => !r.runId && !r.confirm);
  const runLabel = state.batch ? `<span class="spinner"></span>Running` : `${PLAY}Run all`;
  if ($("#run-all").dataset.html !== runLabel) $("#run-all").innerHTML = $("#run-all").dataset.html = runLabel;
  $("#crumb").textContent = CRUMB[state.view] ?? "";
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
  if (state.selected === RACE) paintRace();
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

async function runRow(row, mode = sheetMode(), pick) {
  state.notice = null;
  row.error = null;
  row.confirm = null;
  row.queued = false;
  try {
    const r = await source.startTask(row.task, mode, pick);
    if (r.path === "confirm") Object.assign(row, { confirm: r.toolId, args: r.args ?? {}, missing: [...(r.missing ?? []), ...(r.invalid ?? [])] });
    else {
      ensureRun(r.runId, { task: row.task, startedAt: Date.now(), path: r.path });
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

async function race(task, pick) {
  state.notice = null;
  try {
    const r = await source.race(task, pick);
    state.racePending = null;
    const now = Date.now();
    ensureRun(r.slowRunId, { task, startedAt: now });
    ensureRun(r.fastRunId, { task, startedAt: now });
    state.race = r;
    state.view = "home";
    state.selected = RACE;
  } catch (e) {
    const b = e.body;
    const missing = [...(b?.missing ?? []), ...(b?.invalid ?? []).map((m) => m.split(":")[0])];
    if (b?.toolId && missing.length) {
      state.racePending = { task, toolId: b.toolId, args: b.args ?? {}, missing };
      schedule();
      requestAnimationFrame(() => document.querySelector(`.race-form [name="${missing[0]}"]`)?.focus());
      return;
    }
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
    } else if (!act && state.selected === row.id) {
      state.selected = null;
    } else {
      state.selected = row.id;
      if (act === "run") runRow(row);
    }
    schedule();
  });
  document.addEventListener("keydown", (e) => {
    if (state.view !== "home" || e.target.closest("input, textarea, select, dialog")) return;
    if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); moveSelection(1); }
    else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); moveSelection(-1); }
    else if (e.key === "Enter") {
      const row = selectedRow();
      if (row && !row.runId && !row.confirm) runRow(row);
    } else if (e.key === "/") { e.preventDefault(); input.focus(); }
    else if (e.key === "Escape" && state.selected) { state.selected = null; schedule(); }
  });
  const logo = document.querySelector(".logo");
  const goHome = () => {
    state.view = "home";
    schedule();
  };
  logo.addEventListener("click", goHome);
  logo.addEventListener("keydown", (e) => e.key === "Enter" && goHome());
  const onClick = (e) => {
    const go = e.target.closest("[data-go]")?.dataset.go;
    if (go === "sheet-home") {
      state.view = "home";
      schedule();
      return;
    }
    if (go === "sheet") {
      $("#sheet").scrollIntoView({ behavior: "smooth", block: "start" });
      input.focus({ preventScroll: true });
      return;
    }
    if (go) {
      state.view = go;
      if (go === "tools") refreshTools();
      schedule();
      return;
    }
    const pick = e.target.closest("[data-pick-tool]")?.dataset.pickTool;
    if (pick) {
      state.tool = pick;
      schedule();
      return;
    }
    if (e.target.closest("[data-rerace]")) {
      race(state.runs[state.race.slowRunId].task);
      return;
    }
    const choice = e.target.closest("[data-confirm]")?.dataset.confirm;
    if (choice === "fast") {
      const row = selectedRow();
      const inputs = [...document.querySelectorAll("[data-confirm-args] input")];
      const empty = inputs.find((i) => !i.value.trim());
      if (empty) return empty.focus();
      const args = { ...row.args, ...Object.fromEntries(inputs.map((i) => [i.name, i.value.trim()])) };
      runRow(row, "fast", { toolId: row.confirm, args });
    } else if (choice) runRow(selectedRow(), choice);
    if (e.target.closest("[data-close]")) {
      state.selected = null;
      schedule();
    }
  };
  const onSubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.matches("[data-race]")) {
      const task = new FormData(form).get("task").trim();
      if (!task) return;
      const pending = state.racePending?.task === task ? state.racePending : null;
      if (!pending) {
        state.racePending = null;
        document.activeElement.blur();
        race(task);
        return;
      }
      const args = { ...pending.args };
      for (const name of pending.missing) {
        const input = form.querySelector(`[name="${name}"]`);
        if (!input.value.trim()) return input.focus();
        args[name] = input.value.trim();
      }
      document.activeElement.blur();
      race(task, { toolId: pending.toolId, args });
      return;
    }
    const id = form.dataset.tool;
    document.activeElement.blur();
    state.toolCalls[id] = { status: "calling" };
    schedule();
    try {
      const r = await source.callTool(id, Object.fromEntries(new FormData(form)));
      state.toolCalls[id] = { status: "done", answer: r.answer, ms: r.ms };
      latestVersion(id).uses += 1;
    } catch (err) {
      state.toolCalls[id] = { status: "error", error: err.message };
    }
    schedule();
  };
  $("#view").addEventListener("input", (e) => {
    const form = e.target.closest("form[data-tool]");
    if (!form) return;
    const id = form.dataset.tool;
    state.toolArgs[id] = Object.fromEntries(new FormData(form));
    $("#req-preview").innerHTML = requestPreview(latestVersion(id).tool, state.toolArgs[id]);
  });
  for (const el of [$("#home"), $("#view"), $("#inspector")]) {
    el.addEventListener("click", onClick);
    el.addEventListener("submit", onSubmit);
  }
}

// The side panel's width is dragged on the splitter and remembered between visits.
function wireSplitter() {
  const ws = $("#workspace");
  const bar = $("#splitter");
  const MIN = 380;
  const clamp = (w) => Math.round(Math.max(MIN, Math.min(ws.clientWidth - 460, w)));
  const set = (w) => {
    const v = clamp(w);
    ws.style.setProperty("--insp-w", `${v}px`);
    bar.setAttribute("aria-valuenow", v);
    localStorage.setItem("shortcut-inspector-width", v);
  };
  const saved = Number(localStorage.getItem("shortcut-inspector-width"));
  ws.style.setProperty("--insp-w", `${saved ? clamp(saved) : clamp(ws.clientWidth * 0.46)}px`);
  bar.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const right = ws.getBoundingClientRect().right;
    const move = (ev) => set(right - ev.clientX - 8);
    const up = () => {
      bar.removeEventListener("pointermove", move);
      document.body.classList.remove("resizing");
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up, { once: true });
  });
  bar.addEventListener("dblclick", () => set(ws.clientWidth * 0.46));
  bar.addEventListener("keydown", (e) => {
    const now = $("#inspector").getBoundingClientRect().width;
    if (e.key === "ArrowLeft") set(now + 32);
    if (e.key === "ArrowRight") set(now - 32);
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
wireSplitter();
document.querySelector(".modes").addEventListener("change", placeModePill);
new ResizeObserver(placeModePill).observe(document.querySelector(".modes"));
refreshTools();
render();

document.addEventListener("submit", (e) => {
  if (!e.target.matches("[data-confirm-args]")) return;
  e.preventDefault();
  document.querySelector('[data-confirm="fast"]')?.click();
});
