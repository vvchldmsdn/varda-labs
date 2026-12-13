import { test } from "node:test";
import assert from "node:assert/strict";
import { STATE_POLICY, stateInputs } from "../src/lib/forecast/state-input.ts";
import { researchAxis, runStudy, historicalWindows } from "../src/lib/forecast/study.ts";
import { shiftRiskDate as shift } from "../src/lib/shared-domain/portfolio-risk-calendar.ts";
import { assessStates } from "../src/lib/forecast/conditional.ts";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

const day = "2026-12-13",
  axis = researchAxis(day),
  dates = axis.slice(-253),
  last = dates.at(-1);
const series = (i, date, value, published = null) => ({
  series: STATE_POLICY.factors[i],
  date,
  value,
  published,
  received: "2026-12-13T00:01:00Z",
  fingerprint: [i, date].join("/"),
});

test("forecast state lags, strict publication, missing base and vintage", () => {
  const rows = [
    series(0, "2026-12-09", 4),
    series(0, "2026-12-10", 5),
    series(1, "2026-12-10", 3),
    series(2, "2026-11-30", 1345),
    series(2, "2026-12-01", 1390, last),
    series(3, "2026-09-01", 110),
    series(4, "2026-09-01", 90),
    series(3, "2026-10-01", 105),
    series(4, "2025-09-01", 100),
  ];
  const base = series(3, "2025-09-01", 100);
  const snapshot = stateInputs([...rows, base], dates);
  assert.deepEqual(snapshot.currentDates, [
    "2026-12-09",
    "2026-12-10",
    "2026-11-30",
    "2026-09-01",
    "2026-09-01",
  ]);
  assert.equal(snapshot.current.usRate, 4);
  assert.equal(snapshot.current.fx, 1345);
  assert.ok(Math.abs(snapshot.current.inflation - 10) < 1e-10);
  assert.ok(Math.abs(snapshot.current.production + 10) < 1e-10);
  assert.deepEqual(stateInputs(rows, dates).missing, ["us_cpi"]);
  assert.equal(stateInputs([...rows, { ...base, published: last }], dates).current, null);
  assert.ok(snapshot.sources.some((x) => x.received === base.received && x.fingerprint === base.fingerprint));
  assert.throws(() => stateInputs([...rows, base, base], dates), /invalid_macro_history/);
  assert.throws(() => stateInputs(rows, dates.slice(1)), /invalid_state_axis/);
});

test("too little effective support only blocks that window, and older windows rotate per horizon", async () => {
  const rows = [];
  for (let d = "2023-01-01"; d <= last; d = shift(d, 1)) {
    rows.push(series(0, d, d >= shift(dates.at(-2), -3) ? 4 : 5), series(1, d, 3), series(2, d, 1300));
    if (d.endsWith("-01")) rows.push(series(3, d, 100), series(4, d, 100));
  }
  const f = stateInputs(rows, dates);
  const assessed = assessStates(f.states, f.current);
  assert.equal(assessed.observed, 252);
  assert.ok(assessed.effectiveCount < 63);
  let due = false;
  const recent = historicalWindows(axis, 21, 252)[0].cutoff;
  const result = await runStudy(
    async (q) => {
      if (q.includes("select kind,cutoff"))
        return [{ kind: "live", pending: true, cutoff: dates[10], horizon: 21 }];
      if (q.includes("select summary")) return [{ issues: ["retro_training_missing_" + recent + ":126"] }];
      if (q.includes("from fx_rates")) due = true;
      return [];
    },
    { day, id: "test" },
    Date.now() + 60000,
    rows,
  );
  assert.ok(result.issues.includes("insufficient_macro_effective_count"));
  assert.ok(due && result.issues.some((i) => i.startsWith("outcome_missing_")));
  const keys = result.issues.filter((i) => i.endsWith(":21"));
  assert.equal(keys.length, 2);
  assert.ok(keys.includes("retro_training_missing_" + recent + ":21"));
  assert.equal(result.issued, 0);
});

test("an unverified remote target cannot activate collection with a flag", async () => {
  const [{ forecastEnabled }] = await importWithPorts(["src/lib/forecast/enabled.ts"], {});
  const enabled = { FORECAST_RESEARCH_ENABLED: "true" };
  assert.equal(forecastEnabled({ ...enabled, VERCEL_ENV: "production" }), false);
  assert.equal(forecastEnabled({ ...enabled, VERCEL_ENV: "preview" }), false);
  assert.equal(forecastEnabled({ ...enabled, DATABASE_URL: "postgres://user@invalid.example/test" }), false);
  assert.equal(forecastEnabled({ ...enabled, DATABASE_URL: "postgres://localhost/test" }), true);
  assert.equal(forecastEnabled({ FORECAST_RESEARCH_ENABLED: "false" }), false);
});
