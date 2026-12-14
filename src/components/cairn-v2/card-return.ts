let clearReturn: (() => void) | undefined;

export function cancelCardReturn() {
  clearReturn?.();
}

// The detached visual never owns dialog, focus, scroll or React state.
export function returnCard(content: HTMLElement, source: HTMLElement, from: DOMRect) {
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
  const controller = new AbortController();
  const motion = copy.animate([{transform:"none",opacity:1},{
    transform:"translate("+(end.left-from.left)+"px,"+(end.top-from.top)+"px) scale("+end.width/from.width+","+end.height/from.height+")",
    borderRadius:getComputedStyle(source).borderRadius,opacity:0
  }], {duration:300,easing:"cubic-bezier(.22,.8,.25,1)"});
  function clear() {
    controller.abort();
    copy.remove();
    if (clearReturn === clear) clearReturn = undefined;
  }
  clearReturn = clear;
  const opts = {capture:true,passive:true,signal:controller.signal};
  for (const type of ["pointerdown","keydown","wheel","scroll","pagehide","resize","popstate","visibilitychange"])
    window.addEventListener(type,clear,opts);
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",clear,opts);
  motion.finished.then(clear,clear);
}
