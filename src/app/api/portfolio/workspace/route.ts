import { isSameOriginAuthRequest, readBoundedRequestBody } from "@/lib/auth/auth-request-validation";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { draftOwner, signOutDraftKeys } from "@/lib/server/draft-owner";
import { resumeWorkspace } from "@/lib/server/workspace-return";

const answer = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

// The auth transport never reads the portfolio database. No user IDs or
// caller-supplied scopes are accepted for the storage namespace lookup.
export async function POST(request: Request) {
  if (!isSameOriginAuthRequest(request) || new URL(request.url).search ||
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return answer(null, 400);
  }
  let body;
  try { body = JSON.parse(await readBoundedRequestBody(request, 24_100) ?? ""); }
  catch { return answer(null, 400); }
  if (!body || Object.keys(body).length !== 1) return answer(null, 400);
  try {
    if (body.cleanup === true || body.check === true) {
      const session = await readCurrentSessionSubject();
      if (session.state === "unavailable") return answer(null, 503);
      if (body.check === true || session.state !== "authenticated") return answer(draftOwner(session) ?? null);
      const tenant = await resolveCurrentTenantContext();
      const keys = await signOutDraftKeys(tenant.ok ? tenant.tenantContext : undefined);
      return answer(keys ?? null);
    }
    if (typeof body.token === "string") return answer(await resumeWorkspace(body.token));
    return answer(null, 400);
  } catch { return answer(null, 503); }
}
