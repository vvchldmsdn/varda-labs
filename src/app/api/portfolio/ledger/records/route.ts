import { createHash } from "node:crypto";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import * as records from "@/db/queries/native-ledger-records";
import { NATIVE_RECORD_ID } from "@/lib/native-ledger-records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });

/** Separate read route: the mutation endpoint's recovery and import contracts stay intact. */
export async function GET(request: Request) {
  try {
    const search = new URL(request.url).searchParams, accountId = search.get("accountId");
    const allowed = ["accountId","before","sequence","from","to","q"];
    const from = search.get("from") ?? undefined, to = search.get("to") ?? undefined, q = search.get("q")?.trim();
    const dateValid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
    if (!accountId || !NATIVE_RECORD_ID.test(accountId)
      || [...search.keys()].some(k => !allowed.includes(k) || search.getAll(k).length !== 1)
      || (from !== undefined && !dateValid(from)) || (to !== undefined && !dateValid(to)) || (from && to && from > to)
      || (search.has("q") && (!q || q.length > 100 || Array.from(q).some(char => char.charCodeAt(0) < 32)))
      || search.has("before") !== search.has("sequence")
      || ["before","sequence"].some(k => search.has(k) && (!/^\d{1,10}$/.test(search.get(k)!) || Number(search.get(k)) > 2147483647))
    ) return response({ error: "invalid_request" }, 400);
    const subject = await readCurrentSessionSubject();
    if (subject.state !== "authenticated") return response({ error: "sign_in_required" }, 401);
    const tenant = await resolveCurrentTenantContext();
    if (!tenant.ok) return response({ error: "account_unavailable" }, tenant.failure.httpStatus);
    const sessionKey = createHash("sha256").update(`native-ledger\0${subject.provider}\0${subject.providerSubject}`).digest("hex");
    const result = await records.readNativeLedgerRecords(tenant.tenantContext, accountId, { from, to, q,
      ...(search.has("before") ? {before:Number(search.get("before")),sequence:Number(search.get("sequence"))} : {}) });
    if (result.state === "changed") return response({ error: "conflict" },409);
    if (result.state !== "ready") return response({ error: result.state === "not_found" ? "account_unavailable" : "unavailable" }, result.state === "not_found" ? 404 : 503);
    return response({ ...result, sessionKey });
  } catch { return response({ error: "unavailable" }, 503); }
}
