import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { importWithPorts } from "./helpers/import-with-ports.mjs";
import { csvInstrument, parseTradeCsv, tradeCsvHeader, tradeCsvExample, tradeCsvHeaderEn } from "../src/lib/trade-csv.ts";
import {
  importDay, importIssue, photoCommands, preparePhotoTrade, validPhotoCommands, savePhotoTrades, orderedFillIndices,
} from "../src/lib/trade-photo-import.ts";
import { readPhotoDraft, savePhotoDraft, photoRecovery } from "../src/lib/trade-photo-draft.ts";
import { resolveNativeTrade } from "../src/lib/native-portfolio-ledger.ts";

const header = "date,ticker,side,quantity,price,currency";
const basic = "2026-10-22,VOO,buy,0.01234567,500.25,USD";
const table = tradeCsvHeader + "\r\n" + tradeCsvExample;
const assetId = randomUUID(), accountId = randomUUID();
const assets = [{ id: assetId, ticker: "VOO", name: "ETF A", market: "us", assetType: "etf", currency: "USD", quantity: "0.00000000", archived: true }];
const state = {
  version: 1, accountId, startedAt: "2026-09-01T00:00:00Z", at: "2026-09-01T00:00:00Z", sequence: 0, positions: [],
  cashTracking: "excluded", cash: { KRW: null, USD: null },
};
const context = {
  sessionKey: "b".repeat(64), canWrite: true, complete: true, serverNow: "2026-10-25T13:00:00Z", entries: [],
  accounts: [{ id: accountId, name: "Test account", state, active: true, assets }],
};
const reviewed = (patch = {}) => ({
  ...parseTradeCsv(table).rows[0], key: randomUUID(), operationId: randomUUID(), accountId, assetId,
  verified: true, status: "review", afterEventId: "", ...patch,
});

test("unrelated date-only rows do not disable time ordering in another account or holding",()=>{
  const base={date:"2025-05-02",accountId:"a",assetId:"a1"};
  const rows=[{...base,time:"14:26:10"},{...base,assetId:"a2"},{...base,time:"14:25:20"},{...base,accountId:"b"}];
  assert.deepEqual(orderedFillIndices(rows),[2,1,0,3]);
  assert.deepEqual(orderedFillIndices([...rows,{...base,afterEventId:"first"}]),[0,1,2,3,4]);
});

test("broker tables preserve quoted numerics, leading ticker zeroes and explicit time, without inventing an omitted time", () => {
  const { rows, errors } = parseTradeCsv('\uFEFF거래일,종목코드,종목명,매매구분,체결수량,체결단가,통화\r\n20261022,005930,"주식 ""가"", A",매도,"1,200","71,000",KRW\r\n');
  assert.deepEqual(errors, []);
  assert.equal(rows[0].ticker, "005930");
  assert.equal(rows[0].name, '주식 "가", A');
  assert.equal(rows[0].quantity, "1200");
  assert.equal(rows[0].price, "71000");
  assert.equal(rows[0].time, undefined);
  assert.equal(rows[0].side, "sell");
  const pasted = parseTradeCsv("Trade Date\tSymbol\tSide\tQty\tPrice\tCurrency\tStatus\n2026.10.22 23:10:00\tvoo\tBUY\t0.00000001\t1,000.25\tusd\tFilled");
  assert.equal(pasted.rows[0].date, "2026-10-22");
  assert.equal(pasted.rows[0].time, "23:10:00");
  assert.equal(pasted.rows[0].quantity, "0.00000001");
  assert.equal(pasted.rows[0].price, "1000.25");
  assert.equal(csvInstrument(pasted.rows[0], assets), assetId);
  assert.deepEqual(parseTradeCsv(tradeCsvHeaderEn + "\n" + tradeCsvExample.replace("매수", "buy")).rows, parseTradeCsv(table).rows);
});

