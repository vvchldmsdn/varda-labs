import { cookies } from "next/headers";
import { PLAN_RETURN_COOKIE, PLAN_RETURN_SOURCE_COOKIE } from "@/lib/auth/plan-return";
import { currentDraftOwner } from "@/lib/server/draft-owner";
import type { Metadata } from "next";
import { PortfolioActivation } from "@/components/first-visit/portfolio-activation";
import { PublicNav } from "@/components/first-visit/public-nav";
import styles from "@/components/first-visit/first-visit.module.css";

export const metadata: Metadata = { title: "내 자산으로 시작 | CAIRN LABS", robots: { index: false, follow: false } };
// No owner data is rendered here. Every read/write is authenticated by the API.
export default async function ActivatePage() {
  const owner = await currentDraftOwner();
  const store = await cookies();
  const adopt = store.get(PLAN_RETURN_COOKIE)?.value === "1" && store.get(PLAN_RETURN_SOURCE_COOKIE)?.value === "quick";
  return <main className={styles.page}><PublicNav /><PortfolioActivation key={owner} draftOwner={owner} adoptQuick={adopt} /></main>;
}
