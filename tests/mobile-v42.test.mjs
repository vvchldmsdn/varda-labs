import assert from 'node:assert/strict'
import {test} from 'node:test'
import {movementPreview,recentHeat,ringColor,stepDelta} from '../src/lib/mobile-v42.ts'

test('rank by percentage, leave inputs unchanged',()=>{
 for(const xs of [[-5,-1,-2],[.3,6,8],[2,-5,0]]){
 const rows=xs.map((returnPct,i)=>({key:String(i),returnPct}))
 const m=movementPreview(rows)
 assert.equal(m.right.returnPct,Math.max(...xs))
 assert.equal(m.left.returnPct,Math.min(...xs))
 assert.deepEqual(rows.map(r=>r.returnPct),xs)
 }
})
test('empty, missing, equal or single return',()=>{
 const x=movementPreview([{key:'A',returnPct:null},{key:'B',returnPct:0}])
 assert.equal(x.left,null);assert.equal(x.right.key,'B');assert.equal(x.unchanged,1)
 assert.equal(movementPreview([]).right,null)
 const y=movementPreview([{key:'a',returnPct:2},{key:'b',returnPct:2}])
 assert.deepEqual(y.sorted.map(row=>row.key),['a','b'])
 assert.notEqual(y.right.key,y.left.key)
})
test('sparse heatmap, no fabricated observations',()=>{
 const h=recentHeat({dates:['a','b','c'],rows:[{cells:[{date:'c',changePct:0},{date:'a',changePct:-1}]}]},7)
 assert.deepEqual(h.rows[0].values,[-1,null,0])
})
test('won differences and stable key',()=>{
 assert.equal(stepDelta(110.1,97.9),12);assert.equal(stepDelta(50,null),null)
 assert.equal(ringColor('A'),['B','A'].map(ringColor)[1])
})
