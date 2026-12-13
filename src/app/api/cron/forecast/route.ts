import { NextResponse } from "next/server";
import { sqlClient } from "@/db/client";
import { isAuthorizedAdminJob } from "@/lib/admin-auth";
import { runForecastJob } from "@/lib/forecast/job";
import { forecastEnabled } from "@/lib/forecast/enabled";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

function reply(status: string, code: number) {
  return NextResponse.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });
}
export async function GET(request: Request) {
  if (!isAuthorizedAdminJob(request.headers)) return reply("unauthorized", 401);
  if (new URL(request.url).searchParams.size) return reply("query_parameters_not_allowed", 400);
  if (!forecastEnabled()) return reply("disabled", 409);
  try {
    const stopAt = Date.now() + 158_000;
    const outcome = await runForecastJob(
      (q, params) =>
        sqlClient.query(q, params, {
          fetchOptions: { signal: AbortSignal.timeout(Math.max(1, Math.min(9000, stopAt - Date.now()))) },
        }),
      process.env.ECOS_API_KEY,
    );
    return reply(outcome.status, outcome.status === "failed" ? 503 : 200);
  } catch {
    return reply("research_unavailable", 503);
  }
}
