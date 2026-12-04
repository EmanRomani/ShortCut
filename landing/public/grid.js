// Hero grid: every tile is one recorded browser run, played back frame by frame like a clip.
// When a run reaches its last frame it shows the request it compiled into, then starts again.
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
    tasks: ["Track 1Z999AA10123456784", "Track 1Z999AA10123456785", "Track 1Z999AA10123456786"],
  },
};

const grid = document.getElementById("grid");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const tiles = [];
const TILE_COUNT = 40;

// A fixed shuffle, so the two sites mix like a dataset instead of repeating in a visible stripe.
const SITES = "eetetteeeteeteeettteeteteeetteeteetteete";
for (let i = 0; i < TILE_COUNT; i++) {
  const site = SITES[i] === "t" ? "tracker" : "events";
  const ep = EPISODES[site];
  const task = ep.tasks[i % ep.tasks.length];
  const el = document.createElement("figure");
  el.className = "tile";
  el.dataset.site = site;
  el.innerHTML = `
    <div class="frame">
      <img alt="" src="./img/${ep.frames[0]}">
      <div class="compiled"><span class="t">${ep.tool}</span><span><span class="m">${ep.call[0]}</span> ${ep.call[1]}</span><span class="p">${ep.params}</span></div>
      <div class="hovertask">${task}</div>
    </div>
    <figcaption><span>run_${(0x4a1 + i * 37).toString(16)}</span><span>${site}</span></figcaption>`;
  grid.appendChild(el);
  tiles.push({ el, ep, frame: Math.floor(Math.random() * ep.frames.length), hold: 0, img: el.querySelector("img") });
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
    if (t.hold === 0) {
      t.el.classList.remove("done");
      t.frame = 0;
      t.img.src = `./img/${t.ep.frames[0]}`;
    }
    return;
  }
  t.frame += 1;
  if (t.frame >= t.ep.frames.length) {
    t.el.classList.add("done");
    t.hold = 1 + Math.floor(Math.random() * 3);
    return;
  }
  t.img.src = `./img/${t.ep.frames[t.frame]}`;
}

if (!still) {
  // Advance a few random tiles each tick so the grid never moves in lockstep.
  setInterval(() => {
    for (let k = 0; k < 7; k++) step(tiles[Math.floor(Math.random() * tiles.length)]);
  }, 220);
}

document.querySelectorAll(".filters button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".filters button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    const f = b.dataset.filter;
    tiles.forEach(({ el }) => {
      const show = f === "all" || (f === "compiled" ? el.classList.contains("done") : el.dataset.site === f);
      el.classList.toggle("dim", !show);
    });
  }),
);

// The task box types through example tasks.
const TASKS = ["RSVP Amani to the ColorStack Social", "Track package 1Z999AA10123456784", "RSVP Jordan to GSU AI Night", "RSVP Sam to the Cloudflare Workshop"];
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
