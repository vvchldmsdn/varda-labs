import { signOutDraftKeys } from "@/lib/server/draft-owner";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { currentMember, readMemberSummary } from "@/lib/auth/member-profile";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import { displaySessionBinding } from "@/lib/cairn-v2/display-session";
import { canonicalBetaReadEpoch } from "@/lib/cairn-v2/read-freshness";
import { betaUsesSharedService, requireBetaFixtureAccess } from "@/lib/cairn-v2/server-access";
import { MemberProfile } from "./profile";

export default async function ProfilePage({searchParams}: {
  searchParams: Promise<Record<string,string | string[] | undefined>>;
}) {
  await requireBetaFixtureAccess();
  const params = await searchParams;
  const scope = typeof params.scope === "string" && /^(?:account|portfolio|group):[0-9a-f-]{36}$/i.test(params.scope) ? params.scope : "all";
  const currency = params.currency === "USD" ? "USD" as const : "KRW" as const;
  const service = await betaUsesSharedService();
  if (service && params.mode !== "domain") {
    redirect("/beta/profile?" + new URLSearchParams({mode:"domain",scope,currency}));
  }
  const data = service ? await loadProfile().catch(() => null) : null;
  const tenant = service && !data ? await resolveCurrentTenantContext().catch(() => null) : null;
  return <MemberProfile key={data?.summary.binding ?? "unavailable"} context={{scope,currency,fixture:"standard",mode:service ? "domain" : undefined}}
    fallbackStorage={service && !data ? await signOutDraftKeys(tenant?.ok ? tenant.tenantContext : undefined).catch(() => undefined) : undefined}
    summary={data?.summary ?? null} displayBinding={data?.displayBinding}
    receipt={randomUUID()} epoch={canonicalBetaReadEpoch(params._betaRead)} />;
}

async function loadProfile() {
  const member = await currentMember();
  const tenant = await resolveCurrentTenantContext();
  if (!member || !tenant.ok) return null;
  const [summary, displayBinding] = await Promise.all([
    readMemberSummary(member), displaySessionBinding(tenant.tenantContext),
  ]);
  return { summary, displayBinding };
}
