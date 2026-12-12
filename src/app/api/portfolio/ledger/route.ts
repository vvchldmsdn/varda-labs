import { createHash } from "node:crypto";
import { photoImportEntries } from "@/lib/trade-photo-import";
import { releaseOwnerAllowed } from "@/lib/release-admission";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { isSameOriginAuthRequest, readBoundedAuthBody } from "@/lib/auth/auth-request-validation";
import { readNativeLedger, readNativeImportLedger, readNativeOperation, readNativeOperationReceipt, cancelNativeOperation, validNativeMutation, writeNativeMutation } from "@/db/queries/native-portfolio-ledger";
import { notifyTradeSnapshotRepair } from "@/lib/snapshots/trade-repair";
import { NATIVE_RECORD_ID } from "@/lib/native-ledger-records";
import { readNativeTradeForCorrection, readNativeTradeSuccessor } from "@/db/queries/native-ledger-records";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
async function context() {
  const subject = await readCurrentSessionSubject();
  if (subject.state !== "authenticated") return response({ error: "sign_in_required" }, 401);
  const tenant = await resolveCurrentTenantContext();
  if (!tenant.ok) return response({ error: "account_unavailable" }, tenant.failure.httpStatus);
  return { tenant: tenant.tenantContext, sessionKey: createHash("sha256").update(`native-ledger\0${subject.provider}\0${subject.providerSubject}`).digest("hex") };
}
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const importing = params.get('view') === 'import';
    const accountId = params.get('accountId') ?? undefined;
    if ([...params.keys()].some(k => !['view','accountId'].includes(k) || params.getAll(k).length !== 1)
      || (params.size > 0 && !importing) || (accountId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(accountId))) return response({ error: "invalid_request" }, 400);
    const auth = await context(); if (auth instanceof Response) return auth;
    const ledger = importing ? await readNativeImportLedger(auth.tenant, accountId) : await readNativeLedger(auth.tenant, undefined, { includeSnapshots: false });
    if (importing) return response({ serverNow: new Date().toISOString(), sessionKey: auth.sessionKey, scopeAccountId: accountId,
      canWrite: releaseOwnerAllowed(process.env, "NATIVE_LEDGER", auth.tenant.ownerUserId),
      complete: ledger.accountsComplete && ledger.entriesComplete, accounts: ledger.accounts,
      entries: photoImportEntries(ledger.entries) });
    return response({ serverNow: new Date(Date.now()).toISOString(), sessionKey: auth.sessionKey, accounts: ledger.accounts, ordering: ledger.entries.slice(-500).map(e=>({id:e.id,accountId:e.accountId,type:e.data.event.type,at:e.data.event.at})), trades: ledger.entries.filter(e => ["buy", "sell"].includes(e.data.event.type)).slice(-100).map(e => ({ id:e.id,accountId:e.accountId,event:e.data.event })), canWrite: releaseOwnerAllowed(process.env, "NATIVE_LEDGER", auth.tenant.ownerUserId) });
  } catch { return response({ error: "unavailable" }, 503); }
}
export async function POST(request: Request) {
  try {
    if (new URL(request.url).search || !isSameOriginAuthRequest(request) || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return response({ error: "invalid_request" }, 400);
    let body;
    try { body = JSON.parse(await readBoundedAuthBody(request) ?? "null"); } catch { return response({ error: "invalid_request" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return response({ error: "invalid_request" }, 400);
    const lookup = Object.keys(body).every(key => ["sessionKey", "operationId", "action"].includes(key)) && (body.action===undefined || body.action==="cancel") && typeof body.operationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.operationId);
    // An effective revision may use an operation ID as its row ID. Keep both
    // that ID and the account-bound lookup out of URLs and access logs.
    const readRecord = body.action === "readRecord" && Object.keys(body).every(key => ["sessionKey","action","accountId","recordId","latest"].includes(key))
      && typeof body.recordId === "string" && NATIVE_RECORD_ID.test(body.recordId)
      && typeof body.accountId === "string" && NATIVE_RECORD_ID.test(body.accountId)
      && (body.latest === undefined || body.latest === true);
    if (!lookup && !readRecord && (Object.keys(body).some(key => !["sessionKey", "mutation"].includes(key)) || !validNativeMutation(body.mutation))) return response({ error: "invalid_request" }, 400);
    const auth = await context(); if (auth instanceof Response) return auth;
    if (body.sessionKey !== auth.sessionKey) return response({ error: "account_changed" }, 409);
    if (lookup) {
      const status = body.action==="cancel" ? await cancelNativeOperation(auth.tenant,body.operationId) : await readNativeOperation(auth.tenant, body.operationId);
      const receipt = status === "committed" ? await readNativeOperationReceipt(auth.tenant,body.operationId).catch(() => null) : null;
      return response({ status, operationId: body.operationId, ...receipt });
    }
    if (!releaseOwnerAllowed(process.env, "NATIVE_LEDGER", auth.tenant.ownerUserId)) return response({ error: "temporarily_unavailable" }, 503);
    if (readRecord) {
      const record = await readNativeTradeForCorrection(auth.tenant, body.accountId, body.recordId)
        ?? (body.latest ? await readNativeTradeSuccessor(auth.tenant, body.accountId, body.recordId) : null);
      return record ? response({ ...record, sessionKey: auth.sessionKey }) : response({ error: "record_unavailable" }, 404);
    }
    const result = await writeNativeMutation(auth.tenant, body.mutation);
    if (result.status === "invalid") return response({ error: result.reason, ...("issue" in result ? { issue: result.issue } : {}) }, 400);
    if (result.status === "conflict" || result.status === "inactive") return response({ error: result.status }, 409);
    // A trade records an event, not a daily valuation. Only the cutoff job may
    // capture the service-day baseline; intraday saves cannot claim that slot.
    const { operationId, accountId } = body.mutation;
    const receipt = await readNativeOperationReceipt(auth.tenant,operationId).catch(() => null);
    if (result.status === "created" && (body.mutation.history || ["buy","sell"].includes(body.mutation.event?.type))) {
      try { notifyTradeSnapshotRepair(auth.tenant,accountId); } catch { /* The committed queue is durable. */ }
    }
    return response({ status: result.status, operationId, accountId, ...receipt, receiptAvailable: !!receipt, snapshot: "scheduled" }, result.status === "created" ? 201 : 200);
  } catch { return response({ error: "unavailable" }, 503); }
}
