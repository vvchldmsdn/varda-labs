import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { datedExecution, nativeExecution } from "../src/lib/native-execution.ts";
import { projectNativeLedgerRecord } from "../src/lib/native-ledger-records.ts";
import { readPhotoFillHistory } from "../src/lib/trade-photo-ledger.ts";
import { nativeCostAmounts, createNativePortfolioState, applyNativeEvent } from "../src/lib/native-portfolio-ledger.ts";
import { investmentKrwEvidence, projectInvestmentAccount, investmentEventKey } from "../src/lib/native-investment-basis.ts";
import { correctionDraft, tradeCorrectionChanges } from "../src/lib/trade-correction-draft.ts";
import { importIssue, preparePhotoTrade, photoCommands, validPhotoCommands } from "../src/lib/trade-photo-import.ts";
import { photoFillReview, preparePhotoFill } from "../src/lib/trade-photo-fill.ts";
import { parseTradePhoto } from "../src/lib/trade-photo.ts";
import { Decimal } from "../src/lib/money.ts";
import { editLedgerDraft } from "../src/lib/ledger-form-draft.ts";

const [{ tradeInputFromFields }] = await importWithPorts(["src/components/native-trade-input.ts"], {});
const id = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const accountId = id(11), assetId = id(12), ownerUserId = id(13);
const fields = { tradeKind: "fractional", orderAmountKrw: "100000", quantity: "0.12", price: "590",
  reportedFxRate: "1400", fee: "100", feeCurrency: "KRW", netSettlementKrw: "99220" };
const direct = (extra = {}) => tradeInputFromFields("buy", { ...fields, ...extra }, "USD", assetId);
const opening = () => createNativePortfolioState({ accountId, at: "2026-01-01T10:00:00.000Z", cashTracking: "excluded", positions: [] }).state;
const asOf = "2026-01-05T10:00:00.000Z";

test("08:00 Monday date-only buy retains the 70-hour Friday reference with or without other fills", async () => {
  const observed = "2026-01-04T23:00:00.000Z";
  const friday = "2026-01-02T01:00:00.000Z";
  const [{ readNativeInvestmentFx }] = await importWithPorts(["src/db/queries/native-investment-basis.ts"], {
    "@/db/client": { sqlClient: { query: async (_, [from, through]) => {
      assert.equal(through, observed);
      return from <= friday ? [{ rate: "1400", observedAt: friday, fetchedAt: friday, source: "fixture" }] : [];
    } } },
    "@/db/queries/native-portfolio-ledger": { readNativeLedger: async () => assert.fail("unexpected ledger read") },
  });
  const trade = { ...direct({ reportedFxRate: "", netSettlementKrw: "" }), at: asOf,
    dateEvidence: { precision: "date_only", reportedDate: "2026-01-05", timeZone: "Asia/Seoul", policy: "service_day_midpoint" } };
  for (const times of [[asOf], [friday, asOf]]) {
    const execution = datedExecution(trade, await readNativeInvestmentFx(times, observed), observed);
    assert.equal(execution.source, "daily_reference");
    assert.equal(execution.grossKrw.toExactString(), "99120");
  }
});

test("explicit zero costs in USD leave no unexplained net amount in either direction", () => {
  for (const type of ["buy","sell"]) {
    const data={quantity:"1",price:"10",reportedFxRate:"1400",fee:"0",feeCurrency:"USD",tax:"0",taxCurrency:"USD"};
    const enter=netSettlementKrw=>tradeInputFromFields(type,{...data,netSettlementKrw},"USD",assetId);
    assert.equal(nativeExecution(enter("14000")).grossKrw.toExactString(),"14000");
    assert.throws(()=>enter(type==="buy"?"15000":"13000"),/execution_evidence_conflict/);
  }
});

function replay(trades, fx = []) {
  let state = opening();
  const entries = [{ id: id(0), accountId, data: { event: { type: "opening", at: state.at }, state } }];
  for (const [index, trade] of trades.entries()) {
    const event = { ...trade, sequence: index + 1, id: id(index + 1), source: "test", at: `2026-01-0${2 + index}T10:00:00.000Z` };
    const applied = applyNativeEvent(state, event);
    assert.equal(applied.ok, true, applied.reason);
    assert.deepEqual(applied.cashLegs, []);
    state = applied.next;
    entries.push({ id: event.id, accountId, data: { event, state } });
  }
  const projected = projectInvestmentAccount({ id: accountId, state }, entries);
  return { entries, projected, basis: investmentKrwEvidence(projected, fx, asOf) };
}

