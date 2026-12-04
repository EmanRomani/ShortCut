(() => {
  const toast = document.getElementById("toast");
  let hide;
  document.querySelectorAll("[data-copy]").forEach((b) =>
    b.addEventListener("click", async () => {
      const hex = b.dataset.copy;
      try { await navigator.clipboard.writeText(hex); toast.textContent = `Copied ${hex}`; }
      catch { toast.textContent = hex; }
      toast.classList.add("show");
      clearTimeout(hide);
      hide = setTimeout(() => toast.classList.remove("show"), 1400);
    }),
  );

  const modes = document.querySelector(".modes");
  const place = () => {
    const on = modes.querySelector("label:has(input:checked)");
    modes.style.setProperty("--x", `${on.offsetLeft - 3}px`);
    modes.style.setProperty("--w", `${on.offsetWidth}px`);
  };
  modes.addEventListener("change", place);
  new ResizeObserver(place).observe(modes);

  document.querySelectorAll(".tabs button").forEach((b, _, all) =>
    b.addEventListener("click", () => all.forEach((x) => x.setAttribute("aria-pressed", x === b))),
  );

  document.querySelectorAll(".mrow.replay").forEach((row) =>
    row.addEventListener("pointerenter", () => {
      const el = row.querySelector(".demo > span");
      el.style.animation = "none";
      void el.offsetWidth;
      el.style.animation = "";
    }),
  );

  const links = [...document.querySelectorAll(".toc a")];
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) links.forEach((a) => a.classList.toggle("on", a.hash === `#${e.target.id}`));
    });
  }, { rootMargin: "-30% 0px -60% 0px" });
  document.querySelectorAll(".ds-main section").forEach((s) => spy.observe(s));

  const TASKS = ["Track package 1Z999AA10123456784", "RSVP Amani to the ColorStack Social", "Find HN posts about Cloudflare Workers"];
  const typed = document.getElementById("ds-typed");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let t = 0, i = TASKS[0].length, deleting = true;
  const tick = () => {
    if (deleting) { i -= 1; if (i === 0) { deleting = false; t = (t + 1) % TASKS.length; } }
    else { i += 1; if (i === TASKS[t].length) deleting = true; }
    typed.textContent = TASKS[t].slice(0, i);
    setTimeout(tick, !deleting && i === 0 ? 300 : deleting && i === TASKS[t].length ? 2200 : deleting ? 22 : 55);
  };
  setTimeout(tick, 2000);
})();
