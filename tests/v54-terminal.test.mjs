import test from "node:test";
import assert from "node:assert/strict";
import { endTone, summarizeEnds } from "../src/components/cairn-v2/reused/terminal-paths.ts";

test("The final index wins even if the previous sign or display rounding differs", () => {
  const source = {kind:"all",paths:{pathCount:4,horizon:2,values:new Float64Array([
    100, 150, 99.999, 100, 80, 100.001, 100, 70, 100, 100, 150, 0,
  ])}};
  const result = summarizeEnds(source,2);
  assert.deepEqual(result.counts,{gain:1,loss:2,flat:1,missing:0});
  assert.deepEqual(result.ends.map(endTone),["loss","gain","flat","loss"]);
  assert.equal(summarizeEnds(source,1).counts.missing,4);
});
test("Do not approximate the endpoint from the last available sample", () => {
  const source = {kind:"sample",paths:[
    {pathIndex:77,points:[{stepIndex:4,indexValue:107}]},
    {pathIndex:19,points:[{stepIndex:3,indexValue:91}]},
    {pathIndex:22,points:[]},
    {pathIndex:1,points:[{stepIndex:4,indexValue:NaN}]},
  ]};
  assert.deepEqual(summarizeEnds(source,4),{ends:[107,null,null,null],counts:{gain:1,loss:0,flat:0,missing:3}});
  assert.equal(endTone(-1),"missing");
  assert.equal(endTone(undefined),"missing");
});
