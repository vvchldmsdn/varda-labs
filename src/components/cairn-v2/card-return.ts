let clearReturn: (() => void) | undefined;

export function cancelCardReturn() {
  clearReturn?.();
}

// A fading sheet edge gives feedback without copying form values or keeping a modal alive.
export function returnSurface(surface: HTMLElement) {
  cancelCardReturn();
  if (document.hidden || !surface.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const { left, top, width, height } = surface.getBoundingClientRect();
  const { backgroundColor, backgroundImage, borderRadius } = getComputedStyle(surface);
  const edge = document.createElement("div");
  edge.inert = true;
  edge.setAttribute("aria-hidden", "true");
  edge.dataset.cardReturn = "";
  Object.assign(edge.style, {
    position:"fixed", pointerEvents:"none", zIndex:20, left:left+"px", top:top+"px",
    width:width+"px", height:height+"px", backgroundColor, backgroundImage, borderRadius,
  });
  document.body.append(edge);
  trackReturn(edge, edge.animate([{opacity:.45}, {opacity:0, transform:"translateY(16px)"}],
    {duration:150, easing:"ease-out", fill:"forwards"}));
}

// The detached visual never owns dialog, focus, scroll or React state.
export function returnCard(content: HTMLElement, source: HTMLElement, from: DOMRect, rotation: string) {
  cancelCardReturn();
  const parent = source.closest("[data-beta-root]");
  const end = source.getBoundingClientRect();
  if (!parent || !end.width || !from.width || !content.animate) return;
  const copy = content.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden","true");
  copy.dataset.cardReturn = "";
  for (const el of [copy,...copy.querySelectorAll("[id],[name],[autofocus],[data-flight-card]")]) {
    for (const attr of ["id","name","autofocus","data-flight-card"]) el.removeAttribute(attr);
  }
  for (const el of copy.querySelectorAll("input,button,textarea,select")) el.setAttribute("disabled","");
  Object.assign(copy.style, {position:"fixed", inset:"auto", margin:0, zIndex:20, overflow:"hidden",
    visibility:"visible", pointerEvents:"none", transformOrigin:"top left", maxWidth:"none", maxHeight:"none",
    left:from.left+"px",top:from.top+"px",width:from.width+"px",height:from.height+"px"});
  parent.append(copy);
  const timing = {duration:480,easing:"cubic-bezier(.42,0,.18,1)",fill:"both" as const};
  const ring = copy.querySelector("svg");
  const target = source.querySelector("svg");
  if (ring && target) ring.animate([{transform:rotation},{transform:getComputedStyle(target).transform}],timing);
  // The moving ring crosses the home balance. Keep both labels legible.
  copy.style.borderRadius = "50%";
  copy.style.background = "var(--mobile-solid)";
  copy.querySelector("span")?.animate([{opacity:1},{offset:.2,opacity:0},{opacity:0}],timing);
  source.dataset.ringReturning = "";
  const motion = copy.animate([{transform:"none",opacity:1},{offset:.88,opacity:1},{
    transform:"translate("+(end.left-from.left)+"px,"+(end.top-from.top)+"px) scale("+end.width/from.width+","+end.height/from.height+")",
    borderRadius:getComputedStyle(source).borderRadius,opacity:0
  }], timing);
  trackReturn(copy, motion, () => {delete source.dataset.ringReturning;});
}

function trackReturn(copy: HTMLElement, motion: Animation, restore?:()=>void) {
  const controller = new AbortController();
  function clear() {
    if (controller.signal.aborted) return;
    controller.abort();
    restore?.();
    copy.remove();
    if (clearReturn === clear) clearReturn = undefined;
  }
  clearReturn = clear;
  const opts = {capture:true,passive:true,signal:controller.signal};
  for (const type of ["pointerdown","keydown","wheel","scroll","pagehide","resize","visibilitychange"])
    window.addEventListener(type,clear,opts);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",clear,opts);
  motion.finished.then(clear,clear);
}
