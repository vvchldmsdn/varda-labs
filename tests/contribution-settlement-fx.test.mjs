import assert from "node:assert/strict";
import { test } from "node:test";
import { sizeSettlementAccount } from "../src/lib/cairn-v2/contribution-settlement-sizing.ts";

const usdWallet = (aMinor,bMinor,assets,usdKrw,preferMinimalSupplement=false) =>
  sizeSettlementAccount({accountKey:"broker", a:{KRW:0,USD:aMinor}, b:{KRW:0,USD:bMinor},
    ordinaryLimitKrw:Math.ceil(bMinor*usdKrw/100), assets, usdKrw, preferMinimalSupplement});
const wonWallet = ({aKrw,bKrw,assets,usdKrw}) =>
  sizeSettlementAccount({accountKey:"broker", a:{KRW:aKrw,USD:0}, b:{KRW:bKrw,USD:0},
    ordinaryLimitKrw:bKrw, assets, usdKrw});
const nativeTotal = (plan,field) => plan.orders.reduce((sum,row)=>sum+row[field],0);

function whole(key, price, cap, ordinaryLimitKrw, priority = true) {
  return { key, currency:"USD", walletKey:"broker:USD", order:{kind:"whole", unitPrice:price},
    fee:{fixedMinor:0}, targetKrw:cap, maxPrincipalKrw:cap, priority, ordinaryLimitKrw };
}

test("one aggregate FX debit covers separately rounded USD orders and their fees", () => {
  const assets = ["x", "y"].map(key => ({...whole(key, 0.99, 1338, 0), fee:{fixedMinor:1}}));
  const basket = wonWallet({usdKrw:1338.5, aKrw:2677, bKrw:0, assets});
  assert.deepEqual(basket.orders.map(order => order.quantity), ["1","1"]);
  assert.equal(nativeTotal(basket,"spentMinor"), 200);
  assert.equal(basket.conversion.fromMinor, 2677);
  assert.equal(2677-basket.spentKrw, 0);
  assert.equal(basket.orders.reduce((sum,row) => sum + row.principalKrw + row.feeKrw, 0), 2677);
  assert.equal(wonWallet({usdKrw:1338.5, aKrw:2676, bKrw:0, assets}).orders.length, 1);
});

test("small separate won pools can jointly pay for one cent only on a mixed eligible holding", () => {
  const buy = asset => wonWallet({usdKrw:1338.5, aKrw:7, bKrw:7, assets:[asset]});
  const mixed = buy(whole("x", 0.01, 14, 14));
  assert.equal(nativeTotal(mixed,"spentMinor"), 1);
  assert.equal(mixed.conversion.fromMinor, 14);
  assert.equal(mixed.usedBKrw, 7);
  assert.equal(buy(whole("x", 0.01, 14, 7)).usedBKrw, 7);
  assert.equal(buy(whole("x", 0.01, 14, 6)), null);
  assert.equal(buy(whole("x", 0.01, 14, 0)), null);
  assert.equal(buy(whole("x", 0.01, 14, 14, false)), null);
});

test("mixed A and B reach a lot even when the first-ranked holding cannot trade", () => {
  const assets = [whole("x",100,130000,10000), whole("y",50,60000,12000)];
  const basket = wonWallet({usdKrw:1000, aKrw:40000, bKrw:30000, assets});
  assert.deepEqual(basket.orders.map(order => [order.key, order.quantity]), [["y","1"]]);
  assert.equal(basket.usedBKrw, 10000);
  assert.equal(basket.usedAKrw,40000);
  assert.equal(70000-basket.spentKrw, 20000);
  assert.deepEqual(basket.orders[0].nextWholeOverCap, {quantity:"2", principalKrw:100000, maxPrincipalKrw:60000});
  assert.equal(wonWallet({usdKrw:1000, aKrw:40000, bKrw:30000, assets:[whole("y",50,60000,9999)]}), null);
});

test("fractional won holding limits and high-precision valuation rates retain their exact source amounts", () => {
  const buy = (usdKrw, ordinaryLimitKrw) => wonWallet({usdKrw, aKrw:10_000_000, bKrw:2_000_000,
    assets:[whole("x", 1, 1450, ordinaryLimitKrw)]});
  assert.equal(nativeTotal(buy(1349.23,221.7),"spentMinor"), 100);
  assert.equal(nativeTotal(buy(1349.231987123,221.7),"spentMinor"), 100);
});