test("broker table rejects malformed, ambiguous, private and unfilled rows without importing any part of the input", () => {
  for (const [input, issue] of [
    [header + ",accountNumber\n" + basic + ",private", "unknown"],
    [header + ",결제금액\n" + basic + ",100", "unknown"],
    [header.replace("price", "주문단가") + "\n" + basic, "unknown"],
    [header + ",qty\n" + basic + ",1", "duplicate"],
    [header.replace(",price", "") + "\n" + basic, "header"],
    [header + ",status\n" + basic + ",미체결", "status"],
    [header + "\n" + basic.replace("VOO", "=formula"), "instrument"],
    [header + "\n" + basic.replace("buy", "배당"), "side"],
    [header + "\n" + basic.replace("USD", "EUR"), "currency"],
    [header + "\n" + basic.replace("500.25", "1,200"), "columns"],
    [header + "\n" + basic.replace("500.25", '"1,200'), "quote"],
    [header + "\n" + basic.replace("500.25", "1e3"), "price"],
    [header + "\n" + basic.replace("0.01234567", "0"), "quantity"],
    [header + "\n" + basic.replace("2026-10-22", "2026-02-30"), "date"],
    [table.replace("23:10:15", "24:00:00"), "time"],
    [table.replace("23:10:15", "14:25"), "time"],
    [table.replace("23:10:15", "1425"), "time"],
    [table.replace("23:10:15", "03:20Z"), "time"],
    [table.replace("10000", "0"), "order"],
    [table.replace("0,,USD", "0,,"), "charges"],
    [table.replace("0,,USD", "0.003,,USD"), "charges"],
    [table.replace("0,,USD", "1.1,,KRW"), "charges"],
    [table + "x".repeat(256 * 1024), "large"],
  ]) {
    const result = parseTradeCsv(input);
    assert.equal(result.errors[0]?.issue, issue);
    assert.deepEqual(result.rows, []);
    assert.ok(!JSON.stringify(result).includes("private"));
  }
  const mixed = parseTradeCsv([header, basic, "", basic.replace("0.01234567", "0.123456789"), basic.replace("500.25", "0")].join("\n"));
  assert.deepEqual(mixed.errors.map((e) => [e.line, e.issue]), [[4, "quantity"], [5, "price"]]);
  assert.deepEqual(mixed.rows, []);
  const full = [header, ...Array(50).fill(basic)].join("\n");
  assert.equal(parseTradeCsv(full).rows.length, 50);
  assert.equal(parseTradeCsv(full + "\n" + basic).errors[0].issue, "limit");
  assert.equal(parseTradeCsv(full, 49).errors[0].issue, "limit");
});

test("broker instrument matching requires one exact account listing and consistent supplied evidence", () => {
  const row = parseTradeCsv(table).rows[0];
  assert.equal(csvInstrument(row, assets), assetId);
  assert.equal(csvInstrument(row, []), "");
  assert.equal(csvInstrument(row, [...assets, { ...assets[0], id: randomUUID() }]), "");
  assert.equal(csvInstrument({ ...row, currency: "KRW" }, assets), "");
  assert.equal(csvInstrument({ ...row, name: "ETF B" }, assets), "");
  assert.equal(csvInstrument({ ...row, ticker: "VO" }, assets), "");
  assert.equal(importIssue(reviewed({ accountId: randomUUID() }), context), "opening_required");
  assert.equal(importIssue(reviewed({ currency: "KRW" }), context), "currency_mismatch");
  assert.equal(importIssue(reviewed({ verified: false }), context), "review_required");
});

test("CSV execution evidence keeps KRW budget, EIGHT-place fill, zero fee, unknown tax and settlement distinct", () => {
  const row = reviewed();
  const { event } = preparePhotoTrade(row, context, [row]);
  assert.equal(event.at, "2026-10-22T14:10:15.000Z");
  assert.equal(event.dateEvidence, undefined);
  assert.deepEqual(event.fractionalOrder, { amountKrw: "10000" });
  assert.equal(event.quantity, "0.01234567");
  const execution = resolveNativeTrade(event);
  assert.deepEqual(execution.calculatedConsideration, { amount: "6.1759214175", currency: "USD" });
  assert.equal(execution.settlement, null);
  assert.equal(execution.tax, null);
  assert.deepEqual(execution.fee, { amount: "0", currency: "USD" });
  const [plain] = parseTradeCsv(header + "\n" + basic).rows;
  const unknown = { ...plain, accountId, assetId, key: "plain", operationId: randomUUID(), verified: true, afterEventId: "", status: "review" };
  const result = preparePhotoTrade(unknown, context, [unknown]).event;
  assert.equal(result.fractionalOrder, undefined);
  assert.equal(result.fee, undefined);
  assert.equal(result.dateEvidence.reportedDate, "2026-10-22");
  assert.equal(result.dateEvidence.precision, "date_only");
});

test("KST cutoff, opening, future and duplicates agree for exact fills and date-only evidence", () => {
  const overnight = reviewed({ date: "2026-10-23", time: "06:59:59" });
  assert.equal(importDay(overnight), "2026-10-22");
  assert.equal(importDay({ ...overnight, time: "07:00:00" }), "2026-10-23");
  const other = reviewed();
  assert.equal(importIssue(overnight, context, [other, overnight]), null);
  assert.equal(importIssue(overnight, context, [{ ...other, time: "" }, overnight]), "duplicate_photo");
  assert.equal(importIssue(overnight, context, [reviewed({ date: overnight.date, time: overnight.time }), overnight]), "duplicate_photo");
  const entry = { ...other, id: "existing", type: "buy", dateOnly: false, at: "2026-10-22T14:10:15.000Z" };
  assert.equal(importIssue(overnight, { ...context, entries: [entry] }), null);
  assert.equal(importIssue(overnight, { ...context, entries: [{ ...entry, dateOnly: true }] }), "duplicate_record");
  assert.equal(importIssue(overnight, { ...context, entries: [{ ...entry, at: "2026-10-22T21:59:59Z" }] }), "duplicate_record");
  assert.equal(importIssue(reviewed({ date: "2026-09-01", time: "09:00:00" }), context), "included_in_opening");
  assert.equal(importIssue(reviewed({ date: "2026-09-01", time: "09:00:01" }), context), null);
  assert.equal(importIssue(reviewed({ date: "2026-10-25", time: "22:00:01" }), context), "invalid_date");
});

