"use client";

// The header and both list bars scroll with the window. Only paint a backing
// while a bar is actually covering rows.
export function trackMobileListBar(bar: HTMLDivElement) {
  function sync() {
    const top = parseFloat(getComputedStyle(bar).top);
    bar.toggleAttribute("data-pinned", window.scrollY > 0 && bar.getBoundingClientRect().top <= top + 1);
  }
  sync();
  window.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  return () => {
    window.removeEventListener("scroll", sync);
    window.removeEventListener("resize", sync);
  };
}