test("the cheaper ordinary supplement wins when two whole lots each cover the priority proceeds", () => {
  const assets = [whole("large",60,60000,20000), whole("small",50,50000,10000)];
  const basket = usdWallet(4000,3000,assets,1000,true);
  assert.deepEqual(basket.orders.map(order => order.key), ["small"]);
  assert.equal(basket.usedB.USD, 1000);
});

test("fine mixed-funded fractional grids take the bounded path and keep both source caps", () => {
  const assets = ["x", "y"].map(key => ({...whole(key, 80, 15000, 2000),
    order:{kind:"fractional-shares", unitPrice:80, quantityStep:"0.000001"}}));
  const plan = wonWallet({usdKrw:1000, aKrw:20000, bKrw:10000, assets});
  assert.equal(plan.approximate,true);
  assert.equal(plan.conversion.fromMinor,24000);
  assert.equal(plan.usedBKrw,4000);
});

test("matches an exhaustive oracle on bounded small integer wallet puzzles including fees and source constraints", () => {
  const assets = [whole("a", 0.04, 12, 2), whole("b", 0.03, 9, 6), whole("c", 0.05, 10, 10, false)]
    .map((asset,i) => ({...asset, fee:{fixedMinor:i === 0 ? 1 : 0}}));
  for (let a = 0; a <= 9; a++) for (let b = 0; b <= 9; b++) {
    const result = usdWallet(a,b,assets,100);
    let best = [0, 0];
    for (let x = 0; x <= 12; x += 4) for (let y = 0; y <= 9; y += 3) for (let z = 0; z <= 10; z += 5) {
      const fee = x > 0 ? 1 : 0;
      if (x + y + z + fee > a + b || z > b || Math.max(0,x-2) + Math.max(0,y-6) > a) continue;
      const score = [Math.min(a, x+y), x+y+z];
      if (score[0] > best[0] || score[0] === best[0] && score[1] > best[1]) best = score;
    }
    const priority = result?.orders.filter(order => order.key !== "c").reduce((sum, order) => sum + order.principalMinor, 0) ?? 0;
    assert.deepEqual([Math.min(a,priority), result ? nativeTotal(result,"principalMinor") : 0], best, `a=${a}, b=${b}`);
    if (result) {
      assert.ok(nativeTotal(result,"spentMinor") <= a+b && result.usedB.USD <= b);
      assert.ok(result.usedA.USD <= a);
    }
  }
});

function domestic(key, price, target, cap=target) {
  return {...whole(key,price,cap,cap),currency:"KRW",walletKey:"broker:KRW",targetKrw:target};
}
const noCash = {KRW:0,USD:0};

test("the original domestic and foreign targets break ties among fully invested portfolios", () => {
  const assets = [domestic("local",50000,50000,100000),
    {...whole("foreign",50,100000,0),targetKrw:50000}];
  for (const ordered of [assets,[...assets].reverse()]) {
    const result = sizeSettlementAccount({accountKey:"broker", usdKrw:1000, a:{KRW:100000,USD:0},
      b:noCash, ordinaryLimitKrw:0, assets:ordered});
    assert.deepEqual(Object.fromEntries(result.orders.map(row=>[row.key,row.quantity])),Object.fromEntries(ordered.map(row=>[row.key,"1"])));
    assert.deepEqual(result.conversion,{from:"KRW",fromMinor:50000,toMinor:5000});
    assert.equal(result.spentKrw,100000);
    assert.deepEqual(result.usedA,{KRW:100000,USD:0});
  }
});

test("native dollars fund foreign orders first; only the net foreign shortfall is converted", () => {
  const assets = [domestic("local",1000,1000), whole("foreign",1,1500,1500)];
  const solve = a => sizeSettlementAccount({accountKey:"broker", usdKrw:1500,a,b:noCash,ordinaryLimitKrw:0,assets});
  assert.equal(solve({KRW:1000,USD:100}).conversion,null);
  const plan = solve({KRW:1750,USD:50});
  assert.deepEqual(plan.conversion,{from:"KRW",fromMinor:750,toMinor:50});
  assert.deepEqual(plan.usedA,{KRW:1750,USD:50});
  assert.equal(plan.principalKrw,2500);
});

