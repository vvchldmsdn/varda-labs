import { isBetaRiskCount } from "./beta-risk-window.ts"

type Move = { key: string; returnPct: number | null }
export function movementPreview<T extends Move>(rows: readonly T[]) {
  const sorted = [...rows].sort((a,b) => {
    const x = a.returnPct, y = b.returnPct
    if (x == null || !Number.isFinite(x)) return y == null || !Number.isFinite(y) ? 0 : 1
    return y == null || !Number.isFinite(y) ? -1 : y-x
  })
  const valid = sorted.filter(row => Number.isFinite(row.returnPct))
  return {
    sorted,
    right: valid[0] ?? null,
    left: valid.length > 1 ? valid[valid.length-1] : null,
    rising: valid.filter(i => i.returnPct! > 0).length,
    falling: valid.filter(i => i.returnPct! < 0).length,
    unchanged: valid.filter(i => i.returnPct === 0).length,
  }
}

// A date can be absent for one holding. Never turn it into a flat day.
export function recentHeat<T extends { cells: readonly {date: string; changePct: number | null}[] }>(
  history: {dates:readonly string[];rows:readonly T[]}, days: 7|14,
) {
  const dates = history.dates.slice(-days)
  const rows = history.rows.map(row=>{
    const cells = new Map(row.cells.map(c=>[c.date,c.changePct]))
    return { row, values:dates.map(date=>{
      const value=cells.get(date)
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    }) }
  })
  return {dates,rows}
}

// The same instrument key keeps its color after sorting and filtering.
export function ringColor(instrumentKey:string) {
  let index=0
  for (const ch of instrumentKey) index=(index*31+ch.codePointAt(0)!)>>>0
  return 'var(--ring-'+(index%10)+',currentColor)'
}

export function stepDelta(current:number|null|undefined,previous:number|null|undefined) {
  return Number.isFinite(current) && Number.isFinite(previous)
    ? Math.round(current!)-Math.round(previous!) : null
}

// One controller per authenticated scope. Dispose it when scope or epoch changes.
export function riskController<T>(
  read:(days:number,signal:AbortSignal)=>Promise<T>,
  publish:(state:{days:number;status:"loading"}|{days:number;status:"ready";data:T}|{days:number;status:"error";error:unknown})=>void,
  delay=120
) {
  let sequence=0, timer:ReturnType<typeof setTimeout>|undefined, active:AbortController|undefined
  function cancel() {sequence++; clearTimeout(timer);active?.abort();active=undefined}
  return {
    cancel,
    request(days:number, immediate=false) {
      if(!isBetaRiskCount(days)) throw new RangeError("Expected 21 or 30-252 observations")
      cancel()
      const id=sequence
      publish({days,status:"loading"})
      timer=setTimeout(async()=>{
        if(id!==sequence)return
        const controller=new AbortController()
        active=controller
        try {
          const data=await read(days,controller.signal)
          if(id===sequence) publish({days,status:"ready",data})
        } catch(error) {
          if(id===sequence) publish({days,status:"error",error})
        }
      },immediate?0:delay)
    }
  }
}
