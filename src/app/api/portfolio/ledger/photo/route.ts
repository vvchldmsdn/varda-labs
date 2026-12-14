import { readSharedBackendRuntime } from "@/lib/shared-backend/runtime";
import { createHash } from "node:crypto";
import { lookupPhotoOperations, writePhotoTrades } from "@/db/queries/trade-photo-writer";
import { isSameOriginAuthRequest } from "@/lib/auth/auth-request-validation";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { releaseOwnerAllowed } from "@/lib/release-admission";
import { validPhotoCommands } from "@/lib/trade-photo-import";
import { validPhotoOperationIds } from "@/lib/trade-photo-draft";
import { notifyTradeSnapshotRepair } from "@/lib/snapshots/trade-repair";

export const runtime = "nodejs";
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
async function batchBody(request: Request) {
  const max = 32_768;
  if (!request.body || Number(request.headers.get("content-length")) > max) return null;
  const reader = request.body.getReader();
  try {
    let length = 0;
    const bytes = new Uint8Array(max);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > max) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, length);
      length += value.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
export async function POST(request: Request) {
  try {
    if (
      new URL(request.url).search ||
      !isSameOriginAuthRequest(request) ||
      request.headers.get("content-type")?.split(";")[0].trim() !== "application/json"
    )
      return reply({ error: "invalid_request" }, 400);
    const body = await batchBody(request);
    const expiredLookup = body?.checkOnly === true && validPhotoOperationIds(body.operationIds);
    if (
      !body ||
      typeof body.sessionKey !== "string" ||
      (!expiredLookup && !validPhotoCommands(body.commands)) ||
      typeof body.checkOnly !== "boolean" ||
      Object.keys(body).length !== 3
    )
      return reply({ error: "invalid_request" }, 400);
    const subject = await readCurrentSessionSubject();
    if (subject.state !== "authenticated") return reply({ error: "sign_in_required" }, 401);
    const sessionKey = createHash("sha256").update(`native-ledger\0${subject.provider}\0${subject.providerSubject}`).digest("hex");
    if (sessionKey !== body.sessionKey) return reply({ error: "account_changed" }, 409);
    const tenant = await resolveCurrentTenantContext();
    if (!tenant.ok) return reply({ error: "account_unavailable" }, tenant.failure.httpStatus);
    if (expiredLookup) {
      const result = await lookupPhotoOperations(tenant.tenantContext, body.operationIds);
      return result.status === "invalid" ? reply({ error: result.reason }, 409) : reply({ status: result.status });
    }
    if (
      !body.checkOnly &&
      (!(await readSharedBackendRuntime()).mutations || !releaseOwnerAllowed(process.env, "NATIVE_LEDGER", tenant.tenantContext.ownerUserId))
    )
      return reply({ error: "write_unavailable" }, 403);
    const result = await writePhotoTrades(tenant.tenantContext, body.commands, body.checkOnly);
    if (result.status === "invalid") return reply({ error: result.reason, index: result.index }, result.reason === "conflict" ? 409 : 400);
    if (result.status === "created") {
      for (const id of new Set<string>(body.commands.map((row: { accountId: string }) => row.accountId))) {
        try {
          notifyTradeSnapshotRepair(tenant.tenantContext, id);
        } catch {
          /* The transaction queued the repair. */
        }
      }
    }
    return reply({ status: result.status }, result.status === "created" ? 201 : 200);
  } catch {
    return reply({ error: "unavailable" }, 503);
  }
}