test("G · exact USD fill and broker FX exclude KRW order, fees and net payment even while settlement is pending", () => {
  const trade = direct();
  const execution = nativeExecution(trade, 1500);
  assert.equal(execution.nativeGross.compare("70.80"), 0);
  assert.equal(execution.grossKrw.toExactString(), "99120");
  assert.equal(execution.fxRate.toExactString(), "1400");
  assert.equal(execution.source, "reported_fx");
  assert.equal(trade.netSettlementKrw, "99220");
  assert.equal(trade.settlement, undefined);
  const { basis } = replay([trade]);
  assert.equal(basis.positions[0].costKrw, "99120");
  assert.equal(basis.trades[0].amountKrw, "99120");
  assert.equal(Decimal.from(trade.quantity).mul("590").mul("1400").sub(basis.trades[0].amountKrw).toExactString(), "0");
  const unconfirmed = direct({ reportedFxRate: "" });
  assert.equal(nativeExecution(unconfirmed).grossKrw, null);
  assert.equal(nativeExecution(unconfirmed).fxRate, null);
  assert.equal(replay([unconfirmed]).basis.positions[0].costKrw, null);
  const gross = direct({ reportedFxRate: "", executionGrossKrw: "99120" });
  assert.equal(nativeExecution(gross, 1500).source, "reported_gross");
  assert.equal(nativeExecution(gross, 1500).grossKrw.toExactString(), "99120");
  assert.throws(() => direct({ executionGrossKrw: "100000" }), /execution_evidence_conflict/);
  assert.throws(() => direct({ netSettlementKrw: "100000", tax: "0", taxCurrency: "KRW" }), /execution_evidence_conflict/);
  assert.notEqual(investmentEventKey(trade), investmentEventKey(unconfirmed));
  assert.equal(investmentEventKey(trade), investmentEventKey(direct({ orderAmountKrw: "123456" })));
});

test("G · missing expenses constrain net debit and credit without fabricating a charge", () => {
  for (const netSettlementKrw of ["99000", "99219"]) assert.throws(() => direct({ netSettlementKrw }), /execution_evidence_conflict/);
  assert.equal(direct({ netSettlementKrw: "99221" }).tax, undefined);
  const sell = netSettlementKrw => tradeInputFromFields("sell", { ...fields, netSettlementKrw }, "USD", assetId);
  assert.throws(() => sell("99021"), /execution_evidence_conflict/);
  assert.equal(sell("99020").tax, undefined);
  assert.equal(sell("99000").tax, undefined);
  assert.throws(() => direct({ fee: "", tax: "", netSettlementKrw: "99119" }), /execution_evidence_conflict/);
});

test("Pre-existing inconsistent KRW settlement and fractional FX remain readable and correctable without establishing a gross", async () => {
  const { entries } = replay([direct({ netSettlementKrw: "" })]);
  const prior = entries[1].data.event;
  delete prior.settlementStatus;
  prior.settlement = { amount: "100000", currency: "KRW" };
  const record = projectNativeLedgerRecord({ id: entries[1].id, accountId, event: prior }, accountId);
  assert.equal(record.legacyFxConflict, true);
  assert.equal(record.grossKrw, null);
  assert.equal(record.fractionalOrder.reportedFxRate, "1400");
  assert.equal(record.amounts.find(a => a.kind === "settlement").amount, "100000");
  assert.equal(nativeExecution(prior, 1500).fxRate, null);
  const account = { id: accountId, state: entries[1].data.state, assets: [] };
  const basis = investmentKrwEvidence(projectInvestmentAccount(account, entries), [], asOf);
  assert.equal(basis.trades[0].amountKrw, null);
  assert.equal(basis.positions[0].costKrw, null);
  const draft = correctionDraft(entries[1].id, prior).fields;
  const correction = tradeInputFromFields("buy", { ...draft, memo: "review" }, "USD", assetId);
  assert.throws(() => tradeInputFromFields("buy", { ...draft, reportedFxRate: "1450" }, "USD", assetId), /execution_evidence_conflict/);
  const [{ replayNativeTrade }] = await importWithPorts(["src/lib/native-ledger-replay.ts"], {});
  const mutation = { accountId, operationId: id(66), expectedSequence: 1, event: { ...correction, at: prior.at },
    history: { reason: "review", notInOpening: true, replaces: entries[1].id } };
  const [revision] = replayNativeTrade([account], entries, mutation);
  assert.equal(revision.effective[1].data.event.memo, "review");
  assert.equal(revision.effective[1].data.event.settlement.amount, "100000");
  assert.throws(() => replayNativeTrade([account], entries, { ...mutation, history: { ...mutation.history, replaces: undefined } }), /execution_evidence_conflict/);
  assert.throws(() => replayNativeTrade([account], entries, { ...mutation, event: { ...mutation.event, quantity: "0.15" } }), /execution_evidence_conflict/);
  const fixed = tradeInputFromFields("buy", { ...draft, total: "99120" }, "USD", assetId);
  assert.equal(nativeExecution(fixed).grossKrw.toExactString(), "99120");
});

