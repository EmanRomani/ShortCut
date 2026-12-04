// Diagram motion. Each figure with data-seq="<ms per step> <steps>" counts a step
// up while it is on screen; parts marked data-s="n" get .on once step >= n and
// .cur while step == n. Step 0 is the empty state the loop resets to.
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.documentElement.classList.add("motion");

  // Routing marker stops: x on the bar and the similarity it shows. The bar's
  // zones are not to scale, so these are placed by eye inside each zone.
  const stops = [[144, "0.12"], [533, "0.67"], [792, "0.95"]];

  const render = (fig, step) => {
    fig.querySelectorAll("[data-s]").forEach((el) => {
      const s = +el.dataset.s;
      el.classList.toggle("on", s <= step);
      el.classList.toggle("cur", s === step);
    });
    fig.querySelectorAll("[data-type]").forEach((el) => {
      el.full ??= el.textContent;
      if (+el.dataset.s > step) {
        clearInterval(el.timer);
        el.textContent = "";
      } else if (+el.dataset.s === step) {
        let i = 0;
        el.timer = setInterval(() => {
          el.textContent = el.full.slice(0, ++i);
          if (i >= el.full.length) clearInterval(el.timer);
        }, 22);
      }
    });
    fig.querySelectorAll("[data-count]").forEach((el) => {
      const totals = el.dataset.count.split(" ");
      const n = fig.querySelectorAll(".chips .on").length;
      el.textContent = n ? totals[n - 1] : "0";
    });
    const marker = fig.querySelector(".marker");
    if (marker) {
      const [x, label] = stops[step];
      marker.style.transform = `translateX(${x}px)`;
      marker.querySelector("text").textContent = label;
      fig.querySelectorAll(".zone").forEach((z, i) => z.classList.toggle("dim", i !== step));
    }
  };

  const io = new IntersectionObserver((entries) => {
    for (const { target: fig, isIntersecting } of entries) {
      fig.classList.toggle("live", isIntersecting);
      const svg = fig.querySelector("svg");
      if (fig.hasAttribute("data-smil")) isIntersecting ? svg.unpauseAnimations() : svg.pauseAnimations();
      if (!fig.dataset.seq) continue;
      clearInterval(fig.timer);
      if (!isIntersecting) continue;
      const [ms, total] = fig.dataset.seq.split(" ").map(Number);
      fig.timer = setInterval(() => {
        fig.step = ((fig.step ?? 0) + 1) % total;
        render(fig, fig.step);
      }, ms);
    }
  }, { threshold: 0.35 });

  document.querySelectorAll("[data-seq], [data-smil], .move").forEach((fig) => {
    if (fig.dataset.seq) render(fig, 0);
    if (fig.hasAttribute("data-smil")) fig.querySelector("svg").pauseAnimations();
    io.observe(fig);
  });
}
