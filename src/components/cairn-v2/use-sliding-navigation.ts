"use client";

import { useEffect, useRef, useState, type PointerEvent, type MouseEvent } from "react";

type Edge = "left" | "right";
type Gesture = {id:number; x:number; y:number; distance:number; axis?:"x"|"y"};
const storageKey = "cairn:nav-folded";

// Leave taps with the link or trade button. Capture only after horizontal intent.
export function useSlidingNavigation() {
  const nav = useRef<HTMLElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<Gesture | null>(null);
  const blockClick = useRef(false);
  const [edge,setEdge] = useState<Edge|null>(null);
  useEffect(()=>{
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved==="left" || saved==="right" || saved==="1")
        queueMicrotask(()=>setEdge(saved==="left"?"left":"right"));
    } catch {}
  },[]);
  function settle(next:Edge|null,keyboard=false) {
    setEdge(next);
    try {sessionStorage.setItem(storageKey,next??"0");} catch {}
    if(keyboard) requestAnimationFrame(()=>{
      const target=next ? grip.current : nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
      target?.focus({preventScroll:true});
    });
  }
  function reset() {
    drag.current=null;
    nav.current?.style.removeProperty("--nav-x");
    nav.current?.removeAttribute("data-sliding");
  }
  useEffect(()=>{
    window.addEventListener("resize",reset);
    window.addEventListener("blur",reset);
    return ()=>{window.removeEventListener("resize",reset);window.removeEventListener("blur",reset);};
  },[]);
  function down(e:PointerEvent<HTMLElement>) {
    if(!e.isPrimary || e.button!==0 || !nav.current || document.querySelector("dialog[open]")) return;
    blockClick.current=false;
    const distance=(window.innerWidth+nav.current.offsetWidth)/2 + 16;
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,distance};
  }
  function move(e:PointerEvent<HTMLElement>) {
    const g=drag.current,bar=nav.current;
    if(!g || g.id!==e.pointerId || !bar)return;
    const x=e.clientX-g.x,y=e.clientY-g.y;
    if(!g.axis && Math.max(Math.abs(x),Math.abs(y))>=7) {
      g.axis=Math.abs(x)>Math.abs(y)*1.2 ? "x":"y";
      blockClick.current=true;
      if(g.axis==="x")e.currentTarget.setPointerCapture(e.pointerId);
    }
    if(g.axis!=="x")return;
    const lo=edge==="right"?0:-g.distance,hi=edge==="left"?0:g.distance;
    const offset=edge==="right"?hi:edge==="left"?lo:0;
    bar.dataset.sliding="";
    bar.style.setProperty("--nav-x",Math.max(lo,Math.min(hi,offset+x))+"px");
  }
  function up(e:PointerEvent<HTMLElement>) {
    const g=drag.current;
    if(!g || g.id!==e.pointerId)return;
    const dx=e.clientX-g.x;
    if(g.axis==="x" && Math.abs(dx)>=Math.min(64,g.distance*.16)){
      if(!edge)settle(dx<0?"left":"right");
      else if(edge==="left"?dx>0:dx<0)settle(null);
    }
    reset();
  }
  const gestures={
    onPointerDown:down,onPointerMove:move,onPointerUp:up,
    onPointerCancel:reset,onLostPointerCapture:(e:PointerEvent<HTMLElement>)=>{if(e.target===e.currentTarget)reset();},
    onClickCapture:(e:MouseEvent<HTMLElement>)=>{
      if(e.detail && blockClick.current){e.preventDefault();e.stopPropagation();}
      blockClick.current=false;
    },
  };
  return {nav,grip,gestures,edge,settle};
}