test("a domestic and a dollar order can share USD proceeds with won change returned after conversion", () => {
  const assets = [domestic("local",1337,1337), whole("foreign",1,1339,0)];
  const plan = sizeSettlementAccount({accountKey:"broker",usdKrw:1338.5, a:{KRW:0,USD:200},b:noCash,ordinaryLimitKrw:0,assets});
  assert.deepEqual(plan.orders.map(row=>row.quantity),["1","1"]);
  assert.deepEqual(plan.conversion,{from:"USD",fromMinor:100,toMinor:1338});
  assert.deepEqual(plan.change,{aKrw:1,bKrw:0});
  assert.deepEqual(plan.usedA,{KRW:0,USD:200});
  assert.equal(sizeSettlementAccount({accountKey:"other",usdKrw:1338.5,a:{KRW:0,USD:200},b:noCash,ordinaryLimitKrw:0,assets}),null);
});

test("mixed-currency baskets match small exhaustive searches, conserve native cash and respect ordinary budgets", () => {
  const rate = 350; // 3.5 won per cent; oracle uses half-won units
  const kr = domestic("everyday",8,17,32), usd = {...whole("foreign",0.03,42,10.5),targetKrw:21};
  const onlyB = {...domestic("general",7,14), priority:false, ordinaryLimitKrw:14};
  const assets = [kr,usd,onlyB];
  for (let seed=0;seed<150;seed++) {
    const a={KRW:seed%23,USD:(seed*5)%8}, b={KRW:(seed*13)%19,USD:(seed*7)%5};
    const ordinaryLimitKrw=(seed*11)%55;
    const availableA=a.KRW*2+a.USD*7, availableB=Math.min(b.KRW*2+b.USD*7,2*ordinaryLimitKrw);
    let best=[0,0,Infinity];
    for(let i=0;i<=4;i++) for(let j=0;j<=4;j++) for(let k=0;k<=2;k++) {
      const p=i*16+j*21, spend=p+14*k;
      if (spend>availableA+availableB || Math.max(0,j*21-21)>availableA || k*14>availableB) continue;
      const score=[Math.min(p,availableA),spend,Math.abs(i*16-34)+Math.abs(j*21-42)+Math.abs(k*14-28)];
      if(score[0]>best[0] || score[0]===best[0]&&(score[1]>best[1]||score[1]===best[1]&&score[2]<best[2])) best=score;
    }
    const plan = sizeSettlementAccount({accountKey:"broker",usdKrw:rate,a,b,ordinaryLimitKrw,assets});
    const positions = Object.fromEntries(plan?.orders.map(row=>[row.key,Number(row.quantity)]) ?? []);
    const [x,y,z]=["everyday","foreign","general"].map(key=>positions[key] ?? 0);
    assert.deepEqual([Math.min(x*16+y*21,availableA),16*x+21*y+14*z,Math.abs(x*16-34)+Math.abs(y*21-42)+Math.abs(z*14-28)],best,`seed ${seed}`);
    if (!plan) continue;
    const fx = plan.conversion;
    assert.equal(plan.usedA.USD+plan.usedB.USD + (fx?.from==="KRW" ? fx.toMinor : -(fx?.fromMinor ?? 0)),y*3);
    assert.equal(plan.usedA.KRW+plan.usedB.KRW + (fx?.from==="USD" ? fx.toMinor : -(fx?.fromMinor ?? 0)),x*8+z*7+plan.change.aKrw+plan.change.bKrw);
    assert.ok(plan.usedBKrw<=ordinaryLimitKrw && plan.usedA.USD<=a.USD && plan.usedA.KRW<=a.KRW && plan.usedB.USD<=b.USD && plan.usedB.KRW<=b.KRW);
  }
});

test("uniform domestic amount orders share an exact fast path and respect fractional won value of proceeds", () => {
  const assets=["x","y"].map(key=>({...domestic(key,1,100000,200000),order:{kind:"fractional-amount",amountStepMinor:1}}));
  const result = sizeSettlementAccount({accountKey:"broker",usdKrw:1338.5,a:{KRW:199990,USD:1},b:noCash,ordinaryLimitKrw:0,assets});
  assert.equal(result.principalKrw,200003);
  assert.equal(result.approximate,false);
});
