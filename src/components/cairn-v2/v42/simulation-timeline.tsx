"use client"
import { Button, Input } from "@/components/cairn-ui"
import * as React from "react"
export type TimelineProps={step:number;horizon:number;select:(step:number)=>void;date?:string|null;path?:number;median?:boolean;t?:(ko:string,en:string)=>string}
export function Dial46({min=0,max,value,onSelect,label,spoken,calendar=false,commit}: {min?:number;max:number;value:number;onSelect:(value:number)=>void;label:string;spoken:string;calendar?:boolean;commit?:()=>void}) {
  const length=Math.max(1,max-min)
  const ratio=(value-min)/length
  const stride = calendar?20:[1,2,3,5,7,10,14,21,30,60,90,180,365].find(n=>length/n<=12)??Math.ceil(length/12)
  const ticks = Math.floor((length-1)/stride)
  return <div className="scale46" style={{"--at":Math.max(0,Math.min(1,ratio))*100+'%'} as React.CSSProperties}>
    <div className="rail46" aria-hidden="true">
      <i/>
      <span className="marks46">{Array.from({length:ticks},(_,k)=>{
        const offset=(k+1)*stride
        return <em key={k} style={{left:offset/length*100+'%'}} data-done={value-min>=offset}/>
      })}</span>
      <b/>
    </div>
    <Input presentation="bare" type="range" min={min} max={max} step="1" aria-label={label}
      onPointerUp={commit} onPointerCancel={commit} onBlur={commit} onKeyUp={commit}
      aria-valuetext={spoken} value={value} onChange={ev=>onSelect(ev.currentTarget.valueAsNumber)}/>
  </div>
}

export function SimulationTimeline({step,horizon,select,date,path=0,median=false,t=(ko)=>ko}: TimelineProps) {
  const host=React.useRef<HTMLDivElement>(null)
  const stamp=date?t("가상 ","Sim. ")+date.replaceAll("-","."):""
  const label=median?t("분포 시점","Distribution step"):t("경로 시점","Path step")
  const name=median?t("전체 분포","Distribution"):t("경로 "+(path+1),"Path "+(path+1))
  const when=step===0?t("현재","Now"):t(step+"단계","Step "+step)
  React.useLayoutEffect(()=>{
    const node=host.current
    const wrap=node?.closest<HTMLElement>(".futureInline")
    const head=node?.closest("main")?.querySelector<HTMLElement>("[data-workspace-bar]")
    if(!node||!head||!wrap||node.closest("dialog"))return
    let frame=0,top=0
    const pin=()=>{
      frame=0
      const stuck=node.getBoundingClientRect().top<=top+.75
      if(stuck!==node.hasAttribute("data-pinned"))node.toggleAttribute("data-pinned",stuck)
    }
    const update=()=>{if(!frame)frame=requestAnimationFrame(pin)}
    const measure=()=>{
      top=head.offsetHeight
      node.style.setProperty("--future-header",top+"px")
      wrap.style.setProperty("--pinned-asset-top",top+node.offsetHeight+"px")
      pin()
    }
    const resize=new ResizeObserver(measure)
    resize.observe(head);resize.observe(node);measure()
    window.addEventListener("scroll",update,{passive:true})
    return ()=>{resize.disconnect();window.removeEventListener("scroll",update);cancelAnimationFrame(frame)}
  },[])
  function back(){
    const root=host.current?.closest("[data-mobile-reading]")
    const title=root?.querySelector("[data-fan-readout]")
    if(!root||!title)return
    const reduced=!!title.closest("[data-reduced=true]")||matchMedia("(prefers-reduced-motion:reduce)").matches
    root.querySelector<SVGSVGElement>("[data-fan-plot] svg")?.focus({preventScroll:true})
    title.scrollIntoView({block:"start",behavior:reduced?"instant":"smooth"})
  }
  return <div ref={host} className={"futureScrub scrub46"+(median?" medianBar44":"")} role="group" aria-label={t("가상 시점 이동","Simulation timeline")}>
    <div className="when46">
      <strong>{name}</strong>
      {!!date&&<time dateTime={date} title={t("가상 평일 · 휴장일 미반영","Simulated weekday · holidays not modeled")}>{stamp}</time>}
      <span className="step46">{when}</span>
      <Button variant="bare" type="button" className="futureBack" aria-label={t("선택한 시점의 그래프로 이동","Back to chart")} onClick={back}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 3.5v13h15M5.5 12l4-4 3 2.5 5-6"/>
        </svg>
      </Button>
    </div>
    <div className="timeline46">
      <Button variant="bare" type="button" disabled={step<=0} aria-label={t("이전 시점","Previous step")} onClick={()=>select(Math.max(0,step-1))}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.5" fill="none"><path d="M11 4L6 9l5 5"/></svg></Button>
      <Dial46 max={horizon} value={step} label={label} spoken={[when,stamp].filter(Boolean).join(" · ")} onSelect={select}/>
      <Button variant="bare" type="button" disabled={step>=horizon} aria-label={t("다음 시점","Next step")} onClick={()=>select(Math.min(horizon,step+1))}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.5" fill="none"><path d="M7 4l5 5-5 5"/></svg></Button>
    </div>
  </div>
}
