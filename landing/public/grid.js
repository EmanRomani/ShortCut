// Hero grid: every tile is one recorded browser run, played back frame by frame like a clip.
// Events and Tracker are the team's demo sites; Hacker News and Wikipedia frames are recorded from the real sites.
// When a run reaches its last frame its caption says which tool it compiled into, then it starts again.
const EPISODES = {
  events: {
    frames: ["events-home.png", "events-search.png", "events-detail.png", "events-name.png", "events-email.png", "events-confirmed.png"],
    tool: "events_rsvp",
    call: ["POST", "/api/rsvp"],
    params: "eventId, name, email",
    tasks: [
      "RSVP Amani to the ColorStack Social", "RSVP Jordan to GSU AI Night", "RSVP Priya to the Hackathon Mixer",
      "RSVP Sam to the Cloudflare Workshop", "RSVP Kai to the Spring Career Fair", "RSVP Ada to GSU AI Night",
    ],
  },
  tracker: {
    frames: ["tracker-home.png", "tracker-typed.png", "tracker-result.png"],
    tool: "tracker_status",
    call: ["GET", "/api/track"],
    params: "id",
    tasks: ["Track package …784", "Track package …785", "Track package …786"],
  },
  hn: {
    frames: ["hn-home.jpg", "hn-typed.jpg", "hn-results.jpg"],
    tool: "hn_search",
    real: true,
    tasks: ["Find HN posts about Cloudflare Workers", "Find HN posts about Durable Objects", "Find HN posts about browser agents"],
  },
  wiki: {
    frames: ["wiki-home.jpg", "wiki-typed.jpg", "wiki-article.jpg"],
    tool: "wiki_summary",
    real: true,
    tasks: ["Summarize the Wikipedia page on Cloudflare", "Summarize the Wikipedia page on WebAssembly", "Summarize the Wikipedia page on Atlanta"],
  },
};

const grid = document.getElementById("grid");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const tiles = [];

// A fixed mix, so the two sites interleave like a dataset instead of repeating in a visible stripe.
const CODES = { e: "events", t: "tracker", h: "hn", w: "wiki" };
const SITES = "ehtwetwhewthtewhet";
SITES.split("").forEach((code, i) => {
  const site = CODES[code];
  const ep = EPISODES[site];
  const el = document.createElement("figure");
  el.className = "tile";
  el.dataset.kind = ep.real ? "real" : "demo";
  el.innerHTML = `
    <div class="frame"><img alt="" src="./img/${ep.frames[0]}"></div>
    <figcaption><span class="task">${ep.tasks[i % ep.tasks.length]}</span><span class="state"></span></figcaption>`;
  grid.appendChild(el);
  const t = { el, ep, frame: i % ep.frames.length, hold: 0, img: el.querySelector("img"), state: el.querySelector(".state") };
  tiles.push(t);
  show(t);
});

function show(t) {
  const done = t.frame >= t.ep.frames.length;
  t.el.classList.toggle("done", done);
  if (!done) t.img.src = `./img/${t.ep.frames[t.frame]}`;
  t.state.innerHTML = done ? `Compiled to <code>${t.ep.tool}</code>` : `Step ${t.frame + 1} of ${t.ep.frames.length}`;
}

// Preload every frame so playback never flashes.
Object.values(EPISODES).flatMap((e) => e.frames).forEach((f) => { new Image().src = `./img/${f}`; });

let paused = null;
grid.addEventListener("pointerover", (e) => { paused = e.target.closest(".tile"); });
grid.addEventListener("pointerleave", () => { paused = null; });

function step(t) {
  if (t.el === paused) return;
  if (t.hold > 0) {
    t.hold -= 1;
    if (t.hold === 0) { t.frame = 0; show(t); }
    return;
  }
  t.frame += 1;
  if (t.frame >= t.ep.frames.length) t.hold = 1 + Math.floor(Math.random() * 2);
  show(t);
}

if (!still) {
  // Advance a few random tiles each tick so the grid never moves in lockstep.
  setInterval(() => {
    for (let k = 0; k < 3; k++) step(tiles[Math.floor(Math.random() * tiles.length)]);
  }, 300);
}

document.querySelectorAll(".filters button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".filters button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    const f = b.dataset.filter;
    tiles.forEach(({ el }) => {
      const show = f === "all" || (f === "compiled" ? el.classList.contains("done") : el.dataset.kind === f);
      el.classList.toggle("dim", !show);
    });
  }),
);

// The task box types through example tasks.
const TASKS = ["RSVP Amani to the ColorStack Social", "Find HN posts about Cloudflare Workers", "Track package 1Z999AA10123456784", "Summarize the Wikipedia page on Cloudflare"];
const typed = document.getElementById("typed");
if (!still) {
  let t = 0, i = TASKS[0].length, deleting = true;
  const tick = () => {
    if (deleting) {
      i -= 1;
      if (i === 0) { deleting = false; t = (t + 1) % TASKS.length; }
    } else {
      i += 1;
      if (i === TASKS[t].length) deleting = true;
    }
    typed.textContent = TASKS[t].slice(0, i);
    const pause = !deleting && i === 0 ? 300 : deleting && i === TASKS[t].length ? 2200 : deleting ? 22 : 55;
    setTimeout(tick, pause);
  };
  setTimeout(tick, 2400);
}
