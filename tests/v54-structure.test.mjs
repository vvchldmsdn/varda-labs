import test from "node:test";
import assert from "node:assert/strict";
import { constellation, strongest } from "../src/lib/cairn-v2/structure-layout.ts";
import { parseBetaRiskWindow } from "../src/lib/beta-risk-window.ts";

test("21 is a separate short window, not a relaxation of the matrix contract", () => {
  assert.equal(parseBetaRiskWindow("21"), 21);
  for (const value of ["20","22","29","021","21.0",["21"],"253"]) assert.equal(parseBetaRiskWindow(value),null);
});
test("only observed pairs can form links and a meaningful inverse can take third place",()=>{
  assert.deepEqual(strongest([1,.7,.9,.65,-.23,-.22,null],0).map(x=>x.index),[2,1,4]);
  assert.deepEqual(strongest([null,null,0,NaN],0),[]);
  assert.deepEqual(strongest([1,.9,.8,.7,-.15],0).map(x=>x.index),[1,2,3]);
});
test("selection is independent of placement and bubble area tracks exposure",()=>{
  const data=[{weight:60},{weight:25},{weight:15}];
  const matrix=[[1,.7,null],[.7,1,null],[null,null,null]];
  const nodes=constellation(data,matrix);
  assert.deepEqual(nodes,constellation(data,matrix));
  assert.equal(nodes[0].rad/nodes[2].rad,2);
  for(const node of nodes) {
    assert.ok(node.x>=node.rad && node.x+node.rad<=344);
    assert.ok(node.y>=node.rad && node.y+node.rad<=306);
  }
  assert.throws(()=>constellation(Array(25).fill(data[0]),[]),/limit/);
});
