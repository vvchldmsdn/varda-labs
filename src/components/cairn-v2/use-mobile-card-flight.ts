"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { lockBackground } from "./beta-dialog";
import { useReducedEffects } from "./use-home-theme";
import type { ExpansionOrigin } from "./beta-dialog";

type Options = {
  dialog: RefObject<HTMLDialogElement | null>;
  origin: ExpansionOrigin;
  source: HTMLElement;
  kind: "movement" | "investment";
  ready?: boolean;
  onClosed: () => void;
};
function box(r: DOMRect) {
  return {left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"};
}

// Only the in-flight copy is positioned on the viewport. React retains the
// original content, focus and scroll state in its slot throughout the flight.
export function useMobileCardFlight({dialog, origin, source, kind, ready=true, onClosed}: Options) {
  const [reduced] = useReducedEffects();
  const controller = useRef<{close:()=>void; settle:()=>void} | null>(null);
  const latest = useRef(onClosed);
  useLayoutEffect(()=>{latest.current=onClosed;},[onClosed]);
  useLayoutEffect(()=>{
    const host=dialog.current;
    if(!host || !ready) return;
    const investor=kind==="investment";
    const cardSource=!investor || source.matches("[data-beta-card=contribution]");
    const mq=matchMedia("(prefers-reduced-motion:reduce)");
    const motion=()=>cardSource && !mq.matches && !host.closest("[data-reduced=true]") && document.documentElement.dataset.motion!=="reduced" && !document.hidden;
    const lock=lockBackground();
    const oldVisibility=source.style.visibility;
    const activeCard=()=>host.querySelector<HTMLElement>('[data-flight-card][data-current="true"]');
    let animations:Animation[]=[];
    let proxy:HTMLElement|null=null;
    let hiddenCard:HTMLElement|null=null;
    let closing=false, finished=false;
    const finish=()=>{
      if (finished) return;
      finished=true;
      latest.current();
    };
    const animate=(el:Element,frames:Keyframe[],timing:KeyframeAnimationOptions)=>{
      const effect=el.animate(frames,timing); animations.push(effect); return effect;
    };
    const settle=()=>{
      for(const effect of animations) {effect.onfinish=null;effect.cancel();}
      animations=[];proxy?.remove();proxy=null;
      if(hiddenCard){hiddenCard.style.visibility="";hiddenCard=null;}
    };
    function focusClose() {
      if (!closing && document.activeElement === host) activeCard()?.querySelector<HTMLElement>("[data-dialog-close]")?.focus({preventScroll:true});
    }
    function layer(card:HTMLElement) {
      const flight=card.cloneNode(true) as HTMLElement;
      flight.inert=true;flight.setAttribute("aria-hidden","true");flight.removeAttribute("data-flight-card");
      for(const node of [flight,...flight.querySelectorAll("[id]")])node.removeAttribute("id");
      Object.assign(flight.style,{position:"fixed",inset:"auto",margin:"0",zIndex:"10",overflow:"hidden",maxWidth:"none",maxHeight:"none",minHeight:"0",pointerEvents:"none"});
      host!.append(flight);
      proxy=flight;hiddenCard=card;card.style.visibility="hidden";
      return flight;
    }
    function echo(flight:HTMLElement, rect:DOMRect) {
      const copy=source.cloneNode(true) as HTMLElement;
      for(const node of [copy,...copy.querySelectorAll("[id]")])node.removeAttribute("id");
      copy.inert=true;copy.setAttribute("aria-hidden","true");copy.removeAttribute("data-v38-press");
      Object.assign(copy.style,{visibility:"visible",position:"absolute",inset:"0 auto auto 0",width:rect.width+"px",height:rect.height+"px",pointerEvents:"none",border:0,boxShadow:"none",background:"transparent",backdropFilter:"none",transform:"none"});
      flight.append(copy);return copy;
    }
    function close() {
      if(closing)return;
      closing=true;
      const card=activeCard();
      const current=proxy?.getBoundingClientRect() ?? card?.getBoundingClientRect();
      settle();host!.dataset.returning="true";
      const end=source.getBoundingClientRect();
      if(!card||!current||!end.width||!motion()){finish();return;}
      const flight=layer(card),duration=300;
      const startRadius=getComputedStyle(card).borderRadius;
      const endRadius=getComputedStyle(source).borderRadius;
      Object.assign(flight.style,box(end),{borderRadius:endRadius});
      for(const child of flight.children)animate(child,[{opacity:1},{opacity:0}],{duration:150,fill:"forwards"});
      const preview=echo(flight,end);
      animate(preview,[{opacity:0},{opacity:0,offset:investor?.28:.25},{opacity:1,offset:investor?.78:.8},{opacity:1}],{duration,easing:"linear",fill:"both"});
      const remaining=host!.querySelector('[data-flight-scene]');
      if(remaining)animate(remaining,[{opacity:1},{opacity:0}],{duration:160,fill:"both"});
      const result=animate(flight,[{...box(current),borderRadius:startRadius},{...box(end),borderRadius:endRadius}],{duration,easing:"cubic-bezier(.22,.8,.25,1)",fill:"both"});
      result.onfinish=finish;
    }
    host.removeAttribute("data-returning");
    host.showModal();
    const card=activeCard();
    const sourceRect=source.getBoundingClientRect();
    const from=origin.rect;
    const held=from.width < sourceRect.width*.99;
    const radius=getComputedStyle(source).borderRadius;
    if (cardSource) source.style.setProperty("visibility","hidden");
    if(card && motion() && from.width && !card.querySelector('[aria-invalid=true],[role=alert]')){
      const to=card.getBoundingClientRect(), endRadius=getComputedStyle(card).borderRadius;
      const flight=layer(card);
      Object.assign(flight.style,box(to));
      const scale=investor?.96:.964;
      const pressed=new DOMRect(sourceRect.x+sourceRect.width*(1-scale)/2,sourceRect.y+sourceRect.height*(1-scale)/2+(investor?0:1),sourceRect.width*scale,sourceRect.height*scale);
      const lifted=new DOMRect(to.left-(investor?1.5:to.width*.003),to.top-7,to.width+(investor?3:to.width*.006),to.height+(investor?5:4));
      const frames:Keyframe[]=[{...box(from),borderRadius:radius,offset:0,easing:"cubic-bezier(.2,.75,.3,1)"}];
      if(!held)frames.push({...box(pressed),borderRadius:radius,transform:investor?"rotate(-.6deg)":"none",offset:investor?.16:.17,easing:"cubic-bezier(.18,.76,.2,1)"});
      frames.push({...box(lifted),borderRadius:endRadius,transform:investor?"rotate(.18deg)":"none",offset:investor?.77:.76,easing:"cubic-bezier(.4,0,.2,1)"},{...box(to),borderRadius:endRadius,transform:"none",offset:1});
      const duration=held?460:490;
      for(const child of flight.children)animate(child,[{opacity:0,transform:"translateY(12px)"},{opacity:1,transform:"none"}],{duration:270,delay:held?105:150,fill:"backwards"});
      const preview=echo(flight,sourceRect);
      animate(preview,[{opacity:1},{opacity:1,offset:investor?.52:.35},{opacity:0}],{duration:280,easing:"linear",fill:"forwards"});
      const activity=host.querySelector('[data-flight-actions]');
      if(activity)animate(activity,[{opacity:0,transform:"translateY(14px)"},{opacity:1,transform:"none"}],{duration:230,delay:225,fill:"backwards"});
      animate(flight,frames,{duration,easing:"linear"}).onfinish=()=>{settle();focusClose();};
    }
    // The close control is focused once the actual card is revealed. During
    // a flight the dialog itself owns focus; Escape and backdrop remain usable.
    host.focus({preventScroll:true});
    if (!proxy) focusClose();
    const resize=()=>{settle();if(closing)finish();else focusClose();};
    window.addEventListener("resize",resize);mq.addEventListener("change",resize);
    document.addEventListener("visibilitychange",resize);
    controller.current={close,settle:resize};
    return ()=>{
      controller.current=null;finished=true;
      window.removeEventListener("resize",resize);mq.removeEventListener("change",resize);
      document.removeEventListener("visibilitychange",resize);
      settle();
      if (cardSource) source.style.setProperty("visibility",oldVisibility);
      host.close();lock();
      if(origin.trigger.isConnected) origin.trigger.focus({preventScroll:true});
    };
  },[dialog,origin,source,kind,ready]);
  useLayoutEffect(()=>{if(reduced)controller.current?.settle();},[reduced]);
  return useCallback(()=>controller.current?.close(),[]);
}

