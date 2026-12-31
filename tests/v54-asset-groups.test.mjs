import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { groupHoldings, previewGroupSplit, projectHoldingGroupKeys, trackedHoldingTargets } from "../src/lib/cairn-v2/asset-groups.ts";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const scopes = [{ key:"portfolio:core",label:"장기" }, { key:"portfolio:etf",label:"ETF" }];
const rows = [
  { accountId:"a",assetId:"1",key:"a1",account:"연금",ticker:"ABC",weight:40,rawValue:400,target:35,unit:"원" },
  { accountId:"b",assetId:"2",key:"b2",account:"일반",ticker:"ABC",weight:30,rawValue:300,target:25,unit:"원" },
  { accountId:"a",assetId:"3",key:"a3",account:"연금",ticker:"XYZ",weight:20,rawValue:200,target:30,unit:"원" },
  { accountId:"c",assetId:"4",key:"c4",account:"개인",ticker:"DEF",weight:10,rawValue:100,target:10,unit:"원" },
];
const member = (groupId, targetId) => ({groupId, targetId});

test("tracked targets require a complete one-to-one account and held-ID join, including zero", () => {
  const pos = [{accountId:"a",id:"1"},{accountId:"b",id:"2"}];
  const policy = {state:"ready", projection:{status:"applied"},provenance:{scopeKey:"all"},
    rows:pos.map((heldIdentity,i)=>({heldIdentity,ticker:"ABC",key:"plan-"+i,effectiveTargetPct:i ? 65 : 35}))};
  const read=(patch={},p=pos,complete=true)=>trackedHoldingTargets({...policy,...patch},p,complete);
  assert.deepEqual([60-read().get("1"),40-read().get("2")],[25,-25]);
  assert.equal(read({rows:[{...policy.rows[0],effectiveTargetPct:0},policy.rows[1],{plannedOnly:true}]}).get("1"),0);
  assert.equal(read({provenance:{scopeKey:"account:a"}}).size,0);
  assert.equal(read({},[{...pos[0],accountId:"b"},pos[1]]).size,0);
  assert.equal(read({rows:[policy.rows[1],policy.rows[1]]}).size,0);
  assert.equal(read({rows:[policy.rows[0]]}).size,0);
  assert.equal(read({state:"partial"}).size,0);
  assert.equal(read({projection:{status:"partial"}}).size,0);
  assert.equal(read({},pos,false).size,0);
});
const membership = projectHoldingGroupKeys(rows.map(r => ({ id:r.assetId,accountId:r.accountId })),scopes,{
  accountMemberships:[member("core","a"),member("etf","unrelated")],
  assetMemberships:[member("core","1"),member("etf","1"),member("etf","2"),member("archived","4"),member("core","outside")],
});

test("group membership is scoped, de-duplicates account plus asset membership and keeps shared holdings once", () => {
  assert.deepEqual(membership, {"a:1":["portfolio:core","portfolio:etf"],"b:2":["portfolio:etf"],"a:3":["portfolio:core"]});
  const groups = groupHoldings(rows, scopes, membership);
  assert.deepEqual(groups.map(g => [g.members.map(r=>r.key),g.weight,g.target,g.rawValue,g.exclusive]),[
    [["a3"],20,30,200,true], [["b2"],30,25,300,true], [["a1"],40,35,400,false], [["c4"],10,10,100,false],
  ]);
  assert.equal(groups.reduce((n,g)=>n+g.weight,0),100);
  assert.equal(groupHoldings([...rows, rows[0]],scopes,membership),null);
});

test("unknown membership, missing valuation and a real zero are distinct from an empty group list", () => {
  assert.equal(groupHoldings(rows,scopes,null),null);
  const [ungrouped] = groupHoldings(rows,[],undefined);
  assert.deepEqual([ungrouped.weight,ungrouped.target,ungrouped.rawValue],[100,100,1000]);
  const missing = {...rows[1],rawValue:null,weight:null,target:null};
  const empty = {...rows[2],rawValue:0,weight:0,target:0};
  const [partial] = groupHoldings([rows[0],missing,empty],[],undefined);
  assert.deepEqual([partial.rawValue,partial.weight,partial.target,partial.partial],[400,40,null,true]);
  const [zero] = groupHoldings([empty],[],undefined);
  assert.deepEqual([zero.rawValue,zero.weight,zero.target,zero.partial],[0,0,0,false]);
  const [unknown] = groupHoldings([{...missing,accountId:null}],scopes,membership);
  assert.deepEqual([unknown.unknown,unknown.rawValue,unknown.weight],[true,null,null]);
});

