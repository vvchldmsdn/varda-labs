import type {CloseEvidence} from "../../db/queries/tenant-simulation-history";
import type {SimulationReturnMatrixResult} from "../shared-domain/simulation-return-matrix-types";
import type {WeightAsset} from "../v54-weight-experiment";

export type Mark={price:number;fx:number;adjustment:number};
export function closeBasis(rows:CloseEvidence,matrix:SimulationReturnMatrixResult["matrix"],keys:string[]){
  if(!matrix.length)return null;
  const prices=new Map(rows.prices.map(p=>[[p.market,p.currency,p.ticker,p.priceDate].join("|"),p]));
  const rates=new Map(rows.fx.map(f=>[f.rateDate,Number(f.usdKrw)]));
  if(prices.size!==rows.prices.length||rates.size!==rows.fx.length)return null;
  const result:Mark[][]=[];
  for(let i=0;i<=matrix.length;i++){
    const row:Mark[]=[];
    const cells=new Map(matrix[Math.max(i-1,0)].cells.map(c=>[c.instrumentKey,c]));
    for(const key of keys){
      const cell=cells.get(key);
      const mark=i?cell?.current:cell?.previous;
      if(!mark?.sourcePriceDate||mark.status!=="ready")return null;
      const src=prices.get(key+"|"+mark.sourcePriceDate);
      const price=Number(src?.closePrice),adjustment=Number(src?.adjustedClosePrice)/price;
      const fx=src?.currency==="KRW"?1:Number(mark.sourceFxDate&&rates.get(mark.sourceFxDate));
      if(![price,fx,adjustment].every(v=>v>0&&Number.isFinite(v)))return null;
      row.push({price,fx,adjustment});
    }
    result.push(row);
  }
  return result;
}

export function matchesOpening(assets:WeightAsset[],row:Mark[]) {
  return assets.length===row.length&&assets.every((a,i)=>a.quantity!=null&&a.quantity>0&&
    Math.abs(a.quantity*row[i].price*row[i].fx-a.valueKrw)<=.5);
}

// A changed adjustment ratio is not proof of a split or dividend. Without
// action records, allow only the rounding range of two quoted closes.
export function comparableQuantity(a:Mark,b:Mark) {
  const ratio=b.adjustment/a.adjustment;
  if(!Number.isFinite(ratio)||ratio<=0)return false;
  const tolerance=(m:Mark)=>0.005/(m.price*m.adjustment);
  return Math.abs(ratio-1)<=Math.min(0.001,tolerance(a)+tolerance(b))+Number.EPSILON;
}

// Use unadjusted closes for held quantities. A discontinuity in the adjustment
// factor may be a split. Wait for corporate action evidence in that case.
export function frozenPath(assets:WeightAsset[],marks:Mark[][],opening:Mark[],capital:number) {
  if(!marks.length||!matchesOpening(assets,opening)||!matchesOpening(assets,marks[0])||
     opening.some((s,j)=>marks[0][j].price!==s.price||marks[0][j].fx!==s.fx))return null;
  const path=[1];
  for(let i=1;i<marks.length;i++){
    if(marks[i].length!==assets.length)return null;
    let value=0;
    for(const [j,p] of marks[i].entries()){
      if(!comparableQuantity(marks[i-1][j],p))return null;
      value+=assets[j].quantity!*p.price*p.fx;
    }
    if(!(value>0&&Number.isFinite(value)))return null;
    path.push(value/capital);
  }
  return path;
}
