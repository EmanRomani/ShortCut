// A smooth cross-fade between the landing page and the write-up, using cross-document view transitions.
// Browsers without them, and anyone who prefers reduced motion, get a normal page load.
(() => {
  const style = document.createElement("style");
  style.textContent = `
    @view-transition { navigation: auto; }
    @media (prefers-reduced-motion: reduce) { @view-transition { navigation: none; } }
    ::view-transition-old(root) { animation: page-out 260ms cubic-bezier(.4, 0, 1, 1) both; }
    ::view-transition-new(root) { animation: page-in 420ms cubic-bezier(0, 0, .2, 1) 80ms both; }
    @keyframes page-out { to { opacity: 0; transform: translateY(-10px); } }
    @keyframes page-in { from { opacity: 0; transform: translateY(14px); } }`;
  document.head.appendChild(style);
})();