test("hypothetical allocations conserve every won and never fill unavailable target or price inputs", () => {
  assert.deepEqual(previewGroupSplit(rows.slice(0,3),500000,"equal"),[166667,166667,166666]);
  assert.deepEqual(previewGroupSplit(rows,100,"target"),[35,25,30,10]);
  assert.deepEqual(previewGroupSplit([{rawValue:900,target:50},{rawValue:100,target:50}],100,"gap"),[0,100]);
  assert.equal(previewGroupSplit([{rawValue:null,target:10}],100,"gap"),null);
  assert.equal(previewGroupSplit([{rawValue:10,target:null}],100,"target"),null);
  assert.equal(previewGroupSplit([{rawValue:10,target:0}],100,"target"),null);
  assert.deepEqual(previewGroupSplit([{rawValue:null,target:null}],100,"equal"),[100]);
  assert.equal(previewGroupSplit(rows,0,"equal"),null);
});

test("group search includes tickers and names, with independent account labels and scoped editor links", async () => {
  const [ui, workbench] = await importUiWithPorts([
    "src/components/cairn-v2/mobile-asset-groups.tsx","src/components/cairn-v2/management-workbench.tsx"
  ], {
    "next/link": { default: ({href,children})=>createElement("a",{href},children) },
    "@/components/cairn-v2/v16-holding-read": { HoldingDetailDialog:()=>null },
  });
  const context = {mode:"domain",scope:"account:a",currency:"KRW",fixture:"standard"};
  const view = {domain:{scopes,currentValuePresentation:{groupKeysByHolding:membership}}};
  const model = ui.assetGroupModel(rows,view,context,k=>k);
  const render = term => renderToStaticMarkup(createElement(ui.AssetGroups,{
    model,view,context,term,epoch:"test",rememberList:()=>{},selectHolding:()=>{},openGroups:[],toggleGroup:()=>{},
  }));
  const html = render("abc");
  assert.match(html,/ABC \(연금\)/);
  assert.match(html,/ABC \(일반\)/);
  assert.match(html,/장기 ∩ ETF/);
  assert.doesNotMatch(html,/XYZ|DEF/);
  assert.match(html,/scope=portfolio%3Acore/);
  assert.match(html,/groupEditor=etf/);
  assert.match(render("장기"),/XYZ/);
  assert.match(render("absent"),/일치하는 그룹이 없어요/);
  const url = new URL(ui.groupEditorHref(context,"test"),"https://test.invalid");
  assert.equal(url.searchParams.get("groupEditor"),"create");
  assert.equal(url.searchParams.get("scope"),"account:a");
  assert.equal(url.searchParams.get("currency"),"KRW");
  assert.equal(url.searchParams.get("_betaRead"),"test");
  const work = initialItem => renderToStaticMarkup(createElement(workbench.ManagementWorkbench,{
    items:scopes.map(s => ({id:s.key.slice(10),name:s.label,group:"groups",meta:"",content:s.label})),
    label:"그룹",create:"신규",initialItem,
  }));
  assert.match(work("etf"),/value="etf" selected=""/);
  assert.match(work("create"),/value="create" selected=""/);
});

test("returning from another group keeps the source scope's tab and expanded group, without crossing bindings", async () => {
  const { ResearchPosition } = await import("../src/components/cairn-v2/research-position.ts");
  const positions = new ResearchPosition();
  const first = {key:"bound-a/all",tab:"groups",openGroups:["group:1"],groupSelection:"group:1",query:"abc"};
  positions.saveAssets(first);
  positions.saveAssets({key:"bound-a/portfolio:core",tab:"holdings"});
  assert.equal(positions.assetFilters("bound-b/all"),undefined);
  assert.deepEqual(positions.assetFilters(first.key),first);
  for (let i=0;i<8;i++) positions.saveAssets({key:String(i),tab:"holdings"});
  assert.equal(positions.assetFilters(first.key),undefined);
});
