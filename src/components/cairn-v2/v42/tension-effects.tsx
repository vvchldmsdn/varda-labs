"use client";
import { Button } from "@/components/cairn-ui";
import { useV42 } from "./mobile";
import React,{useRef,useLayoutEffect} from 'react'
import {X} from 'lucide-react'

// Only the inner surface is clipped. The pocket remains a real outside hit area.
export function Corner({label,action}: {label:string;action:()=>void}){
 const ref=useRef<HTMLButtonElement>(null)
 useLayoutEffect(()=>{
  const el=ref.current?.nextElementSibling
  if(!(el instanceof HTMLElement)) return
  const surface=el
  function fit(){
   const w=surface.offsetWidth,h=surface.offsetHeight
   if(!w||!h)return
   const d=['M',29,0,'H',w-84,'C',w-67,0,w-55,12,w-55,29,
    'C',w-55,45,w-46,54,w-29,54,'C',w-12,54,w,62,w,82,
    'V',h-29,'Q',w,h,w-29,h,'H',29,'Q',0,h,0,h-29,'V',29,'Q',0,0,29,0,'Z'].join(' ')
   surface.style.clipPath='path("'+d+'")'
  }
  const obs=new ResizeObserver(fit)
  obs.observe(el);fit()
  return ()=>{obs.disconnect(); surface.style.clipPath=""}
 },[])
 return <Button variant="bare" ref={ref} type="button" className="cornerX" aria-label={label} data-dialog-close="" onClick={action}><X size={21} strokeWidth={1.7} aria-hidden="true"/></Button>
}

// Keep the tab motion continuous when navigation remounts the shell.
let last:{x:number;v:number;s:number;u:number;bw:number}|null=null
export function useElasticTab(nav:React.RefObject<HTMLElement|null>,active:string){
 const enabled=useV42()
 useLayoutEffect(()=>{
  const bar=nav.current
  if(!bar||!enabled)return
  const reduce=matchMedia('(prefers-reduced-motion: reduce)')
  let frame=0,stamp=0
  const locate=()=>{
   const item=bar.querySelector<HTMLElement>('a[aria-current=page]')
   if(!item||!item.offsetWidth)return
   cancelAnimationFrame(frame)
   const bw=bar.clientWidth,w=item.offsetWidth,h=item.offsetHeight
   const tx=item.offsetLeft+w/2
   const still=reduce.matches||bar.closest('[data-reduced=true]')||bar.hasAttribute('data-edge')
   let {x,v,s,u}=last&&bw===last.bw&&!still?last:{x:tx,v:0,s:1,u:0}
   const target=()=>({x:tx,v:0,s:1,u:0,bw})
   const paint=()=>{
    last={x,v,s,u,bw}
    const sw=Math.min(w*1.86,Math.max(.76*w,w*s))
    const sx=Math.max(2,Math.min(x-sw/2,bw-sw-2))
    const sh=h*Math.min(1.064,1/Math.pow(sw/w,.4))
    bar.style.setProperty('--pill-x',sx+'px')
    bar.style.setProperty('--pill-w',sw+'px')
    bar.style.setProperty('--pill-h',sh+'px')
    bar.setAttribute('data-elastic','true')
   }
   const draw=(now:number)=>{
    if(!bar.isConnected)return
    let remaining=Math.min(.05,(now-stamp)*.001)
    stamp=now
    while(remaining>0){
     const dt=Math.min(.004,remaining)
     const gap=tx-x
     v+=(405*gap-32*v)*dt
     x+=v*dt
     const goal=1+Math.min(.74,Math.abs(v)/(w*9)) * Math.min(1,Math.abs(gap)/(.55*w))
     u+=(670*(goal-s)-17*u)*dt
     s+=u*dt;remaining-=dt
    }
    if(Math.abs(tx-x)<.045&&Math.abs(v)<.65&&Math.abs(1-s)<.002&&Math.abs(u)<.036){
      ;({x,v,s,u}=target());paint();return
    }
    paint()
    frame=requestAnimationFrame(draw)
   }
   stamp=performance.now()
   paint()
   frame=requestAnimationFrame(draw)
  }
  locate()
  const ob=new ResizeObserver(locate)
  ob.observe(bar)
  reduce.addEventListener('change',locate)
  return ()=>{cancelAnimationFrame(frame);ob.disconnect();bar.removeAttribute('data-elastic');reduce.removeEventListener('change',locate)}
 },[nav,active,enabled])
}
