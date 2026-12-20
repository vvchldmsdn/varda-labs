// Offline research only. One input per verified flow, denominated in KRW.
// Purchases/sales use actual total outlay/net proceeds, never a second fee.
import {Decimal} from "../../src/lib/money.ts";

const signs = {opening:-1,buy:-1,expense:-1,sale:1,income:1,closing:1};
export function researchXirr(events,{iterations=160}={}) {
  const grouped = new Map();
  for (const {date,kind,amount} of events) {
    if (!Object.hasOwn(signs,kind) || amount == null || !Number.isFinite(Number(amount)) ||
        !/^\d+(?:\.\d+)?$/.test(String(amount)) || !/^\d{4}-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) return {status:"missing"};
    const day = Date.parse(date)/86400000;
    grouped.set(day,(grouped.get(day)??Decimal.from(0)).add(Decimal.from(amount).mul(signs[kind])));
  }
  const list = [...grouped].sort(([a],[b])=>a-b).filter(([,v])=>v.compare(0)!==0);
  if (list.length<2 || !list.some(([,v])=>v.compare(0)>0) || !list.some(([,v])=>v.compare(0)<0)) return {status:"insufficient"};
  const days = list.at(-1)[0]-list[0][0];
  if (days<30) return {status:"short",days};
  // Isolate every monotone interval in log(1+r). The derivative of a
  // normalized exponential sum has one fewer term. Scale before summing.
  function solve(terms,depth=0) {
    const changes=terms.slice(1).filter(([,v],i)=>Math.sign(v)!==Math.sign(terms[i][1])).length;
    if (!changes) return [];
    if (depth>32) throw Error("complex");
    const norm=terms.map(([t,v])=>[t-terms[0][0],v]);
    function npv(x) {
      const offset = x<0 ? norm.at(-1)[0] : 0;
      let sum=0,size=0;
      for (const [t,v] of norm) {
        const scaled = v*Math.exp(-(t-offset)*x);
        sum+=scaled;size+=Math.abs(scaled);
      }
      if (!Number.isFinite(sum/size)) throw Error("overflow");
      return sum/size;
    }
    // Choose tails where the first / last dated term provably dominates.
    const sum=norm.reduce((s,[,v])=>s+Math.abs(v),0);
    const low=-Math.log(2*sum/Math.abs(norm.at(-1)[1]))/(norm.at(-1)[0]-norm.at(-2)[0]);
    const high=Math.log(2*sum/Math.abs(norm[0][1]))/norm[1][0];
    const stationary=changes===1?[]:solve(norm.slice(1).map(([t,v])=>[t,-t*v]),depth+1);
    const bounds=[low,...stationary.filter(v=>v>low&&v<high),high];
    const found=[];
    for (let n=1;n<bounds.length;n++) {
      let a=bounds[n-1], b=bounds[n];
      const left=npv(a), right=npv(b);
      if (Math.abs(right)<1e-12) throw Error("ambiguous_extremum");
      if (Math.abs(left)<1e-12 || left*right>0) continue;
      let i=0;
      while (b-a>1e-13) {
        if (++i>iterations) throw Error("iterations");
        const mid=(a+b)/2;
        if (npv(mid)*left>0) a=mid;else b=mid;
      }
      found.push((a+b)/2);
    }
    return found;
  }
  try {
    const rates=solve(list.map(([d,v])=>[(d-list[0][0])/365,v.toNumber()])).map(Math.expm1);
    if (rates.some(r=>!Number.isFinite(r)||r<=-1)) return {status:"unresolved"};
    if (!rates.length) return {status:"no_solution"};
    return rates.length>1 ? {status:"multiple",rates} : {status:"ready",rate:rates[0],days};
  } catch {return {status:"unresolved"};}
}
