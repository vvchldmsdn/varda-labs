import { AuthElement, AuthText } from "./auth-localized";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AuthHeading, AuthShell } from "./auth-shell";
import { SocialSignInButtons, SignOutButton } from "./auth-transport-controls";
import { EmailAuthForm } from "./email-auth-form";
import { getAuthTransportRuntime } from "@/lib/auth/auth-transport-runtime";
import { getAuthMethodAvailability } from "@/lib/auth/auth-method-availability";
import { readCurrentSessionSubject } from "@/lib/auth/current-session-subject";
import { PLAN_RETURN_COOKIE, PLAN_RETURN_SOURCE_COOKIE, planReturnDestination } from "@/lib/auth/plan-return";
import { PlanReturnNotice } from "./plan-return-notice";
import { sealWorkspaceReturn } from "@/lib/auth/workspace-return-server";
import { WorkspaceReturn } from "./workspace-return";
import styles from "./auth-experience.module.css";
import { Status as CairnStatus } from "@/components/cairn-ui";


export async function AuthEntry({
  mode,
  preview = false,
  verified = false,
  callbackError = false,
  returnTo,
}: {
  mode: "sign-in" | "sign-up";
  preview?: boolean;
  verified?: boolean;
  callbackError?: boolean;
  returnTo?: string | string[];
}) {
  const designPreview = process.env.NODE_ENV === "development" && preview;
  const runtime = getAuthTransportRuntime();
  if (runtime.state === "disabled" && !designPreview) notFound();
  let sessionState = "unauthenticated";
  if (runtime.state === "ready" && !designPreview) {
    try {
      sessionState = (await readCurrentSessionSubject()).state;
    } catch {
      // Keep sign-in available after a transient session-read failure.
    }
  }
  const cookieStore = await cookies();
  const planIntent = cookieStore.get(PLAN_RETURN_COOKIE)?.value === "1";
  const planSource = planIntent ? cookieStore.get(PLAN_RETURN_SOURCE_COOKIE)?.value : undefined;
  const workspace = mode === "sign-in" && !planIntent && !designPreview ? returnTo : undefined;
  const returnToken = sealWorkspaceReturn(workspace) ??
    (callbackError && !planIntent && mode === "sign-in" && !returnTo ? undefined : null);
  if (sessionState === "authenticated") {
    const plan = planReturnDestination(sessionState, planIntent ? "1" : null, planSource);
    if (!plan && returnToken) return <WorkspaceReturn key={returnToken} returnToken={returnToken} />;
    redirect(plan ?? "/portfolio/onboarding");
  }
  const availability = getAuthMethodAvailability();
  const signingUp = mode === "sign-up";
  const alternateHref = `${signingUp ? "/auth/sign-in" : "/auth/sign-up"}${designPreview ? "?preview=design" : ""}`;
  const alternateLabel = signingUp ? "로그인" : "회원가입";
  return (
    <AuthShell
      preview={designPreview}
      compact
      alternate={{ href: alternateHref, label: alternateLabel }}
    >
      <AuthElement as="section"
        className={styles.panel}
        data-auth-entry
        aria-label={signingUp ? "회원가입" : "로그인"}
      >
        <AuthHeading
          eyebrow={signingUp ? "YOUR PORTFOLIO STARTS HERE" : "WELCOME BACK"}
          title={planSource === "quick" ? "이 자산으로 시작하세요" : signingUp ? "회원가입" : "로그인"}
          description={
            planSource === "quick" ? "입력한 자산은 가입 후 Home에 그대로 이어집니다." : signingUp ? (
              <AuthText>{"편한 방법으로 시작하세요."}</AuthText>
            ) : (
              <AuthText>{"가입한 방법으로 로그인하세요."}</AuthText>
            )
          }
        />
        {planIntent ? <PlanReturnNotice source={planSource} /> : null}
        {sessionState === "invalid" ? (
          <div className={styles.stack}>
            <CairnStatus as="p" tone="danger" role="alert" className={styles.notice}><AuthText>{"여러 로그인 정보가 함께 남아 있습니다. 로그아웃 후 사용할 계정 하나로 다시 로그인해 주세요."}</AuthText></CairnStatus>
            <SignOutButton />
          </div>
        ) : runtime.state === "ready" || designPreview ? (
          <>
            {sessionState === "unverified" ? (
              <p className={styles.entryNotice}><AuthText>{"이메일 인증 후 로그인해 주세요."}</AuthText>{" "}
                <Link href="/auth/verify-email" className={styles.textLink}><AuthText>{"인증 메일 다시 받기"}</AuthText></Link>
              </p>
            ) : null}
            {verified ? (
              <CairnStatus as="p" tone="neutral" role="status" className={styles.entryNotice}><AuthText>{"메일의 인증 결과를 확인한 뒤 로그인해 주세요."}</AuthText></CairnStatus>
            ) : null}
            {callbackError ? (
              <CairnStatus as="p" tone="danger" role="alert" className={styles.entryNotice}><AuthText>{"로그인을 완료하지 못했습니다. 다시 시도하거나 다른 방법을 선택해 주세요."}</AuthText></CairnStatus>
            ) : null}
            <SocialSignInButtons
              mode={mode}
              availability={availability}
              returnToken={returnToken}
              preview={designPreview}
            />
            <div className={styles.methodDivider}>
              <span><AuthText>{"또는 이메일로 계속"}</AuthText></span>
            </div>
            <EmailAuthForm
              mode={mode}
              enabled={availability.emailPassword}
              returnToken={returnToken}
              preview={designPreview}
            />
          </>
        ) : (
          <CairnStatus as="p" tone="danger" role="alert" className={styles.notice}><AuthText>{"지금은 로그인에 연결할 수 없습니다. 잠시 후 다시 방문해 주세요."}</AuthText></CairnStatus>
        )}
        <div className={styles.divider} />
        <p className={styles.switchLine}>
          <AuthText>{signingUp ? "이미 계정이 있나요?" : "처음 방문하셨나요?"}</AuthText>
          <Link href={alternateHref} className={styles.textLink}>
            <AuthText>{alternateLabel}</AuthText>
          </Link>
        </p>
      </AuthElement>
    </AuthShell>
  );
}
