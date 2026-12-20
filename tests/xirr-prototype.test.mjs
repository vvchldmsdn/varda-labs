import {test} from "node:test";
import assert from "node:assert/strict";
import {researchXirr} from "./helpers/xirr-prototype.mjs";

const flow=(days,kind,amount)=>({date:new Date(Date.UTC(2025,0,1+days)).toISOString().slice(0,10),kind,amount});
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9);

test("long interleaved purchases and distributions give a unique rate with a small independent XNPV",()=>{
  for (const target of [-0.21,0,0.09]) {
    const rows=[flow(0,"opening",100000)];
    let closing=100000*(1+target);
    for (let day=1;day<=120;day++) {
      const amount=day%2 ? -90 : 70;
      rows.push(flow(day,amount<0?"buy":"income",Math.abs(amount)));
      closing-=amount*(1+target)**((365-day)/365);
    }
    rows.push(flow(365,"closing",closing));
    const result=researchXirr(rows);
    assert.equal(result.status,"ready");
    near(result.rate,target);
    const npv=rows.reduce((sum,row)=>sum+
      (["opening","buy"].includes(row.kind)?-1:1)*row.amount/
      (1+result.rate)**((Date.parse(row.date)-Date.parse(rows[0].date))/86400000/365),0);
    assert.ok(Math.abs(npv)<1e-6);
    assert.equal(researchXirr(rows,{iterations:2}).status,"unresolved");
  }
});

test("opposite endpoint signs alone do not prove uniqueness",()=>{
  // -(1-z)(1-2z)(1-3z)
  const result=researchXirr([flow(0,"opening",1),flow(365,"sale",6),flow(730,"buy",11),flow(1095,"closing",6)]);
  assert.equal(result.status,"multiple");
  assert.equal(result.rates.length,3);
  result.rates.forEach((rate,index)=>near(rate,index));
});

test("XIRR for invested securities uses 365 days and aggregates payments with closing value",()=>{
  const result=researchXirr([flow(365,"income",500),flow(0,"opening",10000),flow(365,"closing",11000)]);
  assert.equal(result.status,"ready");near(result.rate,0.15);
  const rate=days=>researchXirr([flow(0,"opening",10000),flow(days,"buy",4950),flow(days,"expense",50),
    flow(365,"sale",2000),flow(365,"closing",14500)]).rate;
  near(rate(0),0.1);near(rate(365),0.15);
  near(researchXirr([flow(0,"opening",100),flow(730,"closing",81)]).rate,-0.1);
});
test("XIRR never selects a root from multiple, nonconverging, missing or unsupported cases",()=>{
  const input=[flow(0,"opening",100),flow(365,"sale",230),flow(730,"buy",132)];
  const result=researchXirr(input);
  assert.equal(result.status,"multiple");assert.equal(result.rates.length,2);
  near(result.rates[0],.1);near(result.rates[1],.2);
  assert.equal(researchXirr([...input.slice(0,2),flow(730,"buy",200)]).status,"no_solution");
  assert.equal(researchXirr(input,{iterations:1}).status,"unresolved");
  const n=1e12;
  for(const last of [n-1,n,n+1]) assert.equal(researchXirr([flow(0,"opening",n),
    flow(365,"sale",2*n),flow(730,"buy",last)]).status,"unresolved");
  for(const [event,status] of [[flow(10,"closing",120),"short"],[flow(0,"income",10),"insufficient"],
    [flow(365,"expense",120),"insufficient"],[flow(365,"closing",null),"missing"]])
    assert.equal(researchXirr([input[0],event]).status,status);
});
