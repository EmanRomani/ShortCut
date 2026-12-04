// The tour: four short clips of the app, shown once on the first visit and again from the info button.
(() => {
  const SEEN = "shortcut-tour-seen";
  const STEPS = [
    {
      video: "tasks",
      title: "Add tasks in plain English",
      text: "Type a task into the sheet and press Run all. The first task on a site runs in a real browser. Every one after it is a direct call to the tool that run compiled.",
    },
    {
      video: "panel",
      title: "Open any run beside the sheet",
      text: "Click a row to watch it in the side panel: each browser step, the requests it recorded, and the tool it compiled and verified. Drag the panel's edge to resize it.",
    },
    {
      video: "race",
      title: "Race both paths",
      text: "Give the browser agent and the compiled tool the same task at the same moment. Each gets its own clock, and the panel shows how far apart they finish.",
    },
    {
      video: "tools",
      title: "Call a compiled tool yourself",
      text: "Every verified tool is a typed API. Fill in its inputs and call it, with no browser and no model in the loop.",
    },
  ];

  const $ = (id) => document.getElementById(id);
  const dialog = $("tour");
  const video = $("tour-video");
  const dots = $("tour-dots");
  let step = 0;

  dots.innerHTML = STEPS.map((s, i) => `<button type="button" aria-label="Step ${i + 1}: ${s.title}" data-step="${i}"></button>`).join("");

  function show(i) {
    step = Math.max(0, Math.min(STEPS.length - 1, i));
    const s = STEPS[step];
    $("tour-count").textContent = `${step + 1} of ${STEPS.length}`;
    $("tour-title").textContent = s.title;
    $("tour-text").textContent = s.text;
    $("tour-back").hidden = step === 0;
    $("tour-next").textContent = step === STEPS.length - 1 ? "Start" : "Next";
    dots.querySelectorAll("button").forEach((d, k) => d.setAttribute("aria-current", k === step ? "step" : "false"));
    dialog.querySelector(".tour-body").dataset.step = step;
    video.classList.add("swap");
    setTimeout(() => {
      video.poster = `./tour/${s.video}.jpg`;
      video.src = `./tour/${s.video}.mp4`;
      video.play().catch(() => {});
      video.classList.remove("swap");
    }, 160);
    // Warm the next clip so the step after this one starts at once.
    const next = STEPS[step + 1];
    if (next) fetch(`./tour/${next.video}.mp4`).catch(() => {});
  }

  function open() {
    show(0);
    dialog.showModal();
  }
  function close() {
    localStorage.setItem(SEEN, "1");
    dialog.close();
  }

  $("tour-open").addEventListener("click", open);
  $("tour-close").addEventListener("click", close);
  $("tour-back").addEventListener("click", () => show(step - 1));
  $("tour-next").addEventListener("click", () => (step === STEPS.length - 1 ? close() : show(step + 1)));
  dots.addEventListener("click", (e) => e.target.dataset.step && show(Number(e.target.dataset.step)));
  dialog.addEventListener("close", () => {
    localStorage.setItem(SEEN, "1");
    video.pause();
  });
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener("click", (e) => e.target === dialog && close());
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") show(step + 1);
    if (e.key === "ArrowLeft") show(step - 1);
  });

  if (!localStorage.getItem(SEEN)) setTimeout(open, 500);
})();
