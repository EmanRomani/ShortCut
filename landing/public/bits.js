// Pixel bits: the footer's dissolving edge, a small robot that roams the page, and the nav logo that
// comes apart on hover. Everything is drawn on tiny canvases scaled up with image-rendering: pixelated.
// Wrapped so its names stay out of the global scope grid.js also uses.
(() => {
  const INK = "#1a1a1a";
  const ORANGE = "#f38020";
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function mulberry(a) {
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pageWidth = () => document.documentElement.clientWidth;

  // ---- footer: black dashes that thin out as they rise into the white page
  const foot = document.querySelector(".foot");
  const edge = foot.querySelector(".edge");
  const EDGE_CELL = 4;
  const EDGE_ROWS = 18;
  let edgeW = 0;

  function drawEdge() {
    if (pageWidth() === edgeW) return;
    edgeW = pageWidth();
    const cols = Math.ceil(edgeW / EDGE_CELL);
    const r = mulberry(7);
    edge.width = cols;
    edge.height = EDGE_ROWS;
    const g = edge.getContext("2d");
    g.fillStyle = INK;
    for (let y = 0; y < EDGE_ROWS; y++) {
      const p = Math.pow(1 - y / EDGE_ROWS, 2.6);
      const row = EDGE_ROWS - 1 - y;
      if (y < 2) { g.fillRect(0, row, cols, 1); continue; }
      for (let x = 0; x < cols;) {
        if (r() < p * 0.5 + (y < EDGE_ROWS * 0.7 ? 0.004 : 0)) {
          const len = 1 + Math.floor(r() * (1 + p * 6));
          g.fillRect(x, row, len, 1);
          x += len + 1 + Math.floor(r() * 2);
        } else x += 1 + Math.floor(r() * 3);
      }
    }
  }
  drawEdge();

  {
    const layer = document.createElement("div");
    layer.className = "foot-bits";
    layer.setAttribute("aria-hidden", "true");
    const r = mulberry(31);
    for (let i = 0; i < 9; i++) {
      const b = document.createElement("i");
      // Keep to the page margins and the empty band between the logo and the links, clear of the text.
      const side = i % 3;
      b.style.left = side === 0 ? `${1 + r() * 7}%` : side === 1 ? `${92 + r() * 7}%` : `${30 + r() * 30}%`;
      b.style.top = side === 2 ? `${14 + r() * 22}%` : `${10 + r() * 80}%`;
      b.style.animationDelay = `${-r() * 9}s`;
      b.style.animationDuration = `${7 + r() * 6}s`;
      layer.appendChild(b);
    }
    foot.appendChild(layer);
  }

  // ---- the robot: # body, v visor, legs swap between two strides
  const PX = 3;
  const HEAD = ["....#.....", ".....#....", ".########.", ".#vvvvvv#.", ".#vvvvvv#.", ".########.", ".########.", "..######.."];
  const LEGS = [["..#....#..", ".##....##."], ["...#..#...", "...##.##.."]];
  const STRIP_ROWS = 40;
  const SPEED = 10; // cells per second
  const GRAVITY = 90;

  const strip = document.createElement("canvas");
  strip.className = "botstrip";
  strip.setAttribute("aria-hidden", "true");
  const hit = document.createElement("div");
  hit.className = "bot-hit";
  hit.setAttribute("aria-hidden", "true");
  document.body.append(strip, hit);
  const sg = strip.getContext("2d");

  const hero = document.querySelector(".hero");
  const bot = { x: 24, dir: 1, h: 0, vy: 0, state: "walk", left: 3, idle: 0, look: 0, stepT: 0, step: 0 };
  let bits = [];
  let ledge = "hero";
  let cols = 0;

  function ledgeY(which) {
    const top = (el) => el.getBoundingClientRect().top + scrollY;
    // On the footer it stands in the sparse top of the dissolve, where black still reads against white.
    return which === "hero" ? top(hero) + hero.offsetHeight - 14 : top(foot) - 46;
  }

  function placeStrip() {
    cols = Math.ceil(pageWidth() / PX);
    strip.width = cols;
    strip.height = STRIP_ROWS;
    strip.style.width = `${cols * PX}px`;
    strip.style.height = `${STRIP_ROWS * PX}px`;
    strip.style.top = `${ledgeY(ledge) - STRIP_ROWS * PX}px`;
    bot.x = Math.min(bot.x, cols - 14);
  }

  function hop(power = 28) {
    if (bot.h > 0) return;
    bot.vy = power;
  }

  function dropBits(n) {
    for (let i = 0; i < n; i++) {
      bits.push({ x: bot.x + 5, y: bot.h + 6, vx: (Math.random() - 0.5) * 26, vy: 12 + Math.random() * 16, life: 2.5 + Math.random() * 1.5 });
    }
  }

  function chooseNext() {
    const r = Math.random();
    if (r < 0.4) { bot.state = "idle"; bot.idle = 0; bot.left = 1.8 + Math.random() * 1.2; }
    else if (r < 0.55) { hop(); bot.state = "walk"; bot.left = 1 + Math.random() * 2; }
    else { if (r > 0.85) bot.dir *= -1; bot.state = "walk"; bot.left = 2 + Math.random() * 4; }
  }

  function update(dt) {
    if (bot.h > 0 || bot.vy > 0) {
      bot.vy -= GRAVITY * dt;
      bot.h += bot.vy * dt;
      if (bot.h <= 0) { bot.h = 0; bot.vy = 0; }
    }
    bot.left -= dt;
    if (bot.state === "walk") {
      bot.x += bot.dir * SPEED * dt;
      const max = cols - 14;
      if (bot.x < 4 || bot.x > max) { bot.x = Math.max(4, Math.min(max, bot.x)); bot.dir *= -1; }
      bot.stepT += dt;
      if (bot.stepT > 0.16) { bot.stepT = 0; bot.step ^= 1; }
      bot.look = 0;
    } else {
      bot.idle += dt;
      bot.look = [0, -1, -1, 1, 1, 0][Math.floor(bot.idle / 0.45) % 6];
    }
    if (bot.left <= 0) chooseNext();

    for (const b of bits) {
      b.life -= dt;
      if (b.y > 0 || b.vy > 0) {
        b.vy -= GRAVITY * 0.7 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        if (b.y <= 0) { b.y = 0; b.vy = 0; b.vx = 0; }
      }
    }
    bits = bits.filter((b) => b.life > 0);
  }

  function draw() {
    sg.clearRect(0, 0, cols, STRIP_ROWS);
    sg.fillStyle = ORANGE;
    for (const b of bits) {
      if (b.life < 0.8 && Math.floor(b.life * 10) % 2) continue;
      sg.fillRect(Math.round(b.x), STRIP_ROWS - 1 - Math.round(b.y), 1, 1);
    }
    const airborne = bot.h > 0.5;
    const rows = [...HEAD, ...LEGS[airborne || bot.state !== "walk" ? 1 : bot.step]];
    const x0 = Math.round(bot.x);
    const top = STRIP_ROWS - rows.length - Math.round(bot.h);
    const flip = bot.dir < 0;
    rows.forEach((row, y) => {
      for (let i = 0; i < row.length; i++) {
        const c = row[flip ? row.length - 1 - i : i];
        if (c === ".") continue;
        sg.fillStyle = c === "v" ? ORANGE : INK;
        sg.fillRect(x0 + i, top + y, 1, 1);
      }
    });
    // The pupil sits on the facing side of the visor and drifts while it looks around.
    const pupil = 2 + Math.max(0, Math.min(5, (bot.dir > 0 ? 4 : 1) + bot.look * (bot.dir > 0 ? -2 : 2)));
    sg.fillStyle = INK;
    sg.fillRect(x0 + pupil, top + 3, 1, 2);

    hit.style.transform = `translate(${x0 * PX}px, ${strip.offsetTop + top * PX}px)`;
  }

  hit.addEventListener("click", () => {
    if (still) return;
    hop(34);
    dropBits(5);
    wake();
  });

  // ---- the nav logo comes apart into cells and puts itself back together
  const logo = document.querySelector(".nav .logo");
  const CELL = 3;
  const PAD = 40;
  let burst = null;

  function sampleLogo() {
    const box = logo.getBoundingClientRect();
    const w = Math.ceil(box.width), h = Math.ceil(box.height);
    // Drawn at 2x so thin strokes still fill their cells when sampled.
    const S = 2;
    const off = document.createElement("canvas");
    off.width = w * S;
    off.height = h * S;
    const g = off.getContext("2d");
    g.scale(S, S);
    const cs = getComputedStyle(logo);
    g.fillStyle = g.strokeStyle = "#000";
    g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    g.letterSpacing = cs.letterSpacing;
    const range = document.createRange();
    range.selectNodeContents(logo.firstChild);
    const tb = range.getBoundingClientRect();
    g.fillText(logo.firstChild.textContent, tb.left - box.left, tb.top - box.top + g.measureText("S").fontBoundingBoxAscent);

    const mb = logo.querySelector(".mark").getBoundingClientRect();
    g.save();
    g.translate(mb.left - box.left, mb.top - box.top);
    g.scale(mb.height / 48, mb.height / 48);
    g.lineWidth = 2.6;
    g.lineJoin = g.lineCap = "round";
    g.beginPath();
    g.roundRect(3.5, 3.5, 41, 41, 9);
    g.stroke();
    g.stroke(new Path2D("M31 3.5C31.4 9.6 33.6 12.6 38.6 12.9C41.6 13.1 43.6 14.6 44.5 17"));
    g.stroke(new Path2D("M31 3.5C36.6 5.6 41.4 10.6 44.5 17"));
    g.restore();

    const data = g.getImageData(0, 0, w * S, h * S).data;
    const cells = [];
    const cx = w / 2, cy = h / 2;
    for (let y = 0; y < h; y += CELL) {
      for (let x = 0; x < w; x += CELL) {
        let a = 0, n = 0;
        for (let j = y * S; j < Math.min(h, y + CELL) * S; j++) for (let i = x * S; i < Math.min(w, x + CELL) * S; i++) { a += data[(j * w * S + i) * 4 + 3]; n++; }
        if (a / n < 45) continue;
        const ang = Math.atan2(y - cy, (x - cx) * 0.5) + (Math.random() - 0.5) * 1.2;
        const dist = 3 + Math.random() * 12;
        cells.push({ x, y, dx: Math.cos(ang) * dist, dy: Math.sin(ang) * dist, delay: Math.random() * 0.25, color: Math.random() < 0.28 ? ORANGE : INK });
      }
    }
    return { cells, box, w, h };
  }

  function breakLogo() {
    if (still || burst) return;
    const { cells, box, w, h } = sampleLogo();
    const c = document.createElement("canvas");
    c.className = "logo-bits";
    c.setAttribute("aria-hidden", "true");
    c.width = w + PAD * 2;
    c.height = h + PAD * 2;
    c.style.transform = `translate(${box.left + scrollX - PAD}px, ${box.top + scrollY - PAD}px)`;
    document.body.appendChild(c);
    logo.classList.add("broken");
    burst = { c, g: c.getContext("2d"), cells, p: 0, target: 1, hold: 1 };
    wake();
  }

  function reassemble() {
    if (burst) burst.target = 0;
  }

  function updateBurst(dt) {
    const b = burst;
    if (b.target === 1) {
      b.p = Math.min(1.25, b.p + dt * 2.6);
      b.hold -= dt;
      if (b.hold <= 0) b.target = 0;
    } else {
      b.p = Math.max(0, b.p - dt * 2.2);
    }
    const g = b.g;
    g.clearRect(0, 0, b.c.width, b.c.height);
    for (const cell of b.cells) {
      const t = Math.max(0, Math.min(1, (b.p - cell.delay) / 1));
      const e = 1 - Math.pow(1 - t, 3);
      g.fillStyle = t > 0.05 ? cell.color : INK;
      g.fillRect(Math.round(PAD + cell.x + cell.dx * e), Math.round(PAD + cell.y + cell.dy * e), CELL, CELL);
    }
    if (b.target === 0 && b.p === 0) {
      b.c.remove();
      logo.classList.remove("broken");
      burst = null;
    }
  }

  logo.addEventListener("pointerenter", breakLogo);
  logo.addEventListener("pointerleave", reassemble);

  // ---- one loop for everything that moves; it sleeps when nothing on screen needs it
  let raf = 0;
  let last = 0;
  const seen = new Map();
  const botVisible = () => (ledge === "hero" ? seen.get(hero) : seen.get(foot)) && !document.hidden;

  function frame(t) {
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
    last = t;
    const runBot = botVisible();
    if (runBot) { update(dt); draw(); }
    if (burst) updateBurst(dt);
    raf = runBot || burst ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }

  function wake() {
    if (!still && !raf) raf = requestAnimationFrame(frame);
  }

  function relocate() {
    placeStrip();
    draw();
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) seen.set(e.target, e.isIntersecting);
    const want = seen.get(foot) ? "foot" : "hero";
    if (want !== ledge) {
      ledge = want;
      bits = [];
      relocate();
      if (!still) { bot.h = 24; bot.vy = 0; } // drops in from above
    }
    wake();
  });
  io.observe(hero);
  io.observe(foot);

  document.addEventListener("visibilitychange", wake);
  new ResizeObserver(() => { drawEdge(); relocate(); }).observe(document.body);
  relocate();
})();
