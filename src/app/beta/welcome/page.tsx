import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { PLAN_RETURN_COOKIE, PLAN_RETURN_SOURCE_COOKIE, planReturnDestination } from "@/lib/auth/plan-return";
import { betaUsesSharedService, requireBetaFixtureAccess } from "@/lib/cairn-v2/server-access";
import { getBetaAccountRead } from "@/lib/cairn-v2/server-accounts";
import { normalizeBetaContext } from "@/lib/cairn-v2/navigation";
import { OnboardingAccountForm } from "@/components/auth/onboarding-account-form";
import { createBetaAccount } from "../portfolio/accounts/manage/actions";
import { BetaWelcome } from "./welcome";

export default async function WelcomePage({searchParams}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireBetaFixtureAccess();
  const params = await searchParams;
  const fromProfile = params.from === "profile";
  if (!await betaUsesSharedService()) {
    return <BetaWelcome context={normalizeBetaContext(params)} fromProfile={fromProfile} />;
  }
  const store = await cookies();
  const intent = store.get(PLAN_RETURN_COOKIE)?.value;
  if (intent === "1") {
    const session = await readCurrentSessionSubject();
    const destination = planReturnDestination(session.state, intent, store.get(PLAN_RETURN_SOURCE_COOKIE)?.value);
    if (destination) redirect(destination);
  }
  if (params.mode === undefined) {
    const search = new URLSearchParams({mode:"domain"});
    for (const [key,value] of Object.entries(params)) {
      if (value !== undefined) for (const item of Array.isArray(value) ? value : [value]) search.append(key,item);
    }
    redirect("/beta/welcome?" + search);
  }
  const { mode, scope, currency, account, fixture, _betaRead } = params;
  const read = await getBetaAccountRead({mode, scope, currency, account, fixture, _betaRead});
  const active = read.rows.filter(row => row.isActive);
  const available = (read.state === "ready" || read.state === "empty") && active.every(row => row.holdingsScopeKey);
  return <BetaWelcome context={read.context} fromProfile={fromProfile} receipt={read.readReceipt} epoch={read.readEpoch}
    accounts={available ? active.map(row => ({name:row.name, scope:row.holdingsScopeKey!})) : null}>
    {available && !active.length && <OnboardingAccountForm createAction={createBetaAccount} />}
  </BetaWelcome>;
}
