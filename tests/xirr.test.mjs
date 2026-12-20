import assert from "node:assert/strict";
import { test } from "node:test";
import { solveXirr } from "../src/lib/cairn-v2/xirr.ts";

const flow = (day, amount) => ({
  date: new Date(Date.UTC(2020, 0, 1 + day)).toISOString().slice(0, 10),
  amountKrw: String(amount),
});
const annual = (...amounts) => amounts.map((value, index) => flow(365 * index, value));

function checkRate(rows, expected) {
  const result = solveXirr(rows);
  assert.equal(result.status, "ready");
  const rate = Math.expm1(result.logRate);
  assert.ok(Math.abs(rate - expected) < 1e-11, `actual ${rate}, expected ${expected}`);
  // Independent direct-power XNPV on original flows, with no grouping or scaling.
  const start = Math.min(...rows.map(row => Date.parse(row.date)));
  const discounted = rows.map(row =>
    Number(row.amountKrw) / (1 + rate) ** ((Date.parse(row.date) - start) / 86_400_000 / 365));
  const residual = discounted.reduce((sum, value) => sum + value, 0);
  const gross = discounted.reduce((sum, value) => sum + Math.abs(value), 0);
  assert.ok(Math.abs(residual) < gross * 1e-10, `relative residual ${residual / gross}`);
}

test("XIRR uses actual UTC calendar days across leap day and month ends", () => {
  const rows = [
    { date: "2024-02-29", amountKrw: "-250" },
    { date: "2024-01-31", amountKrw: "-1000" },
    { date: "2025-01-31", amountKrw: String(1000 * 1.08 ** (366 / 365) + 250 * 1.08 ** (337 / 365)) },
  ];
  checkRate(rows, 0.08);
  checkRate(annual(100, -110), 0.1);
  checkRate(annual(-100, 0, 81), -0.1);
  assert.deepEqual(solveXirr(annual(-100, 35, -50, 115)), { status: "ready", logRate: 0 });
});

test("XIRR nets signed same-day amounts exactly before discounting", () => {
  const rows = [
    flow(0, "-9007199254740992.001"), flow(0, "9007199254740992"),
    flow(100, "15.293812"), flow(100, "-15.293812"),
    flow(365, "0.0001"), flow(365, "0.001"),
  ];
  checkRate(rows, 0.1);
  checkRate(rows.reverse(), 0.1);
  const small = solveXirr(annual("-1000000000000000000", "1000000000000000001"));
  assert.equal(small.status, "ready");
  assert.ok(Math.abs(small.logRate - 1e-18) < 1e-26);
});

test("XIRR rejects missing, malformed, one-sided or fully offset flows", () => {
  const rows = [flow(0, -100), flow(365, 110)];
  for (const invalid of [
    [], [flow(0, -10)], annual(-100, -10), annual(1, 0, 2),
    [flow(0, -10), flow(0, 10), flow(1, 0)],
    ...["2025-02-29", "2024-04-31", "2024-01-31T23:00:00-08:00"].map(date => [...rows, { date, amountKrw: "1" }]),
    ...[null, undefined, NaN, "", "1,000", "Infinity", "1e-1000"].map(amountKrw => [...rows, { date: rows[0].date, amountKrw }]),
  ]) assert.deepEqual(solveXirr(invalid), { status: "insufficient_data" });
});

test("XIRR isolates multiple roots including narrow pairs and three with opposite endpoint signs", () => {
  for (const rows of [
    annual(-100, 230, -132), // 10%, 20%
    annual(-100, 225, -112.5), // -25%, 50%
    annual(-100, 200.001, -100.001), // 0%, 0.001%
    annual(-1, 6, -11, 6), // 0%, 100%, 200%
  ]) assert.deepEqual(solveXirr(rows), { status: "multiple_roots" });
  assert.deepEqual(solveXirr(annual(-100, 230, -200)), { status: "no_solution" });
  // At z=1.1/(1+r) the polynomial factors as (z-1)(2z^2-2z+1).
  checkRate(annual(-1, 3.3, -4.84, 2.662), 0.1);
});

test("XIRR fails closed at unresolved extrema and deterministic work limits", () => {
  const n = 1e12;
  for (const last of [n - 1, n, n + 1]) {
    assert.deepEqual(solveXirr(annual(-n, 2 * n, -last)), { status: "unresolved" });
  }
  const oscillating = Array.from({ length: 35 }, (_, i) => flow(i, i % 2 ? 1 : -1));
  assert.deepEqual(solveXirr(oscillating), { status: "unresolved" });
  const large = Array(50_001).fill(flow(0, -1));
  large[0] = flow(365, 55_000);
  assert.deepEqual(solveXirr(large), { status: "unresolved" });
});

test("XIRR retains the log rate at extreme gains and losses for short-period compounding", () => {
  for (const factor of [1e-6, 1e30]) {
    const result = solveXirr([flow(0, -1), flow(30, factor)]);
    assert.equal(result.status, "ready");
    assert.ok(Math.abs(Math.exp(result.logRate * 30 / 365) / factor - 1) < 1e-12);
  }
});

test("XIRR verifies 10 and 30 years with 1,000 and 10,000+ interleaved payments", () => {
  for (const [days, count, target] of [[3653, 1000, -0.05], [10958, 10_001, 0.09]]) {
    const rows = [flow(0, -1_000_000)];
    let finalValue = 1_000_000 * (1 + target) ** (days / 365);
    for (let i = 1; i <= count; i++) {
      const day = Math.floor(i * days / (count + 1));
      const amount = i % 2 ? -90 : 70;
      rows.push(flow(day, amount));
      finalValue -= amount * (1 + target) ** ((days - day) / 365);
    }
    rows.push(flow(days, finalValue));
    checkRate(rows, target);
  }
});
