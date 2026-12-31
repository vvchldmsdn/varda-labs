import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultContributionOrderRule, defaultContributionOrderSettings, projectContributionOrderPlan } from "../src/lib/cairn-v2/contribution-order-plan.ts";
import { buildContributionOrderResult } from "../src/lib/cairn-v2/contribution-order-result.ts";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

const visibleText = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const holdingSummaries = html => Object.fromEntries(Array.from(
  html.matchAll(/<summary data-holding-key="([^"]+)">([\s\S]*?)<\/summary>/g),
  ([, key, summary]) => [key, visibleText(summary)],
));
const headline = html => visibleText(html.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/)[1]);

describe("contribution assumption display", () => {
  it("reopens the mobile draft at full won precision and distinguishes missing preview data from a pending read", async () => {
    const shared = {text:"9999999.9999", won:"99999999999"};
    const [{ContributionDetail},{requestKey}] = await importUiWithPorts([
      "src/components/cairn-v2/planning-details.tsx", "src/lib/cairn-v2/read-contract.ts",
    ], {
      "@/components/cairn-v2/v16-investment-draft": {useV16InvestmentDraft: () => shared},
      "@/components/cairn-v2/use-beta-context": {useBetaContext: context => [context, () => {}]},
      "@/components/cairn-v2/beta-provider": {useBetaExistingCrudAvailable: () => false},
      "@/components/cairn-v2/contribution-order-options": {ContributionOrderOptions: () => null},
      "@/components/cairn-v2/home-contribution": {ContributionHome: () => null},
      "@/components/recovery/recovery-return": {RecoveryJourneyLink: () => null},
      "@/components/recovery/recovery-notice": {RecoveryNotice: () => null},
    });
    const context = {scope:"all",currency:"KRW",fixture:"standard"};
    shared.terms = {key:requestKey(context),floor:"37.25",keys:[]};
    const render = (initialSettings, scope = "all", mode = undefined) =>
      renderToStaticMarkup(createElement(ContributionDetail, {
        context:{...context,scope,mode}, view:{}, v16:true, mobileSheet:{footer:null},
        initialSettings, investmentAmount:initialSettings ? undefined : shared.won,
      }));
    const editor = render(true);
    assert.match(editor, /value="9999999.9999"/);
    assert.match(visibleText(editor), /99,999,999,999원/);
    assert.match(editor, /value="37.25"/);
    assert.doesNotMatch(render(true, "fixture-account-a"), /value="37.25"/);
    assert.match(visibleText(render(false)), /예시 화면에는 배분 계산 자료가 없어요.*금액·조건 변경/);
    assert.doesNotMatch(visibleText(render(false)), /계산 중/);
    assert.match(visibleText(render(false, "all", "domain")), /99,999,999,999원 배분을 계산 중/);
  });
  it("keeps the V19 submitted amount in the result view through routing, read and missing data", async () => {
    const [{ContributionDetail}] = await importUiWithPorts(["src/components/cairn-v2/planning-details.tsx"], {
      "@/components/cairn-v2/v16-investment-draft": {useV16InvestmentDraft: () => ({text:"12",won:"120000"})},
      "@/components/cairn-v2/use-beta-context": {useBetaContext: context => [context, () => {}]},
      "@/components/cairn-v2/beta-provider": {useBetaExistingCrudAvailable: () => false},
      "@/components/cairn-v2/contribution-order-options": {ContributionOrderOptions: () => null},
      "@/components/cairn-v2/contribution-funding-bar": {ContributionFundingBar: () => null},
      "@/components/cairn-v2/contribution-order-preview": {ContributionOrderPreview: () => null},
      "@/components/cairn-v2/home-contribution": {ContributionHome: () => null},
      "@/components/recovery/recovery-return": {RecoveryJourneyLink: () => null},
      "@/components/cairn-v2/contribution-rule-receipt": {ContributionRuleReceipt: () => null},
      "@/components/cairn-v2/reused/allocation-list": {AdditionalContributionAllocationTable: () => null},
      "@/components/recovery/recovery-notice": {RecoveryNotice: ({kind}) => createElement("p", null, kind)},
    });
    for (const investmentAmount of ["0", "1000000"]) {
      const render = (cashAmountKrw, contribution) => renderToStaticMarkup(createElement(ContributionDetail, {
        v16:true, investmentAmount, context:{currency:"KRW",scope:"all",mode:"domain",cashAmountKrw},
        view:{domain:{state:"ready",planning:contribution ? {contribution,targets:{rows:[]}} : undefined}},
      }));
      const waiting = render(undefined);
      assert.match(visibleText(waiting), /배분을 계산 중/);
      assert.doesNotMatch(waiting, /<form/);
      const unavailable = render(investmentAmount);
      assert.match(visibleText(unavailable), /retry.*금액·조건 변경/);
      assert.doesNotMatch(unavailable, /<form|계산 조건 확인 중/);
      const ready = render(investmentAmount, {state:"ready",inputKrw:Number(investmentAmount),
        result:{cashAmountKrw:Number(investmentAmount),rows:[],totalAllocatedKrw:0,totalAvailableFundsKrw:0,
          totalTrimProceedsKrw:0,calculationParameters:{minimumExecutionRatioPct:67}}});
      assert.match(visibleText(ready), /계산 결과.*최소 매수 67%/);
      assert.doesNotMatch(ready, /<form/);
    }
  });
  it("shows the base, reduction, eligible top-up and final won on each holding", async () => {
    const [{ ContributionRuleReceipt }] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-rule-receipt.tsx",
    ], {});
    const row = {
      accountName: "Account", market: "us", currency: "USD", trimAmountKrw: 0, trimReason: "not_overweight",
      ma120Evidence: {}, maAdjustmentReason: "asset_rule_disabled", maEffectiveMultiplier: 1,
    };
    const result = {
      calculationParameters: { minimumExecutionRatioPct: 80 }, minimumExecutionEvidenceAvailable: true,
      totalAvailableFundsKrw: 1000, totalAllocatedKrw: 800, minimumExecutionSatisfied: true,
      rows: [
        { ...row, allocationKey: "A", name: "Alpha", ticker: "A", strategicAllocationKrw: 600, allocationKrw: 300,
          maEffectiveMultiplier: 0.5, maAdjustmentReason: "below_ma120_full_adjustment",
          ruleSteps: [{ rule: "ma120", deltaKrw: -300 }, { rule: "minimum", deltaKrw: 0 }] },
        { ...row, allocationKey: "B", name: "Beta", ticker: "B", strategicAllocationKrw: 400, allocationKrw: 500,
          ruleSteps: [{ rule: "ma120", deltaKrw: 0 }, { rule: "fx", deltaKrw: 0 }, { rule: "minimum", deltaKrw: 100 }],
          modifierBreakdown: { topupEligible: true, topupScore: 40, multipliers: { fx: { status: "unavailable" } } } },
      ],
    };
    const html = renderToStaticMarkup(createElement(ContributionRuleReceipt, {
      result, formatWon: value => value + "원", showAccount: false,
    }));
    const summaries = holdingSummaries(html);
    assert.match(summaries.A, /수량 미확정/);
    assert.match(summaries.B, /수량 미확정/);
    assert.doesNotMatch(summaries.A + summaries.B, /기본 배분|보충|예상 매수 원금/);
    const details = visibleText(html);
    assert.match(details, /기본 배분액 600원 120일선 감액 −300원 .*기본 배분에 ×0.50 적용 .*수량 조정 전 배분액 300원/);
    assert.match(details, /기본 배분액 400원 목표 여력 보충 \+100원 .*80%에 맞춰 보충 수량 조정 전 배분액 500원/);
    assert.match(details, /금액이 바뀌지 않은 규칙 .*원·달러 환율 자료 부족 · 배수 미적용/);
  });
  it("shows sized shares, unit quotes and the reason when no gold unit fits", async () => {
    const [{ ContributionRuleReceipt }, { ContributionOrderPreview }] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-rule-receipt.tsx", "src/components/cairn-v2/contribution-order-preview.tsx",
    ], {});
    const row = { accountName: "Account", market: "korea", currency: "KRW", trimAmountKrw: 0, trimReason: "not_overweight", ruleSteps: [] };
    const targets = [
      { ...row, allocationKey: "fund", name: "Fund", ticker: "FUND", allocationKrw: 80 },
      { ...row, allocationKey: "gold", name: "금현물", ticker: null, allocationKrw: 15 },
      { ...row, allocationKey: "missing", name: "Pending", ticker: "PND", allocationKrw: 5 },
    ].map(row => ({ ...row, strategicAllocationKrw: row.allocationKrw }));
    const basis = { budgetKrw: 100, usdKrw: null, unavailable: ["Pending"], rows: targets.slice(0,2).map((row, i) => ({
      ...row, key: row.allocationKey, walletKey: "account:KRW", unit: i === 0 ? "share" : "gram",
      price: i === 0 ? 30 : 60, targetKrw: row.allocationKrw, maxBuyKrw: i === 0 ? 100 : 15, trimKrw: 0,
    })) };
    const result = { rows: targets, totalAllocatedKrw: 100, calculationParameters: { minimumExecutionRatioPct: 80 } };
    const render = basis => renderToStaticMarkup(createElement(ContributionRuleReceipt, {result, basis, formatWon: value => value + "원"}));
    const html = render(basis);
    const {fund, gold, missing: pending} = holdingSummaries(html);
    assert.match(fund, /90원 3주/);
    const drill = asset => renderToStaticMarkup(createElement(ContributionRuleReceipt, {
      result, basis, formatWon: value => value + "원", drill: {asset, select() {}},
    }));
    assert.match(drill(null), /data-v16-asset-link="true" data-holding-key="fund"/);
    const assetDetails = drill("fund");
    assert.match(assetDetails, /data-v16-back/);
    assert.match(visibleText(assetDetails), /90원 지금 매수 · 3주/);
    assert.doesNotMatch(assetDetails, /금현물|1g당/);
    assert.doesNotMatch(fund, /80원|1주당/);
    assert.match(visibleText(html), /1주당 30원 수량 조정 전 배분액 80원 주문 수량 조정 \+10원 예상 매수 원금 90원/);
    assert.match(gold, /0원 예산·주문 단위 적용 후 매수 수량 없음/);
    assert.match(visibleText(html), /1g당 60원 수량 조정 전 배분액 15원 주문 수량 조정 −15원 예상 매수 원금 0원/);
    assert.match(pending, /수량 미확정 단가·환율·단위 확인 필요/);
    assert.doesNotMatch(pending, /0주/);
    assert.match(holdingSummaries(render(undefined)).fund, /주문 기준 미확인/);
    assert.match(holdingSummaries(render({ ...basis, budgetKrw: -1 })).fund, /주문 조건 확인 필요/);
    const missing = { ...basis, rows: [], unavailable: targets.map(row => row.name) };
    const feesAndOrders = renderToStaticMarkup(createElement(ContributionOrderPreview, {
      preview: result, basis: missing, formatWon: value => value + "원", onIncludeCash() {},
    }));
    assert.match(feesAndOrders, /예상 주문 수량을 확인할 수 없어요/);
    assert.doesNotMatch(feesAndOrders, /예상 매수 원금<\/dt><dd>0원/);
  });
  it("shows both currencies and the required conversion in the main order plan when new money is zero", async () => {
    const [{ ContributionRuleReceipt }, { ContributionOrderPreview }] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-rule-receipt.tsx", "src/components/cairn-v2/contribution-order-preview.tsx",
    ], {});
    const common = { accountName:"Brokerage", accountCode:"account", currency:"KRW", market:"korea", assetType:"etf", ruleSteps:[], trimReason:"not_overweight" };
    const exit = {...common, allocationKey:"exit", ticker:"EXIT", strategicAllocationKrw:0, allocationKrw:0, trimAmountKrw:100, requestedTrimKrw:100,
      trimReason:"eligible_zero_target_exit", saleBucket:"A", priorityBuyKrw:0};
    const buy = {...common, allocationKey:"buy", ticker:"BUY", strategicAllocationKrw:80, allocationKrw:80, trimAmountKrw:0, priorityBuyKrw:80};
    const usd = {...buy, allocationKey:"usd", ticker:"USD", currency:"USD", strategicAllocationKrw:20, allocationKrw:20, priorityBuyKrw:20};
    const preview = {cashAmountKrw:0, totalTrimProceedsKrw:100, priorityProceedsKrw:100, generalProceedsKrw:0, residualCashKrw:0,
      rows:[exit,buy,usd], totalAllocatedKrw:100, minimumExecutionSatisfied:true, calculationParameters:{minimumExecutionRatioPct:80}};
    const basis = {budgetKrw:0, usdKrw:1000, usdKrwObservedAt:"2026-11-30T15:30:00Z", unavailable:[], rows:preview.rows.map(row => ({
      ...row, key:row.allocationKey, name:row.ticker, walletKey:"account:"+row.currency, unit:"share", targetKrw:row.allocationKrw, maxBuyKrw:row.allocationKrw,
      trimKrw:row.trimAmountKrw, price:row === exit ? 100 : row === buy ? 20 : .01, quantity:row === exit ? 1 : 0, prioritySale:row === exit,
    }))};
    const [{ContributionFundingBar}] = await importUiWithPorts(["src/components/cairn-v2/contribution-funding-bar.tsx"], {});
    for (const showLeadingBuys of [true, false]) {
      const bar = renderToStaticMarkup(createElement(ContributionFundingBar, {result:preview, basis, showLeadingBuys}));
      assert.equal(headline(bar), "예상 총매수 원금 100원 2개 종목 매수 예정");
      assert.doesNotMatch(bar, /data-funding-amount|<dd>0원<\/dd>/);
      assert.match(bar, /<summary>[\s\S]*?예상 환전[\s\S]*?20원 → \$0\.02[\s\S]*?<\/summary>/);
      assert.match(bar, /12\.01 00:30 KST/);
      assert.match(bar, /20원 → \$0\.02/);
      if (showLeadingBuys) {
        assert.match(bar, /결제 후 4주/);
        assert.match(bar, /결제 후 2주/);
      }
    }
    const formatWon = n => n+"원";
    const html = renderToStaticMarkup(createElement(ContributionRuleReceipt,{result:preview,basis,formatWon}));
    const holdings = holdingSummaries(html);
    assert.match(holdings.buy, /80원 4주/);
    assert.match(holdings.usd, /20원 2주/);
    assert.doesNotMatch(html, /종목별 예상 매수<\/h3><strong>100원/);
    const detail = renderToStaticMarkup(createElement(ContributionOrderPreview,{preview,basis,formatWon,onIncludeCash(){}}));
    assert.match(detail, /목표 0% 전량매도 · 평가수익률 미확인/);
    assert.match(detail, /목표 0% 전량매도.*100원/s);
    assert.match(detail, /매도 결제 후 매수 원금<\/dt><dd>100원/);
    assert.doesNotMatch(detail, /조건에 맞는 매수 수량이 없어요/);
  });
  it("shows the usable budget now and the orders funded at settlement on both views", async () => {
    const [{ContributionFundingBar}, {ContributionOrderPreview}] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-funding-bar.tsx", "src/components/cairn-v2/contribution-order-preview.tsx",
    ], {});
    const common = {accountName:"Test", currency:"KRW", walletKey:"test:KRW", unit:"share", market:"korea"};
    for (const [bucket, sale, secondSale, cash, target, unitPrice, shares] of [
      ["A", 50, 0, 50, 100, 100, 1], // The new money completes one lot only after the sale.
      ["B", 100, 0, 0, 0, 10, 0],   // A profit exit releases cash without creating a buy.
      ["A", 50, 50, 50, 100, 100, 1], // A second, profitable sale never substitutes for the 50 of new money.
    ]) {
      const seller = {...common, allocationKey:"exit", ticker:"EXIT", allocationKrw:0, trimAmountKrw:sale, requestedTrimKrw:sale,
        trimReason:"eligible_zero_target_exit", saleBucket:bucket, unrealizedReturnPct:bucket === "A" ? -5 : 5};
      const buy = {...common, allocationKey:"buy", ticker:"BUY", allocationKrw:target, trimAmountKrw:0, priorityBuyKrw:bucket === "A" ? sale : 0};
      const rows = [seller,buy];
      if (secondSale) rows.push({...seller, allocationKey:"exit-b", ticker:"EXIT-B", saleBucket:"B", unrealizedReturnPct:5, trimAmountKrw:secondSale,requestedTrimKrw:secondSale});
      const buyFunds = buy.priorityBuyKrw + cash;
      const preview = {rows, cashAmountKrw:cash, totalAvailableFundsKrw:buyFunds, totalTrimProceedsKrw:sale + secondSale,
        totalAllocatedKrw:target, residualCashKrw:buyFunds - target, priorityProceedsKrw:buy.priorityBuyKrw, generalProceedsKrw:bucket === "B" ? sale : secondSale};
      const basis = {budgetKrw:cash, usdKrw:null, unavailable:[], rows:rows.map(row => ({
        ...row, key:row.allocationKey,name:row.ticker,price:row === buy ? unitPrice : row.trimAmountKrw,quantity:row === buy ? 0 : 1,
        targetKrw:row.allocationKrw,maxBuyKrw:row.allocationKrw,trimKrw:row.trimAmountKrw,fullExit:row !== buy,prioritySale:row.saleBucket === "A",
      }))};
      for (const showLeadingBuys of [true,false]) {
        const bar = renderToStaticMarkup(createElement(ContributionFundingBar,{result:preview,basis,showLeadingBuys}));
        assert.equal(headline(bar), shares ? "예상 총매수 원금 " + target + "원 1개 종목 매수 예정" : "예상 총매수 원금 0원");
        assert.doesNotMatch(bar, /data-funding-amount/);
        if (showLeadingBuys && shares) assert.ok(bar.includes("결제 후 " + shares + "주"));
        if (secondSale) assert.match(bar, /현금화할 매도대금 · Test · 50원/);
        if (bucket === "A") assert.match(bar, /결제 후 매수에 배정한 새 투자금 50원/);
      }
      const detail = renderToStaticMarkup(createElement(ContributionOrderPreview,{preview,basis,formatWon:n => n + "원",onIncludeCash(){}}));
      assert.match(detail, /결제 전 주문 예산<\/dt><dd>0원/);
      assert.match(detail, /주문 후 잔액<\/dt><dd>0원/);
      if (shares) assert.ok(detail.includes("매도 결제 후 매수 원금</dt><dd>" + target + "원"));
      if (bucket === "A") assert.match(visibleText(detail), /결제 후 매수에 배정한 새 투자금 50원/);
      if (secondSale) assert.match(detail, /현금화할 매도대금 · Test · 50원/);
      if (bucket === "B") assert.match(detail, /현금화할 매도대금 · Test · 100원/);
    }
  });
  it("reconciles sale proceeds with settlement principal and itemized fees on the home and detail views", async () => {
    const common = {accountName:"Test", accountCode:"broker", currency:"KRW", market:"korea", unit:"share"};
    const seller = {...common, allocationKey:"sale", ticker:"EXIT", allocationKrw:0, trimAmountKrw:100500,
      requestedTrimKrw:100500, trimReason:"eligible_zero_target_exit", saleBucket:"A", unrealizedReturnPct:-10};
    const buyer = {...common, allocationKey:"buy", ticker:"BUY", allocationKrw:100500, trimAmountKrw:0, priorityBuyKrw:100500};
    const preview = {rows:[seller,buyer], cashAmountKrw:0, priorityProceedsKrw:100500, generalProceedsKrw:0,
      totalTrimProceedsKrw:100500, totalAllocatedKrw:100500, residualCashKrw:0, minimumExecutionTargetKrw:100500};
    const basis = {budgetKrw:0, ordinaryBudgetKrw:0, usdKrw:null, unavailable:[], rows:preview.rows.map(row => ({
      ...row, key:row.allocationKey, name:row.ticker, walletKey:"broker:KRW", targetKrw:row.allocationKrw, maxBuyKrw:row.allocationKrw,
      trimKrw:row.trimAmountKrw, price:row === seller ? 100500 : 99000, quantity:row === seller ? 1 : 0, fullExit:row === seller, prioritySale:row === seller,
    }))};
    const settings = {...defaultContributionOrderSettings, rules:{sale:{...defaultContributionOrderRule, fee:"500"}, buy:{...defaultContributionOrderRule, fee:"1000"}}};
    const projected = projectContributionOrderPlan(basis,settings);
    const result = buildContributionOrderResult(preview,basis,projected,false);
    assert.equal(result.plannedPrincipalKrw,99000);
    assert.equal(result.plannedPrincipalKrw + result.settlementFeesKrw + result.saleFees.KRW,projected.sales[0].principalKrw);
    assert.deepEqual(result.settlementRemainders,[]);
    assert.equal(result.minimumShortfallKrw,1500);
    const [{ContributionFundingBar},{ContributionOrderPreview}] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-funding-bar.tsx","src/components/cairn-v2/contribution-order-preview.tsx",
    ], {"@/components/cairn-v2/contribution-order-context":{useContributionOrderResult:() => result}});
    for (const showLeadingBuys of [true,false]) {
      const bar = renderToStaticMarkup(createElement(ContributionFundingBar,{result:preview,basis,showLeadingBuys}));
      assert.match(bar,/결제 후 매수 수수료 1,000원/);
      assert.equal(headline(bar),"예상 총매수 원금 99,000원 1개 종목 매수 예정");
    }
    const detail = renderToStaticMarkup(createElement(ContributionOrderPreview,{preview,basis,formatWon:n => n+"원",onIncludeCash(){}}));
    assert.match(detail,/매도 수수료<\/dt><dd>500원/);
    assert.match(detail,/지금 주문 예상 비용<\/dt><dd>0원/);
    assert.match(detail,/결제 후 매수 수수료<\/dt><dd>1000원/);
  });
  it("keeps known B sale proceeds visible while the only buy is missing its FX quote", async () => {
    const seller = {accountName:"Test", allocationKey:"sale", currency:"KRW", ticker:"EXIT", allocationKrw:0, trimAmountKrw:100000,
      requestedTrimKrw:100000, trimReason:"eligible_zero_target_exit", saleBucket:"B"};
    const buyer = {accountName:"Test", allocationKey:"buy", currency:"USD", ticker:"US", allocationKrw:80000, trimAmountKrw:0};
    const preview = {rows:[seller,buyer], cashAmountKrw:100000, priorityProceedsKrw:0, generalProceedsKrw:100000,
      totalAvailableFundsKrw:100000, totalTrimProceedsKrw:100000, totalAllocatedKrw:80000, residualCashKrw:20000};
    const basis = {budgetKrw:80000, ordinaryBudgetKrw:80000, usdKrw:null, unavailable:["US"], rows:[{
      ...seller, key:"sale", name:"EXIT", targetKrw:0, maxBuyKrw:0, trimKrw:100000, fullExit:true,
      walletKey:"broker:KRW", unit:"share", quantity:1, price:100000,
    }]};
    const projection = projectContributionOrderPlan(basis,defaultContributionOrderSettings);
    const result = buildContributionOrderResult(preview,basis,projection,false);
    assert.deepEqual(result.sales.map(row => row.principalKrw),[100000]);
    assert.deepEqual(result.settlementRemainders.map(row => row.bMinor),[100000]);
    assert.equal(result.rows.find(row => row.row === buyer).issue,"quote_unavailable");
    assert.equal(result.plannedPrincipalKrw,null);
    const [{ContributionFundingBar},{ContributionOrderPreview}] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-funding-bar.tsx","src/components/cairn-v2/contribution-order-preview.tsx",
    ], {});
    for (const showLeadingBuys of [true,false]) {
      const bar = renderToStaticMarkup(createElement(ContributionFundingBar,{result:preview,basis,showLeadingBuys}));
      assert.match(bar,/예상 수량을 계산할 수 없어 목표 배분을 표시해요/);
      assert.match(bar,/최신 평가환율이 확인되면 달러 주문 수량을 계산할 수 있어요/);
      assert.match(bar,/현금화할 매도대금 · Test · 100,000원/);
    }
    const detail = renderToStaticMarkup(createElement(ContributionOrderPreview,{preview,basis,formatWon:n => n+"원",onIncludeCash(){}}));
    assert.match(detail,/예상 주문 수량을 확인할 수 없어요/);
    assert.match(detail,/현금화할 매도대금 · Test · 100,000원/);
  });
  it("preserves share increments and estimates amount orders using their native principal at the quote", async () => {
    const [{ formatBuyQuantity, formatOrderUnitPrice }] = await importUiWithPorts(["src/components/cairn-v2/contribution-order-display.ts"], {});
    const ko = (ko) => ko, en = (_ko, en) => en;
    const quote = { unit: "share", price: 80.125, currency: "USD" };
    const amount = { principalMinor: 1000, principalKrw: 13500, currency: "USD", quantity: null };
    assert.equal(formatBuyQuantity(amount, quote, ko), "금액 주문 · 약 0.12480499주");
    assert.equal(formatBuyQuantity({ ...amount, principalMinor: 0 }, quote, en), "0 shares");
    assert.equal(formatBuyQuantity({ ...amount, quantity: "0.124804" }, quote, ko), "0.124804주");
    assert.equal(formatOrderUnitPrice(quote, en), "$80.125/share");
  });
  it("projects weights from sized buys and sales, excludes cash, and checks the original floor after both phases", async () => {
    const common = {accountName:"Test", accountCode:"broker", market:"korea", currency:"KRW", unit:"share", walletKey:"broker:KRW"};
    const seller = {...common,allocationKey:"sale",ticker:"SELL",name:"Seller",action:"trim",currentValueKrw:60,allocationKrw:0,trimAmountKrw:30,requestedTrimKrw:30,saleBucket:"B"};
    const buyer = {...common,allocationKey:"buy",ticker:"BUY",name:"Buyer",action:"buy",currentValueKrw:40,allocationKrw:40,trimAmountKrw:0};
    const preview = {rows:[seller,buyer], cashAmountKrw:50, totalAllocatedKrw:40, totalAvailableFundsKrw:50, residualCashKrw:10, minimumExecutionTargetKrw:40};
    const basis = {budgetKrw:40,usdKrw:null,unavailable:[],rows:preview.rows.map(row => ({
      ...row,key:row.allocationKey,targetKrw:row.allocationKrw,maxBuyKrw:row.allocationKrw,trimKrw:row.trimAmountKrw,
      quantity:row === seller ? 2 : 1,price:row === seller ? 30 : 35,
    }))};
    const result = buildContributionOrderResult(preview,basis,projectContributionOrderPlan(basis,defaultContributionOrderSettings),false);
    assert.equal(result.investedAfterOrdersKrw,105); // (60 − 30) + (40 + 35)
    assert.equal(result.postOrderWeights.get("sale").toFixed(2),"28.57");
    assert.equal(result.postOrderWeights.get("buy").toFixed(2),"71.43");
    assert.equal(result.minimumShortfallKrw,5);
    const [{AdditionalContributionAllocationTable}] = await importUiWithPorts(["src/components/cairn-v2/reused/allocation-list.tsx"], {});
    const html = visibleText(renderToStaticMarkup(createElement(AdditionalContributionAllocationTable,{preview,basis})));
    assert.match(html,/주문 후 28.57%/);
    assert.match(html,/주문 후 71.43%/);
    const allCash = {...preview,rows:[{...seller,trimAmountKrw:60,requestedTrimKrw:60}],cashAmountKrw:0,totalAllocatedKrw:0,minimumExecutionTargetKrw:0};
    const exit = {...basis,budgetKrw:0,rows:[{...basis.rows[0],trimKrw:60,fullExit:true}]};
    const empty = buildContributionOrderResult(allCash,exit,projectContributionOrderPlan(exit,defaultContributionOrderSettings),false);
    assert.equal(empty.investedAfterOrdersKrw,0);
    assert.equal(empty.postOrderWeights,null);
    const missingQuantity = {...exit,rows:[{...exit.rows[0],quantity:null}]};
    const unknown = buildContributionOrderResult(allCash,missingQuantity,projectContributionOrderPlan(missingQuantity,defaultContributionOrderSettings),false);
    assert.equal(unknown.investedAfterOrdersKrw,null);
    assert.deepEqual(unknown.deferredSales.map(item=>item.remainingKrw),[60]);
    assert.deepEqual(unknown.settlementRemainders,[]);
  });
  it("shows identical executable funding on the home and detail bars when a whole share exceeds the budget", async () => {
    const [{ ContributionFundingBar }] = await importUiWithPorts([
      "src/components/cairn-v2/contribution-funding-bar.tsx",
    ], {});
    const row = { accountName: "Test", name: "Fund", ticker: "FUND", market: "us", allocationKey: "f", allocationKrw: 800 };
    const result = { rows: [row], cashAmountKrw: 1000, totalAvailableFundsKrw: 1000, totalAllocatedKrw: 800, residualCashKrw: 200, totalTrimProceedsKrw: 0 };
    const basis = { budgetKrw: 800, usdKrw: 1000, unavailable: [], rows: [
      { ...row, key: "f", currency: "USD", walletKey: "test:USD", unit: "share", price: 2, quantity: 0, trimKrw: 0, targetKrw: 800, maxBuyKrw: 800 },
    ] };
    const detail = renderToStaticMarkup(createElement(ContributionFundingBar, { result, basis }));
    const home = renderToStaticMarkup(createElement(ContributionFundingBar, { result, basis, showLeadingBuys: true }));
    for (const html of [home, detail]) {
      assert.equal(headline(html), "예상 총매수 원금 0원");
      assert.match(visibleText(html), /예산과 비중 상한을 지키는 예상 매수 수량을 찾지 못했어요/);
      assert.match(visibleText(html), /주문 후 잔액 800원/);
      assert.match(visibleText(html), /전략 유보금 200원/);
      assert.doesNotMatch(html, /FUND 800원/);
    }
  });
  it("joins sorted calculation amounts to the correct holdings in Korean and English", async () => {
    const [{ ContributionAdjustmentPanel }, { LocaleProvider }] = await importUiWithPorts([
      "src/components/additional-contribution/contribution-adjustment-panel.tsx",
      "src/components/i18n/locale-provider.tsx",
    ], {});
    const preview = {
      cashAmountKrw: 400, totalTrimProceedsKrw: 0, totalAllocatedKrw: 400, residualCashKrw: 0,
      ma120Evidence: { mode: "enabled", usableCount: 0 },
      rows: [
        { allocationKey: "z", name: "Zeta holding", accountName: "Z account", allocationKrw: 300, trimAmountKrw: 0, currentValueKrw: 300, currency: "USD" },
        { allocationKey: "a", name: "Alpha holding", accountName: "A account", allocationKrw: 100, trimAmountKrw: 0, currentValueKrw: 100, currency: "KRW" },
      ],
    };
    for (const locale of ["ko", "en"]) {
      const html = renderToStaticMarkup(createElement(LocaleProvider, { initialLocale: locale }, createElement(ContributionAdjustmentPanel, { preview })));
      const items = html.match(/<li\b[^>]*>[\s\S]*?<\/li>/g);
      const alpha = items.find((item) => item.includes("Alpha holding"));
      const zeta = items.find((item) => item.includes("Zeta holding"));
      assert.match(alpha, /A account/);
      assert.match(alpha, /100/);
      assert.doesNotMatch(alpha, /300/);
      assert.match(zeta, /Z account/);
      assert.match(zeta, /300/);
      assert.doesNotMatch(zeta, /100/);
      assert.match(html, /role="switch" aria-checked="false"/);
      assert.match(html, locale === "en" ? /No usable observation/ : /사용 가능한 관측 없음/);
    }
  });
});