test("CSV draft and recovery allow only reviewed values, and recheck an uncertain write before resubmitting", async () => {
  const row = reviewed({ fileName: "private.csv", raw: "private text", tax: "0.01" });
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  assert.ok(savePhotoDraft(storage, context.sessionKey, [row], row.key));
  assert.equal(readPhotoDraft(storage, "c".repeat(64)), null);
  const [restored] = readPhotoDraft(storage, context.sessionKey).rows;
  assert.equal(restored.csvLine, 2);
  assert.equal(restored.time, row.time);
  assert.equal(restored.source, "csv");
  assert.equal(restored.fee, "0");
  assert.equal(restored.tax, "0.01");
  assert.ok(![...data.values()].join("").includes("private"));
  const commands = photoCommands([restored], () => context);
  assert.equal(validPhotoCommands(commands), true);
  for (const patch of [{ raw: "private" }, { label: "VOO" }, { csvLine: 2 }, { source: "manual" }, { time: "24:00:00" }, { time: null },
    { chargeCurrency: "" }, { chargeCurrency: "EUR" }, { fee: "-1" }, { fee: 0 }, { tax: null }, { tax: "00" }, { source: "broker" },
    { orderKrw: "0" }, { settlement: "0" }, { quantity: "0.123456789" }]) {
    assert.equal(validPhotoCommands([{ ...commands[0], ...patch }]), false);
  }
  const recovery = photoRecovery(storage, context.sessionKey), calls = [];
  const port = { ...recovery,
    post: async () => { calls.push("send"); throw new Error("timeout"); },
    lookup: async (stored) => { calls.push("check"); assert.deepEqual(stored, commands); return "existing"; },
  };
  await assert.rejects(savePhotoTrades(commands, port), /timeout/);
  await savePhotoTrades(recovery.read(), port);
  assert.deepEqual(calls, ["send", "check"]);
  assert.equal(recovery.read(), null);
});

test("CSV writer replays reversed overnight executions chronologically without cash or partial writes", async () => {
  const [writer] = await importWithPorts(["src/db/queries/trade-photo-writer.ts"], {
    "@/db/tenant-client": { getTenantSqlClient: () => { throw new Error("no_database"); } },
  });
  const scope = { accounts: context.accounts, entries: [{ id: "opening", operationId: "opening", accountId,
    data: { event: { type: "opening", at: state.at }, state, effect: null } }] };
  const sell = reviewed({ side: "sell", date: "2026-10-23", time: "00:01:00", quantity: "0.01", fractional: false, tax: "0.02" });
  const buy = reviewed();
  const commands = photoCommands([sell, buy], () => context);
  const plan = writer.planPhotoTrades(scope, commands, context.serverNow);
  assert.equal(plan.status, "planned");
  assert.deepEqual(plan.writes.map((w) => w.operationId), [buy.operationId, sell.operationId]);
  const request = JSON.parse(plan.writes[1].request);
  assert.ok(!request.history.reason.includes("사진"));
  assert.deepEqual(request.event.tax, { amount: "0.02", currency: "USD" });
  const [result] = JSON.parse(plan.writes[1].replay);
  assert.equal(result.next.positions[0].quantity, "0.00234567");
  assert.deepEqual(result.next.cash, { KRW: null, USD: null });
  assert.deepEqual(result.effective.at(-1).data.effect.cashLegs, []);
  assert.deepEqual(writer.planPhotoTrades(scope, [{ ...commands[0], quantity: "1" }, commands[1]], context.serverNow),
    { status: "invalid", reason: "insufficient_quantity", index: 0 });
  assert.deepEqual(writer.planPhotoTrades(scope, [commands[1], { ...commands[1], operationId: randomUUID() }], context.serverNow),
    { status: "invalid", reason: "duplicate_record", index: 1 });
  assert.deepEqual(state.positions, []);
});

test("fifty historical fills can be planned together and the fifty-first cannot be truncated", async () => {
  const [writer] = await importWithPorts(["src/db/queries/trade-photo-writer.ts"], {
    "@/db/tenant-client": { getTenantSqlClient: () => assert.fail("preview must not write") },
  });
  const scope = { accounts: context.accounts, entries: [{ id: "opening", operationId: "opening", accountId,
    data: { event: { type: "opening", at: state.at }, state, effect: null } }] };
  const rows = Array.from({length:50},(_,i) => reviewed({time:"14:00:"+String(49-i).padStart(2,"0")}));
  const commands = photoCommands(rows,()=>context);
  const plan = writer.planPhotoTrades(scope,commands,context.serverNow);
  assert.equal(plan.status,"planned",plan.reason);
  assert.equal(plan.writes.length,50);
  assert.equal(plan.writes[0].operationId,rows[49].operationId);
  const [{next}]=JSON.parse(plan.writes.at(-1).replay);
  assert.equal(next.positions[0].quantity,"0.6172835");
  assert.deepEqual(next.cash,state.cash);
  assert.throws(()=>photoCommands([...rows,reviewed()],()=>context),/invalid_request/);
});
