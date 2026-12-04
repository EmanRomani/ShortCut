// The pixel sky: a dot-matrix of soft blue with drifting white clouds and a little orange.
// Every canvas.sky on the page gets its own patch of it, and only visible ones animate.
(() => {
  const CELL = 5;
  const DOT = 3;
  const BLUE = ["#a9d0f4", "#bfdcf7", "#d4e8fa"];
  const WARM = ["#f9c08f", "#fbd6b3", "#f4c6d2"];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const hash = (x, y) => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const u = smooth(x - xi), v = smooth(y - yi);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const fbm = (x, y) => 0.55 * noise(x, y) + 0.3 * noise(x * 2.1, y * 2.1) + 0.15 * noise(x * 4.3, y * 4.3);

  function sky(canvas, seed) {
    const g = canvas.getContext("2d");
    const s = { t: seed * 37, visible: false, cols: 0, rows: 0 };
    s.size = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      s.cols = Math.ceil(w / CELL);
      s.rows = Math.ceil(h / CELL);
    };
    s.draw = () => {
      const t = s.t;
      g.clearRect(0, 0, canvas.width, canvas.height);
      for (let y = 0; y < s.rows; y++) {
        for (let x = 0; x < s.cols; x++) {
          const cloud = fbm(x * 0.022 + t, y * 0.06);
          if (cloud > 0.56) {
            // Inside a cloud: white, with a warm wash in a few soft patches.
            const warm = fbm(x * 0.012 - t * 0.4 + 40, y * 0.03 + 9);
            if (warm < 0.55 || cloud > 0.66) continue;
            const tone = fbm(x * 0.03 + 7, y * 0.05);
            g.fillStyle = WARM[tone > 0.58 ? 0 : tone > 0.42 ? 1 : 2];
          } else {
            g.fillStyle = BLUE[Math.min(2, Math.floor((cloud - 0.2) * 8.5))] ?? BLUE[0];
          }
          g.fillRect(x * CELL, y * CELL, DOT, DOT);
        }
      }
    };
    new ResizeObserver(() => { s.size(); s.draw(); }).observe(canvas);
    new IntersectionObserver(([e]) => { s.visible = e.isIntersecting; }).observe(canvas);
    return s;
  }

  const skies = [...document.querySelectorAll("canvas.sky")].map(sky);
  if (still) return;
  let last = 0;
  (function frame(now) {
    requestAnimationFrame(frame);
    if (now - last < 120 || document.hidden) return;
    last = now;
    for (const s of skies) {
      if (!s.visible) continue;
      s.t += 0.012;
      s.draw();
    }
  })(0);
})();
