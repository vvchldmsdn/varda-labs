// Dedicated GitHub-hosted job. No dependency installation, database URL,
// shared cron secret or user input. Raw pages and tokens are memory-only.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { collectMacroSeries, MACRO_CATALOG } from "../src/lib/forecast/macro.ts";
import { shiftDay } from "../src/lib/forecast/macro-catalog.ts";

const run = promisify(execFile);
const endpoint = "https://varda-labs.vercel.app/api/cron/forecast/source";
const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const probe = process.env.GITHUB_EVENT_NAME === "push";

async function submit(data, timeout = 18000) {
  const body = JSON.stringify({ day, ...data });
  if (Buffer.byteLength(body) > 1500000) throw Error("too_large");
  const audience = endpoint + "/" + day + "/" + createHash("sha256").update(body).digest("hex");
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", audience);
  const id = await fetch(url, {
    headers: { Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!id.ok) throw Error("token");
  const jwt = (await id.json()).value;
  if (typeof jwt !== "string" || jwt.length < 80) throw Error("token");
  const result = await fetch(endpoint, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    headers: { "content-type": "application/json", authorization: "Bearer " + jwt },
  });
  if (!result.ok) return { status: "http_" + result.status };
  return result.json();
}

async function main() {
  const report = probe ? null : await submit({ mode: "plan" });
  if (report?.status === "deferred") {
    console.log("US series still pending", report.remaining);
    throw Error("partial");
  }
  const plan = probe
    ? { day, targets: [{ key: "us_fed_target_midpoint", fromDate: shiftDay(day, -119), toDate: day }] }
    : report.plan;
  if (plan === null) {
    console.log("No US releases awaiting recovery");
    return;
  }
  if (!plan || plan.day !== day || !Array.isArray(plan.targets) || plan.targets.length > 17)
    throw Error("plan");
  const queue = [...plan.targets];
  const pages = new Map();
  const stop = Date.now() + 215000;
  let failures = 0,
    calls = 0,
    blocked = false;
  async function worker() {
    while (queue.length && !blocked && Date.now() + 20000 < stop) {
      const target = queue.shift();
      if (!MACRO_CATALOG.some((s) => s.key === target.key && s.source.includes("FRED")))
        throw Error("invalid_target");
      const result = await collectMacroSeries({
        key: target.key,
        fromDate: target.fromDate,
        toDate: target.toDate,
        asOfDate: day,
        recovery: true,
        fetchImpl: async (url, config) => {
          const uri = new URL(url);
          if (!["https://fred.stlouisfed.org", "https://www.federalreserve.gov"].includes(uri.origin))
            throw Error("origin");
          if (pages.has(url)) return new Response(pages.get(url));
          if (blocked || calls >= 22 || Date.now() >= stop) throw Error("budget");
          calls++;
          const { stdout } = await run(
            "curl",
            [
              "-4",
              "--silent",
              "--proto",
              "=https",
              "--max-time",
              "19",
              "--max-filesize",
              "700000",
              "--write-out",
              "\\n%{http_code}",
              url,
            ],
            { encoding: "utf8", maxBuffer: 710000, signal: config.signal },
          );
          const status = Number(stdout.slice(-3));
          if (status === 429) blocked = true;
          if (status !== 200) throw Error("http");
          const text = stdout.slice(0, -4);
          pages.set(url, text);
          return new Response(text);
        },
      });
      const success = result.observations.some((o) => o.value !== null);
      failures = success ? 0 : failures + 1;
      if (failures >= 4) blocked = true;
    }
  }
  await Promise.all([worker(), worker()]);
  console.log("Requested series", plan.targets.length, "public requests", calls, "responses", pages.size);
  if (!pages.size) throw Error("no_data");
  const data = { mode: probe ? "probe" : "deliver", ticket: plan.ticket, pages: [...pages] };
  // A push checks connectivity and workload authentication only. Wait for
  // the matching Vercel deployment without downloading the series again.
  for (let attempt = 0; attempt < (probe ? 10 : 1); attempt++) {
    const result = await submit(data, probe ? 18000 : 172000);
    if (probe && ["http_401", "http_404", "http_405"].includes(result.status)) {
      console.log("Waiting for matching deployment", attempt + 1, result.status);
      await delay(24000);
      continue;
    }
    if (probe && result.status === "verified") {
      console.log("Verified signed FRED observations", result.rows);
      return;
    }
    if (!probe && ["completed", "partial"].includes(result.status)) {
      console.log("Restored series", result.restored, "unresolved", result.remaining);
      if (result.remaining) throw Error("partial");
      return;
    }
    throw Error("rejected");
  }
  throw Error("deployment");
}
main().catch((e) => {
  const known = ["plan", "token", "origin", "no_data", "partial", "rejected", "deployment", "too_large"];
  console.error("US source check failed", known.includes(e.message) ? e.message : "transport");
  process.exitCode = 1;
});
