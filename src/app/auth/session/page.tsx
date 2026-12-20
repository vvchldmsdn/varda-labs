import { signOutDraftKeys } from "@/lib/server/draft-owner";
import { T } from "@/components/i18n/localized-text";
import { localizedMetadata } from "@/lib/i18n/server";
import { ManagementText } from "@/components/i18n/management-text";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { PLAN_RETURN_COOKIE, PLAN_RETURN_SOURCE_COOKIE, planReturnDestination } from "@/lib/auth/plan-return";
import { ArrowRight, Check, RotateCcw } from "lucide-react";
import { AuthHeading, AuthShell } from "@/components/auth/auth-shell";
import { SignOutButton } from "@/components/auth/auth-transport-controls";
import { WorkspaceReturn } from "@/components/auth/workspace-return";
import { WORKSPACE_RETURN_MARKER } from "@/lib/auth/workspace-return";
import { IdentityBootstrapClaimForm } from "@/components/auth/identity-bootstrap-claim-form";
import { getAuthTransportRuntime } from "@/lib/auth/auth-transport-runtime";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import {
  assessIdentityPairingClaimPresentationEnvironment,
  IDENTITY_PAIRING_CLAIM_PRESENTATION_MODE_ENV,
} from "@/lib/auth/identity-pairing-claim-presentation-policy";
import styles from "@/components/auth/auth-experience.module.css";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  return localizedMetadata({
  title: "내 계정 | CAIRN LABS",
  robots: { index: false, follow: false },
}, "My account | CAIRN LABS");
}
type SessionEvidence = "authenticated" | "unauthenticated" | "unavailable" | "unverified" | "invalid";

export default async function SessionPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; preview?: string }>;
}) {
  const params = await searchParams;
  const preview =
    process.env.NODE_ENV === "development" && params.preview === "design";
  const runtime = getAuthTransportRuntime();
  if (runtime.state === "disabled" && !preview) notFound();
  const evidence = preview
    ? "authenticated"
    : await readSessionEvidence(runtime);
  if (evidence === "unauthenticated") redirect("/auth/sign-in");
  if (evidence === "unverified") redirect("/auth/verify-email");
  if (evidence === "invalid") redirect("/auth/sign-in");
  if (evidence === "authenticated" && params.view === "invitation" && !preview) {
      return <AuthShell compact>
        <section className={styles.panel}>
          <AuthHeading eyebrow="CAIRN LABS" title="초대 전용"
            description={<T ko="현재 초대받은 분만 가입할 수 있어요. 기존 회원은 로그아웃 후 가입한 방법으로 로그인해 주세요."
              en="Membership is by invitation. Sign out to use your existing sign-in method." />} />
          <SignOutButton storage={await signOutDraftKeys()} />
        </section>
      </AuthShell>;
  }
  if (evidence === "authenticated" && params.view !== "account" && !preview) {
    const store = await cookies();
    const destination = planReturnDestination(evidence, store.get(PLAN_RETURN_COOKIE)?.value, store.get(PLAN_RETURN_SOURCE_COOKIE)?.value);
    if (!destination && store.get(WORKSPACE_RETURN_MARKER)?.value === "1") return <WorkspaceReturn />;
    redirect(destination ?? "/portfolio/onboarding");
  }
  const storage = evidence === "authenticated" && !preview ? await signOutDraftKeys() : undefined;
  const presentationRuntime = assessIdentityPairingClaimPresentationEnvironment(
    {
      VERCEL_ENV: process.env.VERCEL_ENV,
      IDENTITY_PAIRING_CLAIM_PRESENTATION_MODE:
        process.env[IDENTITY_PAIRING_CLAIM_PRESENTATION_MODE_ENV],
    },
  );

  return (
    <AuthShell compact preview={preview} alternate={{ href: "/", label: "포트폴리오" }}>
      <section className={styles.panel}>
        <AuthHeading
          eyebrow="YOUR ACCOUNT"
          title="내 계정"
          description={
            evidence === "authenticated"
              ? "로그인이 확인되었습니다. 나의 포트폴리오로 이어가세요."
              : "로그인 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요."
          }
        />
        {evidence === "authenticated" ? (
          <>
            <p className={styles.sessionState}>
              <Check size={16} aria-hidden="true" /><ManagementText>{"계정 로그인 확인됨"}</ManagementText></p>
            <div className={styles.stack}>
              <Link
                className={styles.primaryButton}
                href={
                  preview
                    ? "/portfolio/onboarding?preview=design"
                    : "/portfolio/onboarding"
                }
              ><ManagementText>{"포트폴리오로 계속"}</ManagementText><ArrowRight size={16} aria-hidden="true" />
              </Link>
              {!preview ? (
                <>
                  {storage?.ledger && <Link className={styles.secondaryButton} href="/beta/profile" prefetch={false}>
                    <T ko="내 기록 내보내기 · 회원 탈퇴" en="Export records or delete account" />
                  </Link>}
                  <SignOutButton storage={storage} />
                </>
              ) : (
                <Link
                  className={styles.secondaryButton}
                  href="/auth/sign-in?preview=design"
                ><ManagementText>{"로그인 화면 보기"}</ManagementText></Link>
              )}
            </div>
            <details className={styles.disclosure}><summary>활동 기록 안내</summary><p>로그인 후 방문 시각과 이용 화면을 서비스 개선을 위해 기록합니다. 기능별 활동은 최근 90일을 집계하며 오래된 기록은 새 활동 집계 때 정리합니다. 이름·이메일과 최근 접속은 계정 삭제 시 함께 삭제됩니다. 금액·종목·계좌 정보는 활동 기록에 포함하지 않습니다.</p></details>
            <details className={styles.disclosure} id="existing-data">
              <summary><ManagementText>{"기존 데이터 연결"}</ManagementText></summary>
              <p><ManagementText>{"이전 서비스의 자산 기록은 별도로 확인한 연결 코드로만 연결됩니다. 코드를 다른 사람에게 공유하지 마세요."}</ManagementText></p>
              {presentationRuntime.state === "enabled" && !preview ? (
                <IdentityBootstrapClaimForm />
              ) : (
                <p><ManagementText>{"현재 연결 코드 입력이 열려 있지 않습니다. 기존 기록이 있다면 신규 포트폴리오 생성 전에 운영자에게 연결을 요청해 주세요."}</ManagementText></p>
              )}
            </details>
          </>
        ) : (
          <div className={styles.stack}>
            <Link
              className={styles.primaryButton}
              href="/auth/session?view=account"
            >
              <RotateCcw size={16} aria-hidden="true" /><ManagementText>{"로그인 상태 다시 확인"}</ManagementText></Link>
            <Link className={styles.secondaryButton} href="/auth/sign-in"><ManagementText>{"로그인 화면으로"}</ManagementText></Link>
          </div>
        )}
      </section>
    </AuthShell>
  );
}

async function readSessionEvidence(
  runtime: ReturnType<typeof getAuthTransportRuntime>,
): Promise<SessionEvidence> {
  if (runtime.state !== "ready") return "unavailable";
  try {
    return (await readCurrentSessionSubject()).state;
  } catch {
    return "unavailable";
  }
}
