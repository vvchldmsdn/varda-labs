type Slice = { weight: number };
const clamp = (v: number, l: number, h: number) => Math.max(l, Math.min(h, v));
export type Pair = number | null;
export function strongest(row: readonly Pair[], selected: number) {
  const ranked = row.flatMap((value, index) => value == null || !Number.isFinite(value) || index === selected || value === 0 ? [] : [{ index, value }])
    .sort((a,b) => Math.abs(b.value) - Math.abs(a.value));
  const edges = ranked.slice(0, 3);
  const inverse = ranked.find(item => item.value < -.15);
  if (inverse && edges.every(item => item.value >= 0)) edges[2] = inverse;
  return edges;
}

// Deterministic stress layout with a collision pass. Selection never moves a node.
export function constellation(items: readonly Slice[], matrix: readonly (readonly Pair[])[], w=344, h=306) {
  if (items.length > 24) throw new RangeError("layout limit");
  const nodes=items.map((v,i)=>{
    const rad=Math.sqrt(v.weight/100)*Math.min(w,h)*.247
    const a=(i+.13)*2.39996
    return {i,rad,pad:Math.max(rad+6,24),x:w*(.5+.26*Math.cos(a)),y:h*(.5+.29*Math.sin(a))}
  })
  if(nodes.length===1){nodes[0].x=w/2;nodes[0].y=h/2;return nodes}
  for(let t=0;t<175;t++){
    for(const a of nodes){
      for(let j=a.i+1;j<nodes.length;j++){
        const b=nodes[j],v=matrix[a.i][j]
        const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||.001
        const min=a.pad+b.pad+8
        const desired=v==null ? d : Math.max(min,Math.min(w,h)*(.074+.94*Math.sqrt((1-v)/2)))
        const step=d<min?(min-d)*.52:v!=null && t<135?(desired-d)*.22*(1-t/135)/Math.sqrt(nodes.length):0
        a.x-=dx/d*step;a.y-=dy/d*step;b.x+=dx/d*step;b.y+=dy/d*step
      }
    }
    for(const a of nodes){
      a.x=clamp(a.x,a.pad+3,w-a.pad-3);a.y=clamp(a.y,a.pad+3,h-a.pad-3)
    }
  }
  return nodes
}
