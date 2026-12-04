// Datamosh transition between the landing page and the write-up, on top of cross-document view
// transitions. The new page breaks through the old one in macroblocks, smeared along rows the way a
// dropped keyframe smears; the old page jitters until it is gone. Loaded in <head> so the
// pagereveal listener is in place before the first frame of the new page.
(() => {
  const STYLE = document.createElement("style");
  STYLE.textContent = `
    @view-transition { navigation: auto; }
    @media (prefers-reduced-motion: reduce) { @view-transition { navigation: none; } }`;
  document.head.appendChild(STYLE);

  const BLOCK = 24;
  const FRAMES = 9;
  const DURATION = 760;

  // One crisp SVG mask per frame: white blocks show the new page. Runs of blocks are merged per row
  // so a frame stays a few hundred rects.
  function masks() {
    const w = innerWidth, h = innerHeight;
    const cols = Math.ceil(w / BLOCK), rows = Math.ceil(h / BLOCK);
    const rowBias = Array.from({ length: rows }, () => Math.random());
    const t = [];
    for (let r = 0; r < rows; r++) {
      let streak = Math.random();
      for (let c = 0; c < cols; c++) {
        // Neighbours along a row share most of their value, which makes the horizontal smears.
        if (Math.random() < 0.18) streak = Math.random();
        t.push(0.45 * rowBias[r] + 0.4 * streak + 0.15 * Math.random());
      }
    }
    const out = [];
    for (let f = 1; f < FRAMES; f++) {
      const cut = f / FRAMES;
      let rects = "";
      for (let r = 0; r < rows; r++) {
        let start = -1;
        for (let c = 0; c <= cols; c++) {
          const on = c < cols && t[r * cols + c] < cut;
          if (on && start < 0) start = c;
          if (!on && start >= 0) {
            rects += `<rect x="${start * BLOCK}" y="${r * BLOCK}" width="${(c - start) * BLOCK}" height="${BLOCK}"/>`;
            start = -1;
          }
        }
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" shape-rendering="crispEdges" fill="white">${rects}</svg>`;
      out.push(`url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
    }
    return out;
  }

  function jitter(i) {
    const x = Math.round((Math.random() - 0.5) * 40);
    const y = Math.round((Math.random() - 0.5) * 8);
    return i % 3 === 2 ? "0 0" : `${x}px ${y}px`;
  }

  addEventListener("pagereveal", (e) => {
    if (!e.viewTransition) return;
    const m = masks();
    const step = 100 / FRAMES;
    let reveal = "", old = "";
    m.forEach((url, i) => {
      const at = ((i + 1) * step).toFixed(2);
      reveal += `${at}% { mask-image: ${url}; translate: ${jitter(i)}; }\n`;
      old += `${at}% { translate: ${jitter(i)}; filter: contrast(${1.2 + Math.random() * 0.6}) saturate(${1 + Math.random() * 2}); }\n`;
    });
    const css = document.createElement("style");
    css.textContent = `
      @keyframes mosh-new { 0% { mask-image: linear-gradient(transparent, transparent); } ${reveal} 100% { mask-image: none; translate: 0 0; } }
      @keyframes mosh-old { ${old} 100% { translate: 0 0; filter: none; } }
      ::view-transition-group(root) { animation-duration: ${DURATION}ms; }
      ::view-transition-new(root) {
        animation: mosh-new ${DURATION}ms steps(1, end) both;
        mask-size: 100% 100%;
        mask-repeat: no-repeat;
        filter: drop-shadow(5px 0 0 #f38020) drop-shadow(-3px 0 0 #1a1a1a);
      }
      ::view-transition-old(root) { animation: mosh-old ${DURATION}ms steps(1, end) both; }`;
    document.head.appendChild(css);
    e.viewTransition.finished.finally(() => css.remove());
  });
})();
