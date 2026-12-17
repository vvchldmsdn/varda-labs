import { createHash } from "node:crypto";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { getReadOnlyTenantPortfolioAnalysisScopeContext } from "@/db/queries/portfolio-analysis-scopes";
import { readIncomeMonth } from "@/db/queries/native-income";
import { readMonthlyValuation } from "@/lib/cairn-v2/monthly-valuation-read";
import { currentKstDate } from "@/lib/current-kst-date";
import { closedIncomeKrw, incomeMonth } from "@/lib/native-income";
import { NATIVE_RECORD_ID } from "@/lib/native-ledger-records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (body: object, status = 200) => Response.json(body, { status, headers: {
  "Cache-Control": "private, no-store", Vary: "Cookie", "X-Robots-Tag": "noindex, nofollow",
} });

export async function GET(request: Request) {
  try {
    const now = new Date();
    const query = new URL(request.url).searchParams;
    const accountId = query.get("accountId") ?? "", month = query.get("month") ?? "";
    const sequence = query.get("sequence") ?? "";
    const range = incomeMonth(month, currentKstDate(now));
    if (query.size !== 3 || !range || !NATIVE_RECORD_ID.test(accountId) || !/^\d{1,10}$/.test(sequence))
      return reply({ error: "invalid_request" }, 400);
    const subject = await readCurrentSessionSubject();
    if (subject.state !== "authenticated") return reply({ error: "sign_in_required" }, 401);
    const sessionKey = createHash("sha256").update(`native-ledger\0${subject.provider}\0${subject.providerSubject}`).digest("hex");
    if (request.headers.get("X-Cairn-Ledger") !== sessionKey) return reply({ error: "account_changed" }, 409);
    const tenant = await resolveCurrentTenantContext();
    if (!tenant.ok) return reply({ error: "account_unavailable" }, tenant.failure.httpStatus);
    const { tenantContext } = tenant;
    const key = "account:" + accountId;
    const context = await getReadOnlyTenantPortfolioAnalysisScopeContext({ tenantContext, scope: key });
    if (context.state !== "ready") return reply({ error: "scope_unavailable" }, 503);
    if (context.resolution.state !== "resolved" || context.resolution.scope.kind !== "account" ||
        context.resolution.scope.key !== key || context.resolution.scope.accountId !== accountId)
      return reply({ error: "account_unavailable" }, 404);
    request.signal.throwIfAborted();
    const initial = await readIncomeMonth(tenantContext, accountId, range);
    if (!initial) return reply({ error: "account_unavailable" }, 404);
    if (initial.sequence !== Number(sequence)) return reply({ error: "conflict" }, 409);
    const income = initial.income;
    request.signal.throwIfAborted();
    const valuation = await readMonthlyValuation({ tenantContext, scope: context.resolution.scope,
      range, now, payouts: income?.items }).catch(() => null);
    request.signal.throwIfAborted();
    const latest = await readIncomeMonth(tenantContext, accountId);
    if (!latest || latest.sequence !== initial.sequence || latest.stamp !== initial.stamp)
      return reply({ error: "conflict" }, 409);
    const incomeKrw = income && !valuation?.issues.includes("coverage") ? closedIncomeKrw(income.items, valuation?.closingDate ?? null) : null;
    return reply({ accountId, month, sequence: initial.sequence, income, valuation, incomeKrw });
  } catch { return reply({ error: "unavailable" }, 503); }
}
