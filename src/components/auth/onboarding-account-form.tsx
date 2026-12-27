"use client";

import { useActionFormReset } from "@/components/cairn-ui/client";

import { AuthText, AuthElement } from "./auth-localized";
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { createFirstAccount } from "@/app/portfolio/onboarding/actions";
import type { AccountManagementActionState } from "@/lib/account-management";
import styles from "./auth-experience.module.css";
import { useI18n } from "@/components/i18n/locale-provider";
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Status as CairnStatus } from "@/components/cairn-ui";


const initialState: AccountManagementActionState = {
  status: "idle",
  message: null,
};
const messages = {
  invalid: "계좌 이름을 1~100자로 입력해 주세요.",
  unauthorized: "로그인 상태를 확인하지 못했습니다. 다시 로그인해 주세요.",
  conflict:
    "계좌 상태가 변경됐거나 같은 이름이 사용 중입니다. 새로고침 후 확인해 주세요.",
  error: "계좌를 등록하지 못했습니다. 잠시 후 다시 시도해 주세요.",
} as const;

export function OnboardingAccountForm({
  preview = false,
  createAction = createFirstAccount,
}: {
  preview?: boolean;
  createAction?: typeof createFirstAccount;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [name, setName] = useState("");
  const [state, action, pending] = useActionState(
    createAction,
    initialState,
  );
  const {formRef: actionFormRef, onReset: actionFormOnReset} = useActionFormReset(state);
  // The beta action refreshes the account list in place. Keep a confirmed
  // submission closed if that refresh cannot yet show the new account.
  if (state.status === "success") {
    return <div>
      <p role="status">{t("계좌를 등록했어요. 목록을 다시 불러와 주세요.", "Account created. Reload the account list.")}</p>
      <CairnButton variant="primary" type="button" onClick={() => router.refresh()}>{t("다시 불러오기", "Reload")}</CairnButton>
    </div>;
  }
  return (
    <CairnForm
      action={preview ? undefined : action}
      className={styles.form}
      onSubmit={
        preview
          ? (event) => {
              event.preventDefault();
              router.push("/portfolio/onboarding?preview=design&step=holding");
            }
          : undefined
      } onReset={actionFormOnReset} ref={actionFormRef}
    >
      <input type="hidden" name="name" value={name.trim() || t("나의 증권 계좌", "My investment account")} />
      <p className={styles.notice}>{t("‘나의 증권 계좌’로 바로 시작할 수 있어요. 이름은 나중에 바꿀 수 있습니다.", "Start with ‘My investment account’. You can rename it later.")}</p>
      <details className={styles.disclosure}>
        <summary>{t("계좌 이름 직접 정하기 (선택)", "Choose an account name (optional)")}</summary>
      <CairnField className={styles.field} htmlFor="onboarding-account-name"><AuthText>{"계좌 이름"}</AuthText><AuthElement as="input"
          id="onboarding-account-name"
          className={styles.input}
          type="text"
          maxLength={100}
          autoComplete="off"
          placeholder="예: 나의 증권 계좌"
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={pending}
          aria-invalid={state.status === "invalid" || undefined}
          aria-describedby={
            state.status in messages ? "account-error" : undefined
          }
        />
      </CairnField>
      </details>
      <p className={styles.notice}><AuthText>{"이 계좌의 기준 통화는 KRW입니다. 미국 종목도 종목별 거래 통화로 기록할 수 있습니다."}</AuthText></p>
      {state.status in messages ? (
        <CairnStatus as="p" tone="danger" id="account-error" role="alert" className={styles.error}>
          <AuthText>{messages[state.status as keyof typeof messages]}</AuthText>
        </CairnStatus>
      ) : null}
      <CairnButton variant="primary"
        type="submit"
        className={styles.primaryButton}
        disabled={pending}
        aria-busy={pending}
      >
        <AuthText>{pending ? "계좌 등록 중" : "계좌 등록하고 계속"}</AuthText>
        {pending ? (
          <LoaderCircle
            size={17}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <ArrowRight size={17} aria-hidden="true" />
        )}
      </CairnButton>
    </CairnForm>
  );
}
