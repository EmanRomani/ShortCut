// Pixel bits: the footer's dissolving edge and the nav logo that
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

  let raf = 0;
  let last = 0;

  function frame(t) {
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
    last = t;
    if (burst) updateBurst(dt);
    raf = burst ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }

  function wake() {
    if (!still && !raf) raf = requestAnimationFrame(frame);
  }

  new ResizeObserver(drawEdge).observe(document.body);
})();