test("Photo total survives single, batch and server replay with currency rounding, while mismatches block both paths", async () => {
  const assets = [{ id: assetId, currency: "USD", name: "VOO", ticker: "VOO", quantity: "0" }];
  const state = opening();
  const context = { accounts: [{ id: accountId, assets, state }], entries: [], complete: true, canWrite: true, serverNow: asOf };
  const candidate = { label: "VOO", assetId, accountId, currency: "USD", side: "buy", quantity: "1", price: "100", gross: "110",
    date: "2026-01-03", priceSource: "reported", verified: true, operationId: id(4), key: "a", afterEventId: "", status: "review" };
  const fill = row => preparePhotoFill({ ...photoFillReview(row, assets), verified: true }, assets, [], asOf);
  assert.equal(fill(candidate).issue.reason, "evidence");
  assert.equal(importIssue(candidate, context), "execution_evidence_conflict");
  const row = { ...candidate, price: "100.005", gross: "100.01" };
  const event = tradeInputFromFields("buy", fill(row).value.fields, "USD", assetId);
  assert.equal(event.executionTotal.amount, "100.01");
  for(const mode of ["execution","execution_total"]) {
    const draft=editLedgerDraft(fill(row).value.fields,"buy","inputMode",mode,"USD");
    assert.deepEqual(tradeInputFromFields("buy", draft, "USD", assetId),event);
  }
  assert.equal(event.price, "100.005");
  assert.equal(nativeExecution(event).nativeGross.toExactString(), "100.01");
  const commands = photoCommands([row], () => context);
  assert.equal(commands[0].gross, "100.01");
  const [writer] = await importWithPorts(["src/db/queries/trade-photo-writer.ts"], {
    "@/db/tenant-client": { getTenantSqlClient: () => { throw new Error("unexpected_io"); } },
  });
  const scope = { accounts: context.accounts, entries: [{ id: id(1), accountId, data: { event: { type: "opening", at: state.at }, state } }] };
  const planned = writer.planPhotoTrades(scope, commands, asOf);
  assert.equal(planned.status, "planned", planned.reason);
  const { at, dateEvidence, ...stored } = JSON.parse(planned.writes[0].request).event;
  assert.equal(at, "2026-01-03T10:00:00.000Z");
  assert.equal(dateEvidence.reportedDate, row.date);
  assert.deepEqual(stored, event);
  assert.equal(writer.planPhotoTrades(scope, [{ ...commands[0], gross: "110" }], asOf).reason, "execution_evidence_conflict");
  const next = { ...row, key: "b", operationId: id(6), price: "100.01" };
  assert.equal(importIssue(next, context, [row, next]), "duplicate_photo");
  const old = { ...row, executionTotal: row.gross, type: "buy", at: "2026-01-03T00:30:00Z", dateOnly: false };
  const saved = { ...context, entries: [old] };
  assert.equal(importIssue(next, saved), "duplicate_record");
  assert.equal(importIssue({ ...next, time: "09:30" }, saved), "invalid_time");
  assert.equal(importIssue({ ...next, time: "09:30:00" }, saved), "duplicate_record");
  assert.equal(importIssue({ ...next, time: "09:31:00" }, saved), null);
  assert.equal(importIssue({ ...next, time: "09:31:00" }, context, [{ ...row, time: "09:30:00" }, next]), null);
  assert.equal(writer.planPhotoTrades(scope, [...commands, { ...commands[0], price: "100.01", operationId: id(6) }], asOf).reason, "duplicate_record");
});

