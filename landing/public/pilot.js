// The autopilot illustration: each tab replays one scene on a fixed timeline, then hands off to the next.
(() => {
  const SCENE_MS = 13000;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Request card spots around the node, in percent of the field. The node sits at 50/50.
  const SPOTS = [[16, 14], [50, 8], [84, 16], [15, 47], [85, 55], [18, 86], [50, 92], [84, 84]];

  const SCENES = {
    events: {
      task: "RSVP Amani to the ColorStack Social",
      steps: [["Opens the site", "events-demo"], ["Fills the form", "name, email"], ["Records the network", "8 requests"], ["Finds the key request", "POST /api/rsvp"]],
      reqs: [["GET", "/api/events?q="], ["GET", "/favicon.ico", "drop"], ["POST", "plausible.io/event", "drop"], ["GET", "/api/events/cs-social"], ["GET", "/api/csrf", "prereq"], ["POST", "/api/rsvp", "key"], ["GET", "/static/app.js", "drop"], ["GET", "/api/me", "drop"]],
      tools: [],
      target: { name: "events_rsvp", from: null },
      runs: [[5200, "RSVP Amani", "browser"], [8000, "RSVP Priya", "tool"], [8800, "RSVP Jordan", "tool"], [9600, "RSVP Kai", "tool"]],
    },
    tracker: {
      task: "Track package 1Z999AA10123456784",
      steps: [["Opens the site", "tracker-demo"], ["Types the number", "…784"], ["Records the network", "6 requests"], ["Finds the key request", "GET /api/track"]],
      reqs: [["GET", "/"], ["GET", "/fonts.css", "drop"], ["POST", "/collect", "drop"], ["GET", "/api/recent"], ["GET", "/api/track?id=", "key"], ["GET", "/img/truck.svg", "drop"]],
      tools: [["events_rsvp", "Verified", "ok"]],
      target: { name: "tracker_status", from: null },
      runs: [[5200, "Track …784", "browser"], [8000, "Track …785", "tool"], [8800, "Track …786", "tool"], [9600, "Track …787", "tool"]],
    },
    heal: {
      task: "RSVP Sam to the Cloudflare Workshop",
      steps: [["Calls events_rsvp", "404"], ["Opens the site again", "events-demo"], ["Records the network", "7 requests"], ["Finds the new one", "POST /api/v2"]],
      reqs: [["POST", "/api/rsvp", "fail"], ["GET", "/api/events?q="], ["GET", "/favicon.ico", "drop"], ["GET", "/api/csrf", "prereq"], ["POST", "/api/v2/rsvp", "key"], ["POST", "plausible.io/event", "drop"], ["GET", "/api/me", "drop"]],
      tools: [["events_rsvp", "Verified", "ok"], ["tracker_status", "Verified", "ok"]],
      target: { name: "events_rsvp", from: 0 },
      runs: [[900, "RSVP Sam", "fail"], [5200, "RSVP Sam", "browser"], [8800, "RSVP Ada", "tool"], [9600, "RSVP Lee", "tool"]],
    },
  };
  const ORDER = Object.keys(SCENES);
  const TAG = { drop: "Dropped", prereq: "Prereq", key: "Key", fail: "404" };
  const RUN_TEXT = { browser: "Browser", tool: "Tool", fail: "Failed" };

  const $ = (id) => document.getElementById(id);
  const section = $("pilot");
  const field = $("pilot-field");
  const tabs = [...section.querySelectorAll("[data-scene]")];
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  section.style.setProperty("--scene", `${SCENE_MS}ms`);
  const SVG = "http://www.w3.org/2000/svg";
  const wires = document.createElementNS(SVG, "svg");
  wires.setAttribute("class", "wires");
  wires.setAttribute("viewBox", "0 0 100 100");
  wires.setAttribute("preserveAspectRatio", "none");
  wires.setAttribute("aria-hidden", "true");
  field.prepend(wires);

  let timers = [];
  let current = 0;
  let visible = false;
  const at = (ms, fn) => (still ? fn() : timers.push(setTimeout(fn, ms)));

  function skel() {
    return Array.from({ length: 9 }, () => `<b style="height:${20 + Math.round(Math.random() * 80)}%"></b>`).join("");
  }

  function toolRows(rows, total = 3) {
    const out = rows.map(([name, st, cls]) => `<li class="${cls}"><span class="name">${esc(name)}</span><span class="st">${esc(st)}</span></li>`);
    while (out.length < total) out.push(`<li class="slot"></li>`);
    $("pilot-tools").innerHTML = out.join("");
    const n = rows.filter((r) => r[2] === "ok").length;
    $("pilot-count").textContent = `${n} ${n === 1 ? "tool" : "tools"}`;
  }

  function play(index) {
    timers.forEach(clearTimeout);
    timers = [];
    current = index;
    const name = ORDER[index];
    const sc = SCENES[name];

    tabs.forEach((t) => {
      const on = t.dataset.scene === name;
      t.setAttribute("aria-selected", on);
      t.classList.remove("playing");
      if (on && !still) {
        void t.offsetWidth; // restart the progress underline
        t.classList.add("playing");
      }
    });

    $("pilot-task").textContent = sc.task;
    $("pilot-round").textContent = "Run 1 of 2";
    $("pilot-node-label").textContent = "Shortcut";
    field.classList.remove("busy");
    $("pilot-steps").innerHTML = sc.steps.map(([what, note]) => `<li><span class="what">${esc(what)}</span><span class="note">${esc(note)}</span></li>`).join("");
    field.querySelectorAll(".rq").forEach((r) => r.remove());
    wires.innerHTML = "";
    sc.reqs.forEach(([m, path, kind], i) => {
      const [x, y] = SPOTS[i];
      const d = `M${x} ${y} C${x} ${(y + 50) / 2} ${(x + 50) / 2} 50 50 50`;
      const g = document.createElementNS(SVG, "g");
      g.setAttribute("class", `wire ${kind ?? ""}`);
      g.innerHTML = `<path d="${d}" pathLength="1"/><path class="flow" d="${d}" pathLength="1"/>`;
      wires.appendChild(g);
      const el = document.createElement("div");
      el.className = `rq ${kind ?? ""}`;
      el.style.left = `${SPOTS[i][0]}%`;
      el.style.top = `${SPOTS[i][1]}%`;
      el.innerHTML = `<div class="line"><span class="m">${m}</span><span>${esc(path)}</span></div><div class="skel">${skel()}</div><span class="tag">${TAG[kind] ?? ""}</span>`;
      field.appendChild(el);
    });
    const rows = sc.tools.map((r) => [...r]);
    toolRows(rows);
    $("pilot-bars").innerHTML = "<i></i><i></i><i></i><i></i>";
    $("pilot-hist").innerHTML = `<li class="slot"></li><li class="slot"></li><li class="slot"></li>`;

    const steps = [...$("pilot-steps").children];
    const stepOn = (i) => steps.forEach((s, k) => { s.classList.toggle("on", k === i); s.classList.toggle("done", k < i); });
    [300, 1500, 2700, 4600].forEach((ms, i) => at(ms, () => stepOn(i)));

    const cards = [...field.querySelectorAll(".rq")];
    const wireEls = [...wires.children];
    cards.forEach((c, i) => at(2800 + i * 230, () => { c.classList.add("in"); wireEls[i].classList.add("in"); }));
    at(4700, () => [...cards, ...wireEls].forEach((c) => c.classList.add("judged")));

    // The target row: a new tool for the first two scenes, an existing one that breaks in the last.
    const t = sc.target;
    const set = (st, cls) => {
      if (t.from == null) {
        if (rows.length === sc.tools.length) rows.push([t.name, st, cls]);
        else rows[rows.length - 1] = [t.name, st, cls];
      } else rows[t.from] = [t.name, st, cls];
      toolRows(rows);
    };
    if (t.from != null) at(900, () => set("Broke", "bad"));
    at(5600, () => {
      $("pilot-round").textContent = "Run 2 of 2";
      steps.forEach((s) => s.classList.remove("on"));
      field.classList.add("busy");
      $("pilot-node-label").textContent = "Compiling";
      set(t.from == null ? "Compiling" : "Recompiling", "busy");
    });
    at(6700, () => {
      const pulse = field.querySelector(".pulse");
      const saved = section.querySelector(".saved").getBoundingClientRect();
      const box = field.getBoundingClientRect();
      pulse.style.setProperty("--to", `${saved.left - (box.left + box.width / 2)}px`);
      pulse.classList.remove("go");
      void pulse.offsetWidth;
      pulse.classList.add("go");
    });
    at(7400, () => {
      field.classList.remove("busy");
      $("pilot-node-label").textContent = `Calling ${t.name}`;
      set(t.from == null ? "Verified" : "Verified, v2", "ok");
    });

    const bars = [...$("pilot-bars").children];
    sc.runs.forEach(([ms, label, kind], i) =>
      at(ms, () => {
        bars[i].className = kind;
        bars[i].style.height = kind === "browser" ? "100%" : kind === "fail" ? "10%" : "5%";
        const hist = [...$("pilot-hist").children];
        // History keeps the three latest runs, newest first.
        const row = `<li><span class="n">${i + 1}</span><span class="t">${esc(label)}</span><span class="pill ${kind}">${RUN_TEXT[kind]}</span></li>`;
        const filled = hist.filter((h) => !h.classList.contains("slot")).map((h) => h.outerHTML);
        const next = [row, ...filled].slice(0, 3);
        while (next.length < 3) next.push(`<li class="slot"></li>`);
        $("pilot-hist").innerHTML = next.join("");
      }),
    );

    at(SCENE_MS, () => (visible ? play((current + 1) % ORDER.length) : (current = (current + 1) % ORDER.length, pending = true)));
  }

  let pending = true;
  tabs.forEach((t, i) => t.addEventListener("click", () => play(i)));
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && pending) {
      pending = false;
      play(current);
    }
  }, { threshold: 0.25 }).observe(section);
})();
