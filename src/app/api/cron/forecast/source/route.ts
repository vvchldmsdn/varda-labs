import { sqlClient } from "@/db/client";
import { forecastEnabled } from "@/lib/forecast/enabled";
import { byteLimit, acceptSource, verifySource } from "@/lib/forecast/us-source";
export const runtime = "nodejs";
export const maxDuration = 180;

function reply(value: object, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!forecastEnabled()) return reply({ status: "disabled" }, 409);
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_.-]{80,8192})$/)?.[1];
  if (!token) return reply({ status: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (
    !request.body ||
    new URL(request.url).search ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > byteLimit ||
    request.headers.get("content-type") !== "application/json"
  )
    return reply({ status: "invalid" }, 400);
  const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const reader = request.body.getReader();
  const raw = new Uint8Array(length);
  let n = 0,
    event;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (n + chunk.value.length > length) {
        await reader.cancel();
        return reply({ status: "invalid" }, 400);
      }
      raw.set(chunk.value, n);
      n += chunk.value.length;
    }
    if (n !== length) return reply({ status: "invalid" }, 400);
    event = await verifySource(token, raw, day, process.env.VERCEL_GIT_COMMIT_SHA);
  } catch {
    return reply({ status: "unauthorized" }, 401);
  }
  try {
    const stop = Date.now() + 155000;
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (body.mode === "core_plan" || body.mode === "core_deliver") {
      if (event !== "schedule" && event !== "workflow_dispatch") return reply({ status: "unauthorized" }, 403);
      if (process.env.MARKET_CYCLE_CRON_WRITE_ENABLED !== "true") return reply({ status: "disabled" }, 409);
      const { recoverCoreFactors } = await import("@/lib/market-data/core-factor-recovery");
      return reply(await recoverCoreFactors(day, body));
    }
    return reply(
      await acceptSource(
        (q, p) =>
          sqlClient.query(q, p, {
            fetchOptions: { signal: AbortSignal.timeout(Math.max(1, Math.min(9000, stop - Date.now()))) },
          }),
        day,
        body,
        event,
      ),
    );
  } catch {
    return reply({ status: "rejected" }, 422);
  }
}
