import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreWindow,validationWindows,summarizeWindows} from '../src/lib/forecast/account-validation.ts';

// Minimal isolated test fixtures. The implementation has no example account fallback.
const axis=Array.from({length:800},(_,i)=>new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10));
const stamp=(d,h=8)=>d+'T'+String(h).padStart(2,'0')+':00:00.000Z';
function data(h=63,n=252){
  const win=validationWindows(axis,axis.at(-1),h,n)[0];
  const {origin,end}=win;
  const scope={ownerScopeKey:'one/acct',snapshotId:'at-origin',calendarVersion:'c1',valuationVersion:'krw1',originKrw:100};
  const cutoffAt=stamp(origin),maturityAt=stamp(end),nextOpenAt=stamp(origin,15);
  const base={...win,...scope,kind:'ex-ante',modelVersion:'policy1',cutoffAt};
  const g={...base,asOf:maturityAt,nextOpenAt,maturityAt,axis,outcomeVersion:'close1'};
  const known={knownAt:cutoffAt,receivedAt:cutoffAt,revisionId:'1'};
  const f={...base,createdAt:stamp(origin,12),runId:'forecast1',medianPct:6,lower80Pct:-5,upper80Pct:10,mddP50Pct:9,
    evidence:{market:known,positions:known,parameters:known,macro:known}};
  const o={...scope,origin,outcomeVersion:'close1',rows:axis.slice(-(h+1)).map((serviceDate,i)=>({
    serviceDate,finalizedAt:stamp(serviceDate),frozenKrw:i===h?110:i===2?90:100,accountGrowth:i===0?1:1.5
  }))};
  return {g,f,o};
}
test('63, 126 and experimental 252 steps roll back on supplied dates; unsupported horizon and duplicates rejected',()=>{
  for(const h of [63,126,252]){
    for(const n of [90,252,504]){
      const windows=validationWindows(axis,axis.at(-1),h,n);
      if (windows.length > 1) assert.equal(windows[1].end,windows[0].origin);
      assert.equal(axis.indexOf(windows[0].origin)-axis.indexOf(windows[0].start),n);
      const {g,f,o}=data(h,n);
      assert.equal(scoreWindow(g,f,o).status,'scored');
    }
  }
  assert.throws(()=>validationWindows(axis,axis.at(-1),251,90));
  assert.throws(()=>validationWindows([...axis,axis.at(-1)],axis.at(-1),63,90));
});
test('only frozen amounts affect coverage, median error and MDD; adjusted account can be unavailable',()=>{
  const {g,f,o}=data();
  const s=scoreWindow(g,f,o);
  assert.equal(s.status,'scored'); assert.equal(s.coverage80,1); assert.equal(s.accountPct,50);
  assert.ok(Math.abs(s.mddPct-10)<1e-10);
  assert.ok(Math.abs(s.medianErrorPctPoints-4)<1e-10);
  o.rows[1].accountGrowth=null;
  assert.deepEqual(scoreWindow(g,f,o),{...s,accountPct:null});
  o.rows.at(-1).frozenKrw=115;
  const t=scoreWindow(g,f,o);
  assert.equal(t.coverage80,0);
  assert.ok(Math.abs(t.intervalScore80PctPoints-65)<1e-10);
});
test('missing inputs and unfinished windows remain waiting; a date substitution is blocked',()=>{
  const {g,f,o}=data();
  assert.equal(scoreWindow({...g,asOf:f.createdAt},f,null).reason,'immature');
  assert.equal(scoreWindow(g,f,null).status,'waiting');
  assert.equal(scoreWindow(g,f,{...o,rows:o.rows.filter((_,i)=>i!==2)}).status,'waiting');
  o.rows[3].frozenKrw=null;assert.equal(scoreWindow(g,f,o).reason,'missing');
  o.rows[2].serviceDate=o.rows[1].serviceDate;assert.equal(scoreWindow(g,f,o).reason,'dates');
});
test('no late issuance or macro vintage, no switching account, snapshot or version',()=>{
  const {g,f,o}=data();
  for(const patch of [{createdAt:g.nextOpenAt},{ownerScopeKey:'other'},{snapshotId:'other'},{modelVersion:'later'},
    {kind:'retrospective'},{createdAt:g.origin},{medianPct:99}]){
    assert.equal(scoreWindow(g,{...f,...patch},o).status,'blocked');
  }
  assert.equal(scoreWindow(g,f,{...o,outcomeVersion:'v2'}).status,'blocked');
  for(const patch of [{knownAt:g.nextOpenAt},{receivedAt:g.nextOpenAt},{receivedAt:'invalid'}]){
    assert.equal(scoreWindow(g,{...f,evidence:{...f.evidence,macro:{...f.evidence.macro,...patch}}},o).reason,'vintage');
  }
});
test('retrospective runs remain separate and duplicate windows never double the sample',()=>{
  const {g,f,o}=data(),kind='retrospective';
  const s=scoreWindow(g,f,o),r=scoreWindow({...g,kind},{...f,kind,createdAt:g.asOf},o);
  assert.equal(r.status,'scored');assert.equal(r.kind,kind);
  assert.equal(summarizeWindows([s]).count,1);
  assert.equal(summarizeWindows([]),null);
  assert.throws(()=>summarizeWindows([s,r]));
  assert.throws(()=>summarizeWindows([s,{...s,runId:'anotherSeed'}]));
});
