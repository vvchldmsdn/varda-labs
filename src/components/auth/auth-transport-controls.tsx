"use client";
import { clearMemberData, signOutScope, type DraftKeys } from "@/lib/cairn-v2/clear-private-data";
import { workspaceRequest } from "@/lib/auth/workspace-request";

import { AuthElement, AuthText } from "./auth-localized";
import { useState } from "react";
import { Code2, LoaderCircle, LogOut } from "lucide-react";
import { authClient } from "@/lib/auth/auth-client";
import { authErrorMessage } from "@/lib/auth/auth-error-message";
import {
  SOCIAL_AUTH_LABELS,
  type AuthMethodAvailability,
  type SocialAuthProvider,
} from "@/lib/auth/auth-methods";
import { AUTH_TRANSPORT_CALLBACK_PATH } from "@/lib/auth/auth-transport-routes";
import { rememberWorkspaceReturn } from "@/lib/auth/workspace-return-tab";
import {
  isNaverAuthorizationUrl,
  NAVER_AUTH_BASE_PATH,
} from "@/lib/auth/naver-auth-policy";
import styles from "./auth-experience.module.css";
import { Button as CairnButton, Status as CairnStatus } from "@/components/cairn-ui";


export function SocialSignInButtons({
  mode,
  availability,
  returnToken,
  preview = false,
}: {
  mode: "sign-in" | "sign-up";
  availability: AuthMethodAvailability;
  returnToken?: string | null;
  preview?: boolean;
}) {
  const [pending, setPending] = useState<SocialAuthProvider | null>(null);
  const [error, setError] = useState("");
  const [previewNotice, setPreviewNotice] = useState(false);

  async function signIn(provider: SocialAuthProvider) {
    if (pending) return;
    if (preview) {
      setPreviewNotice(true);
      return;
    }
    if (!availability[provider]) return;
    rememberWorkspaceReturn(returnToken);
    setPending(provider);
    setError("");
    try {
      if (provider === "naver") {
        const csrfResponse = await fetch(`${NAVER_AUTH_BASE_PATH}/csrf`, {
          cache: "no-store",
          credentials: "same-origin",
        });
        const csrf: unknown = await csrfResponse.json();
        if (
          !csrfResponse.ok ||
          typeof csrf !== "object" ||
          !csrf ||
          !("csrfToken" in csrf) ||
          typeof csrf.csrfToken !== "string"
        )
          throw new Error("Auth unavailable");
        const response = await fetch(`${NAVER_AUTH_BASE_PATH}/signin/naver`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            csrfToken: csrf.csrfToken,
            callbackUrl: "/auth/session",
          }),
        });
        const result: unknown = await response.json();
        if (
          !response.ok ||
          typeof result !== "object" ||
          !result ||
          !("url" in result) ||
          !isNaverAuthorizationUrl(result.url)
        )
          throw new Error("Auth unavailable");
        window.location.assign(result.url);
      } else {
        const result = await authClient.signIn.social({
          provider,
          callbackURL: AUTH_TRANSPORT_CALLBACK_PATH,
          newUserCallbackURL: AUTH_TRANSPORT_CALLBACK_PATH,
          errorCallbackURL: "/auth/sign-in",
        });
        if (result.error) {
          setError(authErrorMessage(result.error));
          setPending(null);
        }
      }
    } catch {
      setError(
        `${SOCIAL_AUTH_LABELS[provider]}로 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.`,
      );
      setPending(null);
    }
  }

  return (
    <div className={styles.stack}>
      <AuthElement as="div" className={styles.socialGroup} aria-label="소셜 로그인">
        {(["google", "github", "naver"] as const).map((provider) => {
          const enabled = preview || availability[provider];
          const label = SOCIAL_AUTH_LABELS[provider];
          return (
            <AuthElement as="button"
              key={provider}
              type="button"
              onClick={() => signIn(provider)}
              disabled={!enabled || pending !== null}
              className={styles.socialButton}
              aria-label={`${label}로 ${mode === "sign-up" ? "가입하기" : "로그인"}${enabled ? "" : " (설정 준비 중)"}`}
              aria-busy={pending === provider}
              title={
                enabled ? `${label}로 계속` : `${label} 로그인 설정 준비 중`
              }
            >
              {pending === provider ? (
                <LoaderCircle
                  size={20}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <span className={styles.providerIcon} aria-hidden="true">
                  {provider === "google" ? (
                    <span className={styles.googleMark}>G</span>
                  ) : provider === "github" ? (
                    <Code2 size={20} />
                  ) : (
                    <span className={styles.naverMark}>N</span>
                  )}
                </span>
              )}
              <span><AuthText>{label}</AuthText></span>
              {!enabled ? <small><AuthText>{"준비 중"}</AuthText></small> : null}
            </AuthElement>
          );
        })}
      </AuthElement>
      {previewNotice ? (
        <CairnStatus as="p" tone="neutral" role="status" className={styles.notice}><AuthText>{"화면 미리보기입니다. 실제 로그인은 운영 서비스에서 진행할 수 있습니다."}</AuthText></CairnStatus>
      ) : null}
      {error ? (
        <CairnStatus as="p" tone="danger" role="alert" className={styles.error}>
          <AuthText>{error}</AuthText>
        </CairnStatus>
      ) : null}
    </div>
  );
}

export function SignOutButton({ storage }: { storage?: DraftKeys } = {}) {
  const [status, setStatus] = useState<"idle" | "pending" | "failed" | "unconfirmed">("idle");

  async function signOut() {
    if (status === "pending") return;
    setStatus("pending");
    try {
      const current = await workspaceRequest({ cleanup: true }).catch(() => undefined);
      if (storage && current === undefined) {
        setStatus("unconfirmed");
        return;
      }
      const scope = signOutScope(storage, current);
      if (scope.changed) {
        // The cookie now belongs to another account. Do not end that session.
        await clearMemberData(scope.keys, false, false);
        window.location.replace("/auth/session?view=account");
        return;
      }
      const result = await authClient.signOut({
        fetchOptions: { headers: { "X-Cairn-Draft-Owner": scope.keys.ledger } },
      });
      if (result.error) {
        setStatus("failed");
        return;
      }
      rememberWorkspaceReturn(null);
      const cleaned = await clearMemberData(scope.keys, true, false);
      if (cleaned && scope.complete) window.location.replace("/auth/sign-in");
      else window.location.replace("/auth/sign-in?cleanup=pending");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className={styles.stack}>
      <CairnButton variant="secondary"
        type="button"
        onClick={signOut}
        disabled={status === "pending"}
        className={styles.secondaryButton}
        aria-busy={status === "pending"}
      >
        <LogOut size={16} aria-hidden="true" />
        <AuthText>{status === "pending" ? "로그아웃 중" : "로그아웃"}</AuthText>
      </CairnButton>
      {status === "unconfirmed" && (
        <CairnStatus as="p" tone="danger" role="alert" className={styles.error}><AuthText>{"계정을 확인하지 못해 로그아웃하지 않았어요. 입력은 유지됩니다. 다시 시도해 주세요."}</AuthText></CairnStatus>
      )}
      {status === "failed" ? (
        <CairnStatus as="p" tone="danger" role="alert" className={styles.error}><AuthText>{"로그아웃하지 못했습니다. 로그인 상태가 유지되고 있으니 다시 시도해 주세요."}</AuthText></CairnStatus>
      ) : null}
    </div>
  );
}
