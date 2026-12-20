import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isActivityAdmin } from "@/lib/auth/member-activity-identity";
import { getMemberActivityReport } from "@/db/queries/member-activity";
import { MemberActivityView } from "@/components/member-activity-view";
import { SignupApprovals } from "@/components/signup-approvals";
import { signupApprovals } from "@/lib/auth/signup-management";
import { PageTitle as CairnPageTitle, Status as CairnStatus } from "@/components/cairn-ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "회원 활동 | CAIRN LABS", robots: { index: false, follow: false } };
export default async function MembersPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  if (!(await isActivityAdmin())) notFound();
  const params = await searchParams;
  let report;
  try { report = await getMemberActivityReport(Number(params.page) || 1); }
  catch { return <main className="mx-auto max-w-3xl p-8"><CairnPageTitle>회원 활동</CairnPageTitle><CairnStatus as="p" tone="danger" role="alert">활동 기록을 불러오지 못했어요. 잠시 후 다시 확인해 주세요.</CairnStatus><Link href="/management/members">다시 확인</Link></main>; }
  if (!report) notFound();
  const approvals = await signupApprovals().catch(() => undefined);
  return <MemberActivityView report={report}>
    {approvals === undefined
      ? <CairnStatus tone="danger">가입 승인을 조회할 수 없어요. 새로 확인해 주세요.</CairnStatus>
      : approvals && <SignupApprovals approvals={approvals} requestId={randomUUID()} />}
  </MemberActivityView>;
}
