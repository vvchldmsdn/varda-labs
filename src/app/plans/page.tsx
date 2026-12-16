import { cookies } from "next/headers";
import { PLAN_RETURN_COOKIE, PLAN_RETURN_SOURCE_COOKIE } from "@/lib/auth/plan-return";
import { currentDraftOwner } from "@/lib/server/draft-owner";
import { localizedMetadata } from "@/lib/i18n/server";
import { SecondaryPageHeader } from "@/components/secondary-page-header";
import { PlanLibraries } from "@/components/first-visit/plan-libraries";
import { PublicNav } from "@/components/first-visit/public-nav";
import styles from "@/components/first-visit/first-visit.module.css";
import { getAuthTransportRuntimeState } from "@/lib/auth/auth-transport-runtime";
import { ContributionNextSteps } from '@/components/additional-contribution/contribution-journey';
export const dynamic = "force-dynamic";
export async function generateMetadata() { return localizedMetadata({ title: "내 투자계획 | CAIRN LABS", robots: { index: false, follow: false } }, "My plans | CAIRN LABS"); }
export default async function PlansPage({searchParams}:{searchParams:Promise<{scope?:string;currency?:string}>}) {
  const params = await searchParams;
  // Public shell contains no saved data. The owner-checked API is the data boundary.
  const localAuthDisabled = process.env.NODE_ENV === "development" && getAuthTransportRuntimeState().state === "disabled";
  const owner = await currentDraftOwner();
  const store = await cookies();
  const adopt = store.get(PLAN_RETURN_COOKIE)?.value === "1" && store.get(PLAN_RETURN_SOURCE_COOKIE)?.value === "allocation";
  return owner ? <main className="varda-secondary-page"><SecondaryPageHeader /><div className="varda-content"><PlanLibraries key={owner} draftOwner={owner} adoptPlan={adopt} localAuthDisabled={localAuthDisabled} showTour={false} /><ContributionNextSteps compact journey={{scope:typeof params.scope==='string'?params.scope:'all',currency:params.currency==='USD'?'USD':'KRW',reportingCurrency:params.currency==='USD'?'USD':'KRW'}} /></div></main>
    : <main className={styles.page}><PublicNav /><PlanLibraries localAuthDisabled={localAuthDisabled} /></main>;
}