test("A single photo uses full scoped import history, rejects incomplete and stale responses", async t => {
  const assets = [{ id: assetId, currency: "USD", name: "VOO" }];
  const old = { accountId, assetId, type: "buy", price: "100", quantity: "1", dateOnly: true, date: "2026-01-02" };
  const response = { scopeAccountId: accountId, sessionKey: "s", canWrite: true, complete: true, accounts: [{ id: accountId, state: { sequence: 101 } }],
    entries: [old, ...Array.from({ length: 100 }, () => ({ ...old, price: "90" }))] };
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "/api/portfolio/ledger?view=import&accountId=" + accountId);
    return Response.json(response);
  });
  const read = () => readPhotoFillHistory(accountId, "s", 101, new AbortController().signal);
  const rows = await read();
  const review = { ...old, side: "buy", currency: "USD", mode: "execution", executionTotal: "", verified: true };
  assert.equal(preparePhotoFill(review, assets, rows.slice(-100), asOf).ok, true);
  assert.equal(preparePhotoFill(review, assets, rows, asOf).issue.reason, "duplicate");
  response.complete = false;
  await assert.rejects(read, /incomplete_history/);
  response.sessionKey = "different";
  await assert.rejects(read, /account_changed/);
});

test("G · dated reference is estimated, never today's rate, and old gross and corrections keep their provenance", () => {
  const trade = direct({ reportedFxRate: "" });
  const reference = { base: "USD", quote: "KRW", rate: "1400", observedAt: "2026-01-02T01:00:00Z",
    fetchedAt: "2026-01-02T02:00:00Z", kind: "daily_reference", source: "fixture" };
  const { basis } = replay([trade], [reference]);
  assert.equal(basis.positions[0].costKrw, "99120");
  assert.equal(basis.trades[0].executionSource, "daily_reference");
  for (const invalid of [{ ...reference, kind: "spot" }, { ...reference, observedAt: asOf, fetchedAt: asOf }]) {
    assert.equal(replay([trade], [invalid]).basis.trades[0].amountKrw, null);
  }
  const historical = { ...trade, settlementStatus: undefined, settlement: { currency: "KRW", amount: "99120" } };
  assert.equal(nativeExecution(historical).source, "legacy_gross");
  assert.equal(nativeExecution(historical).fxRate.toExactString(), "1400");
  for (const original of [historical, direct({ executionGrossKrw: "99120" }), direct({ tradeKind: "general" })]) {
    const prior = { ...original, at: asOf };
    const draft = correctionDraft(id(9), prior);
    const next = tradeInputFromFields("buy", draft.fields, "USD", assetId);
    assert.deepEqual(tradeCorrectionChanges(prior, { ...next, at: asOf }), []);
    assert.equal(nativeExecution(next).grossKrw.toExactString(), "99120");
  }
});

test("A current date-only fill before its 19:00 ordering midpoint admits only evidence already observed", () => {
  const dateEvidence = { precision: "date_only", reportedDate: "2026-01-02", timeZone: "Asia/Seoul", policy: "service_day_midpoint" };
  const trade = { ...direct({ reportedFxRate: "" }), dateEvidence };
  const { projected, entries } = replay([trade]);
  const morning = "2026-01-01T23:00:00Z";
  const later = { base: "USD", quote: "KRW", rate: "1500", observedAt: "2026-01-02T01:00:00Z",
    fetchedAt: "2026-01-02T02:00:00Z", kind: "daily_reference", source: "fixture" };
  const known = { ...later, observedAt: "2026-01-01T22:30:00Z", fetchedAt: "2026-01-01T22:31:00Z", rate: "1400" };
  const basis = investmentKrwEvidence(projected, [known, later], morning);
  assert.equal(basis.trades[0].amountKrw, "99120");
  assert.equal(basis.positions[0].costKrw, "99120");
  assert.equal(investmentKrwEvidence(projected, [later], morning).positions[0].costKrw, null);
  assert.equal(projected.state.positions[0].costLots[0].at, "2026-01-02T10:00:00.000Z");
  assert.throws(() => projectInvestmentAccount({ id: accountId, state: entries.at(-1).data.state }, entries, { asOf: morning }), /investment_execution_order_unknown/);
});

