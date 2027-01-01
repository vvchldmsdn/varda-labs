"use client";

import {useEffect, useLayoutEffect, type RefObject} from "react";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { useVisitSlot } from "./visit-context";
import type {ResearchPosition} from "./research-position";

export function workspaceScrollKey(pathname: string, context: Pick<BetaContext, "mode" | "scope" | "currency">) {
  return JSON.stringify([pathname,context.mode,context.scope,context.currency]);
}

export function useWorkspaceScroll(rootRef:RefObject<HTMLDivElement|null>, positions:ResearchPosition | undefined,
  identity:string, pathname:string, mobileWorkspace:string, ledger:boolean, pending:boolean) {
  const scroll = useVisitSlot<number>("scroll", {coordinates:true});
  // Show the same region in the inert preview and in the live screen.
  // Deep links and editor focus take precedence over saved coordinates.
  useLayoutEffect(() => {
    if (!scroll || location.hash) return;
    const y = scroll.read();
    if (y != null && y > 0) window.scrollTo({top:y,behavior:"instant"});
  },[scroll]);
  useEffect(()=>{
    if (pending || !positions) return;
    const leave=()=>{
      if (scroll) scroll.save(window.scrollY);
      positions.leave(identity,window.scrollY);
    };
    const clicking=(event:MouseEvent)=>{
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (link instanceof HTMLAnchorElement && link.origin===location.origin &&
          link.pathname!==pathname && link.pathname.startsWith("/beta") && !link.target) leave();
    };
    const traversing=()=>{ if (location.pathname!==pathname) leave(); };
    document.addEventListener("click",clicking,true);
    window.addEventListener("popstate",traversing,true);
    return ()=>{
      document.removeEventListener("click",clicking,true);
      window.removeEventListener("popstate",traversing,true);
    };
  },[pending,positions,identity,pathname,scroll]);
  useEffect(()=>{
    if (pending || !positions || (location.hash && location.hash!=="#trade-ledger" && location.hash!=="#choose-record-account")) return;
    let observer: ResizeObserver | undefined;
    let mask: MutationObserver | undefined;
    let timeout: number | undefined;
    function stop() {
      observer?.disconnect();
      mask?.disconnect();
      window.clearTimeout(timeout);
      for(const event of ["pointerdown","wheel","keydown"]) window.removeEventListener(event,stop);
    }
    const frame=requestAnimationFrame(()=>{
      const listY=positions.restore(mobileWorkspace,identity);
      const fallback=positions.take(identity) ?? listY;
      const y=scroll && !location.hash ? scroll.read() ?? fallback : fallback;
      if(y==null || y<=0) return;
      const restore = () => {
        // Ledger entries arrive above the editor. Waiting for those rows avoids
        // anchoring the browser to a control that will move when the list loads.
        const root=rootRef.current;
        if (!root?.isConnected || root.hasAttribute("data-beta-freshness-mask")) return;
        if (ledger &&
            !root.querySelector('#native-records[aria-busy="false"]')) return;
        window.scrollTo({top:y,behavior:"instant"});
        if (Math.abs(scrollY-y)<2) stop();
      }
      for(const event of ["pointerdown","wheel","keydown"]) window.addEventListener(event,stop,{passive:true});
      observer=new ResizeObserver(restore);
      observer.observe(document.body);
      mask=new MutationObserver(restore);
      if (rootRef.current) mask.observe(rootRef.current,{attributes:true,attributeFilter:["data-beta-freshness-mask"]});
      timeout=window.setTimeout(stop,10000);
      restore();
    });
    return ()=>{cancelAnimationFrame(frame);stop();};
  },[pending,positions,identity,mobileWorkspace,ledger,rootRef,scroll]);
}
