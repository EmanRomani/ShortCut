// Hero ring: pages orbit the headline and compile into the requests they send.
// Each card shows its page on the left of the ring and flips to its request where it crosses
// the top or bottom, edge-on, so the swap is never seen. Drifts, tilts toward the pointer,
// and can be dragged or scrolled to spin.
const PAIRS = [
  ["events-home.png", "GET", "/api/events?q=", "200"],
  ["events-search.png", "GET", "/api/events?q=ColorStack", "200"],
  ["events-detail.png", "GET", "/api/events/cs-social", "200"],
  ["events-name.png", "GET", "/api/csrf", "200"],
  ["events-confirmed.png", "POST", "/api/rsvp", "200"],
  ["tracker-home.png", "GET", "/api/track?id=1Z999AA1…84", "200"],
  ["tracker-result.png", "GET", "/api/track?id=1Z999AA1…85", "200"],
  ["run-live.jpg", "POST", "/api/rsvp", "200"],
  ["events-email.png", "POST", "/api/rsvp", "200"],
  ["tracker-typed.png", "GET", "/api/track?id=1Z999AA1…86", "200"],
  ["steps.jpg", "POST", "/api/v2/rsvp", "200"],
];

const ring = document.getElementById("ring");
const COUNT = 48;
const cards = [];
for (let i = 0; i < COUNT; i++) {
  const [src, method, path, status] = PAIRS[i % PAIRS.length];
  const el = document.createElement("div");
  el.className = "rcard";
  el.innerHTML = `<img src="./img/${src}" alt="" loading="${i < 24 ? "eager" : "lazy"}"><div class="req"><span>${method}</span><span>${path}</span><span>${status}</span></div>`;
  ring.appendChild(el);
  cards.push({ el, base: (i / COUNT) * Math.PI * 2, side: null });
}

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
let angle = 0;
let velocity = still ? 0 : 0.0016;
const drift = velocity;
let tiltX = 0, tiltY = 0, aimX = 0, aimY = 0;
let dragging = false, lastX = 0;

function layout() {
  const w = ring.clientWidth, h = ring.clientHeight;
  const rx = w * 0.44, ry = h * 0.42;
  for (const c of cards) {
    const a = c.base + angle;
    const x = Math.cos(a) * rx, y = Math.sin(a) * ry;
    const facing = ((((a * 180) / Math.PI + 90) % 180) + 180) % 180 - 90;
    const lean = Math.cos(a) * -8;
    const depth = Math.sin(a) * 60;
    c.el.style.transform = `translate(-50%, -50%) translate3d(${x}px, ${y}px, ${depth}px) rotateZ(${lean}deg) rotateY(${facing}deg)`;
    const side = x > 0 ? "api" : "page";
    if (side !== c.side) { c.el.classList.toggle("compiled", side === "api"); c.side = side; }
  }
}

function frame() {
  if (!dragging) velocity += (drift - velocity) * 0.02;
  angle += velocity;
  tiltX += (aimX - tiltX) * 0.06;
  tiltY += (aimY - tiltY) * 0.06;
  ring.style.transform = `rotateX(${tiltX}deg) rotateY(${tiltY}deg)`;
  layout();
  requestAnimationFrame(frame);
}

const hero = document.querySelector(".hero");
hero.addEventListener("pointermove", (e) => {
  const r = hero.getBoundingClientRect();
  aimY = ((e.clientX - r.left) / r.width - 0.5) * 10;
  aimX = -((e.clientY - r.top) / r.height - 0.5) * 8;
  if (dragging) {
    velocity = (e.clientX - lastX) * 0.0009;
    lastX = e.clientX;
  }
});
hero.addEventListener("pointerleave", () => { aimX = aimY = 0; dragging = false; });
hero.addEventListener("pointerdown", (e) => {
  if (e.target.closest("a")) return;
  dragging = true;
  lastX = e.clientX;
});
addEventListener("pointerup", () => { dragging = false; });
hero.addEventListener("wheel", (e) => { velocity += e.deltaY * 0.00003; }, { passive: true });

layout();
if (!still) requestAnimationFrame(frame);

// The task box types through example tasks.
const TASKS = [
  "RSVP Amani to the ColorStack Social",
  "Track package 1Z999AA10123456784",
  "RSVP Jordan to GSU AI Night",
  "RSVP Sam to the Cloudflare Workshop",
];
const typed = document.getElementById("typed");
if (!still) {
  let t = 0, i = TASKS[0].length, deleting = true;
  const tick = () => {
    const word = TASKS[t];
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
