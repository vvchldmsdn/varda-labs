import { NextResponse } from "next/server";
import { sqlClient } from "@/db/client";
import { isAuthorizedAdminJob } from "@/lib/admin-auth";
import { collectMacroSeries } from "@/lib/forecast/macro";
import { shiftDay } from "@/lib/forecast/macro-catalog";
import { runForecastJob } from "@/lib/forecast/job";
import { forecastEnabled } from "@/lib/forecast/enabled";

function reply(status: string, code: number) {
  return NextResponse.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });
}
export async function handleForecast(request: Request, recovery: boolean) {
  if (!isAuthorizedAdminJob(request.headers)) return reply("unauthorized", 401);
  if (request.method !== "GET" && request.method !== "POST") return reply("method_not_allowed", 405);
  if (new URL(request.url).searchParams.size) return reply("query_parameters_not_allowed", 400);
  if (!forecastEnabled()) return reply("disabled", 409);
  try {
    if (request.method === "POST") {
      // One authenticated, read-only connectivity check. No caller-supplied
      // URL, series, API key, date, cached body or write to a research table.
      const day = new Date().toISOString().slice(0, 10);
      const start = Date.now();
      const sample = await collectMacroSeries({
        key: "us_fed_target_midpoint",
        fromDate: shiftDay(day, -119),
        toDate: day,
        asOfDate: day,
        recovery,
      });
      return NextResponse.json(
        {
          status: sample.issues[0] ?? "ok",
          rows: sample.observations.length,
          region: process.env.VERCEL_REGION ?? "local",
          elapsedMs: Date.now() - start,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const stopAt = Date.now() + 158_000;
    const outcome = await runForecastJob(
      (q, params) =>
        sqlClient.query(q, params, {
          fetchOptions: { signal: AbortSignal.timeout(Math.max(1, Math.min(9000, stopAt - Date.now()))) },
        }),
      process.env.ECOS_API_KEY?.trim(),
      { recovery },
    );
    return reply(outcome.status, outcome.status === "failed" ? 503 : 200);
  } catch {
    return reply("research_unavailable", 503);
  }
}
