import { lockBackground } from "./beta-dialog";
import { V38_MOBILE_QUERY } from "./use-v38-mobile";

const ease = "cubic-bezier(.22,.8,.25,1)";
const geometry = ({left,top,width,height}: Pick<DOMRect,"left"|"top"|"width"|"height">) =>
  ({left:left+"px",top:top+"px",width:width+"px",height:height+"px"});

type Options = {
  sheet: HTMLDialogElement; hero: HTMLElement; flight: HTMLElement; detail: HTMLElement;
  trigger: HTMLElement; origin: DOMRect; reduceEffects: boolean; onClosed: () => void;
};

/** Morph the dialog boundary and the independent, upright-labelled ring in their own coordinate spaces. */
export function startAllocationMotion({sheet,hero,flight,detail,trigger,origin,reduceEffects,onClosed}: Options) {
  const desktop = matchMedia(V38_MOBILE_QUERY), reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const movable = () => !reduceEffects && !reduced.matches && !document.hidden && typeof flight.animate === "function";
  const effects = new Set<Animation>();
  let closing = false, disposed = false;
  const unlock = lockBackground();
  const svg = (node: Element) => node.querySelector("svg")!;
  const label = (node: Element) => node.querySelector("strong")!;
  function animate(node: Element, frames: Keyframe[], duration: number, options: KeyframeAnimationOptions = {}) {
    const animation = node.animate(frames,{duration,easing:ease,...options});
    effects.add(animation);
    return animation;
  }
  function cancel() {for (const effect of effects) effect.cancel(); effects.clear();}
  function settle() {
    if (disposed) return;
    flight.hidden = true; hero.style.visibility = ""; cancel();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    sheet.close(); cancel(); trigger.style.visibility = ""; unlock();
    window.removeEventListener("resize", interrupt); desktop.removeEventListener("change", interrupt);
    reduced.removeEventListener("change", interrupt); document.removeEventListener("visibilitychange", interrupt);
    if (desktop.matches && trigger.isConnected) trigger.focus({preventScroll:true});
  }
  function finish() {
    if (disposed) return;
    dispose(); onClosed();
  }
  function interrupt() {
    if (closing || !desktop.matches) finish(); else settle();
  }
  function close(immediate = false) {
    if (immediate) {finish(); return;}
    if (closing || disposed) return;
    closing = true;
    if (!movable() || !trigger.isConnected) {finish(); return;}
    const current = flight.hidden ? hero : flight, from = current.getBoundingClientRect(), to = trigger.getBoundingClientRect();
    const matrix = new DOMMatrixReadOnly(getComputedStyle(svg(current)).transform);
    const angle = Math.max(0,Math.atan2(matrix.b,matrix.a)*180/Math.PI);
    const font = getComputedStyle(label(current)).fontSize, endFont = getComputedStyle(label(trigger)).fontSize;
    cancel();
    sheet.dataset.returning = ""; detail.inert = true; hero.style.visibility = "hidden"; flight.hidden = false;
    Object.assign(flight.style,geometry(to));
    const returning = animate(flight,[geometry(from),geometry(to)],300);
    animate(svg(flight),[{transform:"rotate("+angle+"deg)"},{transform:"rotate(0deg)"}],300,{fill:"forwards"});
    animate(label(flight),[{fontSize:font},{fontSize:endFont}],300);
    sheet.focus({preventScroll:true}); returning.finished.then(finish,()=>{});
  }
  delete sheet.dataset.returning;
  detail.inert = false;
  flight.hidden = true;
  hero.style.visibility = "";
  sheet.showModal(); trigger.style.visibility = "hidden";
  const to = sheet.getBoundingClientRect(), orb = hero.getBoundingClientRect();
  if (movable()) {
    const target = geometry({left:orb.left-to.left-sheet.clientLeft,top:orb.top-to.top-sheet.clientTop,width:orb.width,height:orb.height});
    const start = getComputedStyle(svg(trigger)).transform, radius = getComputedStyle(sheet).borderRadius;
    const fromFont = getComputedStyle(label(trigger)).fontSize, toFont = getComputedStyle(label(hero)).fontSize;
    flight.hidden = false; hero.style.visibility = "hidden";
    Object.assign(flight.style,target);
    const shell = animate(sheet,[{...geometry(origin),borderRadius:"50%"},{...geometry(to),borderRadius:radius}],480);
    animate(flight,[geometry({left:0,top:0,width:origin.width,height:origin.height}),target],480);
    animate(svg(flight),[{transform:start==="none"?"rotate(0deg)":start},{transform:"rotate(120deg)"}],480,{easing:"cubic-bezier(.4,0,.16,1)",fill:"forwards"});
    animate(label(flight),[{fontSize:fromFont},{fontSize:toFont}],480,{fill:"forwards"});
    animate(detail,[{opacity:0,transform:"translateY(18px)"},{opacity:1,transform:"translateY(0)"}],280,{delay:145,fill:"backwards"});
    shell.finished.then(()=>{if (!closing) settle();},()=>{});
  }
  window.addEventListener("resize",interrupt); desktop.addEventListener("change",interrupt);
  reduced.addEventListener("change",interrupt); document.addEventListener("visibilitychange",interrupt);
  sheet.querySelector<HTMLButtonElement>("button")?.focus({preventScroll:true});
  return {close,dispose};
}