test("G · reviewed partial fill, batch, retry validation and manual entry retain the same evidence", () => {
  const lines = ["매수 소수점 부분체결 취소", "VOO", "체결일 2026.01.02", "원화 주문금액 100,000원",
    "체결수량 0.12주", "체결단가 590USD", "적용환율 1,400원", "원화체결대금 99,120원", "순출금액 99,220원"]
    .map((text, i) => ({ text, bbox: { x0: 10, x1: 180, y0: 50 * i, y1: 50 * i + 20 } }));
  const [candidate] = parseTradePhoto(lines, 1000, 1600).rows;
  assert.equal(candidate.netSettlementKrw, "99220");
  assert.equal(candidate.executionGrossKrw, "99120");
  const mixed = parseTradePhoto(lines.map(line => ({ ...line, text: line.text.replace("원화체결대금", "체결금액") })), 1000, 1600).rows[0];
  assert.equal(mixed.executionGrossKrw, "99120");
  assert.equal(mixed.gross, "");
  assert.equal(mixed.currency, "USD");
  const assets = [{ id: assetId, currency: "USD", name: "VOO", ticker: "VOO" }];
  const context = { accounts: [{ id: accountId, assets, state: opening() }], entries: [], canWrite: true, complete: true, serverNow: asOf };
  const row = { ...candidate, accountId, assetId, key: "fixture", status: "review", operationId: id(3), afterEventId: "", verified: true,
    fee: "100", chargeCurrency: "KRW" };
  const commands = photoCommands([row], () => context);
  assert.equal(validPhotoCommands(commands), true);
  assert.equal(validPhotoCommands([{ ...commands[0], reportedFxRate: "1e4" }]), false);
  const { at, dateEvidence, ...event } = preparePhotoTrade(row, context, [row]).event;
  assert.equal(dateEvidence.reportedDate, row.date);
  assert.equal(at, "2026-01-02T10:00:00.000Z");
  assert.deepEqual(event, direct({ executionGrossKrw: "99120" }));
  const single = preparePhotoFill({ ...photoFillReview(candidate, assets), verified: true }, assets, [], asOf);
  assert.equal(single.ok, true);
  assert.deepEqual(tradeInputFromFields("buy", { ...single.value.fields, fee: "100", feeCurrency: "KRW" }, "USD", assetId), event);
  assert.equal(importIssue({ ...row, reportedFxRate: "1500" }, context), "execution_evidence_conflict");
  assert.equal(importIssue(row, { ...context, entries: [{ ...row, type: "buy", operationId: id(7) }] }), "duplicate_record");
});

test("H · record reads join all proportional acquisition lots, keep pre-cost realized profit separate and reject version mixing", async () => {
  const fill = (kind, quantity, price) => tradeInputFromFields(kind, { quantity, price, fee: "100", tax: "50" }, "KRW", assetId);
  const { projected, basis, entries } = replay([fill("buy", "10", "10000"), fill("buy", "10", "20000"), fill("sell", "5", "18000")]);
  const position = projected.state.positions[0];
  assert.equal(position.quantity, "15");
  const cost = nativeCostAmounts(position.costLots).reduce((sum, row) => sum.add(row.amount), Decimal.from(0));
  assert.equal(cost.toExactString(), "225000");
  const value = Decimal.from(position.quantity).mul("18000");
  assert.equal(value.toExactString(), "270000");
  assert.equal(value.sub(cost).toExactString(), "45000");
  assert.equal(value.sub(cost).div(cost).toExactString(), "0.2");
  assert.equal(basis.trades[2].realizedPnlKrw, "15000");
  const last = entries[3], row = { id: last.id, accountId, native_sequence: 3, event: last.data.event, assetName: "Test", ticker: "ZZ" };
  const page = { account: { id: accountId, name: "Fixture", sequence: 3 }, bounded: true, rows: [row] };
  const [records] = await importWithPorts(["src/db/queries/native-ledger-records.ts"], {
    "@/db/tenant-client": { getTenantSqlClient: () => ({ transaction: async () => [[], [page]] }) },
  });
  const read = (extra = {}) => records.readNativeLedgerRecords({ ownerUserId }, accountId, {}, async (tenant, account) => {
    assert.equal(tenant.ownerUserId, ownerUserId);
    assert.equal(account, accountId);
    return [{ ...basis, accountId, ...extra }];
  });
  const result = await read();
  assert.equal(result.state, "ready");
  assert.equal(result.records[0].disposedCostKrw, "75000");
  assert.equal(result.records[0].realizedPnlKrw, "15000");
  assert.equal((await read({ sourceSequence: 4 })).state, "changed");
  assert.equal((await read({ accountId: id(8) })).records[0].realizedPnlKrw, null);
  const [view] = await importUiWithPorts(["src/components/native-ledger-records.tsx"], {});
  const html = renderToStaticMarkup(createElement(view.NativeRecordItem, { record: result.records[0], locale: "ko", journal: true }));
  assert.match(html, /매도 실현손익.*\+15,000 KRW/);
});
