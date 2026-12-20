"use client";
import { setGuestHandoff, financialDraftStorage, takeGuestDraft } from "@/lib/financial-draft-storage";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ACTIVATION_STORAGE_KEY, activationIntent, bindCurrentActivationIntent, parseActivationIntent } from "@/lib/portfolio-activation";
import { QUICK_STORAGE_KEY, type QuickDraft } from "@/lib/quick-portfolio";
import { clearPlanReturnCookies, planReturnIntentCookies } from "@/lib/auth/plan-return";
import { trackFirstVisit } from "@/lib/first-visit-events";
import { useI18n } from "@/components/i18n/locale-provider";
import styles from "./quick-portfolio.module.css";
import { Button as CairnButton, PageTitle as CairnPageTitle, Status as CairnStatus } from "@/components/cairn-ui";


export function ContinueWithPortfolio({ draftOwner, draft, signedIn = false, preview = false }: { draftOwner?: string; draft: QuickDraft; signedIn?: boolean; preview?: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [error, setError] = useState("");
  return <><CairnButton variant="primary" type="button" disabled={preview} className={styles.primary} onClick={() => {
    if (preview) return;
    try {
      setGuestHandoff("quick", draftOwner ? undefined : draft.id);
      financialDraftStorage(draftOwner).setItem(QUICK_STORAGE_KEY, JSON.stringify(draft));
      financialDraftStorage(draftOwner).setItem(ACTIVATION_STORAGE_KEY, JSON.stringify(activationIntent(draft)));
      for (const cookie of planReturnIntentCookies("quick", location.protocol === "https:")) document.cookie = cookie;
      router.push("/portfolio/activate");
    } catch { setError("storage"); }
  }}>{signedIn ? t("저장하고 Home으로", "Save and open Home") : t("로그인하고 이 자산으로 시작", "Sign in and keep my portfolio")}</CairnButton>{error ? <CairnStatus as="p" tone="danger" role="alert">{t("입력을 보관할 수 없어요. 브라우저의 사이트 저장 권한을 확인해 주세요.", "Allow site storage in your browser to keep these inputs through sign-in.")}</CairnStatus> : null}</>;
}

export function PortfolioActivation({ draftOwner, adoptQuick }: { draftOwner?: string; adoptQuick?: boolean }) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const running = useRef(false);
  const resume = useCallback(async () => {
    if (running.current) return;
    running.current = true; setPending(true); setError("");
    try {
      if (adoptQuick && draftOwner) takeGuestDraft(draftOwner, "quick");
      const saved = parseActivationIntent(financialDraftStorage(draftOwner).getItem(ACTIVATION_STORAGE_KEY), financialDraftStorage(draftOwner).getItem(QUICK_STORAGE_KEY));
      if (!saved) { setError("이어갈 입력이 없어요. 내 자산을 확인해 주세요."); return; }
      const status = await fetch("/api/portfolio-activation", { cache: "no-store", headers: { "X-Cairn-Draft-Owner": draftOwner ?? "guest" }, signal: AbortSignal.timeout(15000) });
      if (status.status === 401) { location.replace("/auth/sign-in"); return; }
      const identity = await status.json();
      if (identity.error === "account_changed") { location.replace("/try/analyze"); return; }
      if (!status.ok || typeof identity.sessionKey !== "string") throw new Error();
      if (saved.intent.sessionKey && saved.intent.sessionKey !== identity.sessionKey) {
        setError("로그인한 계정이 바뀌었어요. 입력을 확인한 뒤 다시 저장해 주세요."); return;
      }
      saved.intent.sessionKey = identity.sessionKey;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!bindCurrentActivationIntent(financialDraftStorage(draftOwner), saved, identity.sessionKey)) {
          setError("다른 화면에서 입력이 바뀌었거나 저장이 취소됐어요. 최신 입력을 확인해 주세요."); return;
        }
        const response = await fetch("/api/portfolio-activation", { method: "POST", signal: AbortSignal.timeout(15000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: saved.draft, sessionKey: saved.intent.sessionKey }) });
        const data = await response.json();
        if (response.status === 202) {
          if (data.accountCreated === true) trackFirstVisit("signup_completed", identity.sessionKey);
          continue;
        }
        if (response.status === 401) { location.replace("/auth/sign-in"); return; }
        if (!response.ok) {
          setError(data.error === "account_changed" ? "로그인한 계정이 바뀌었어요. 입력을 확인한 뒤 다시 저장해 주세요." :
            data.error === "draft_limit" ? "저장 공간이 가득 찼어요. 내 기록에서 이전 입력을 삭제해 주세요." :
            data.error === "expired_input" ? "입력 보관 기간이 끝났어요. 내 자산을 다시 확인해 주세요." :
            "저장하지 못했어요. 입력은 그대로 있으니 다시 시도해 주세요."); return;
        }
        if (data.id !== saved.draft.id) throw new Error();
        trackFirstVisit("portfolio_saved", data.id);
        // Do not erase newer input from another tab. Cleanup failure after a
        // confirmed commit must not turn success into a failed save.
        try {
          const current = parseActivationIntent(financialDraftStorage(draftOwner).getItem(ACTIVATION_STORAGE_KEY), financialDraftStorage(draftOwner).getItem(QUICK_STORAGE_KEY));
          if (current?.draft.id === saved.draft.id) { financialDraftStorage(draftOwner).removeItem(QUICK_STORAGE_KEY); financialDraftStorage(draftOwner).removeItem(ACTIVATION_STORAGE_KEY);
            for (const cookie of clearPlanReturnCookies(location.protocol === "https:")) document.cookie = cookie;
          }
        } catch {}
        location.replace("/?welcome=1"); return;
      }
      throw new Error();
    } catch { setError("지금은 연결할 수 없어요. 잠시 후 다시 시도해 주세요."); }
    finally { running.current = false; setPending(false); }
  }, [draftOwner, adoptQuick]);
  useEffect(() => { const frame = requestAnimationFrame(() => { void resume(); }); return () => cancelAnimationFrame(frame); }, [resume]);
  return <section className={styles.workspace} aria-busy={pending}>
    <CairnPageTitle>{pending ? t("내 자산을 가져오고 있어요", "Bringing your portfolio along") : t("잠시 확인해 주세요", "Let’s check one thing")}</CairnPageTitle>
    {pending ? <CairnStatus as="p" tone="neutral" role="status">{t("곧 Home으로 이동합니다.", "Opening Home shortly.")}</CairnStatus> : <><CairnStatus as="p" tone="danger" role="alert">{t(error, activationErrors[error] ?? "Could not save your input. Try again or check your inputs below.")}</CairnStatus><div className={styles.actions}><CairnButton variant="primary" className={styles.primary} onClick={() => void resume()}>{t("다시 시도", "Try again")}</CairnButton><Link href="/try/analyze" onClick={() => {
      try { financialDraftStorage(draftOwner).removeItem(ACTIVATION_STORAGE_KEY); } catch {}
      for (const cookie of clearPlanReturnCookies(location.protocol === "https:")) document.cookie = cookie;
    }}>{t("내 입력 확인", "Check my inputs")}</Link><Link href="/plans">{t("내 기록", "My records")}</Link></div></>}
  </section>;
}

const activationErrors: Record<string, string> = {
  "이어갈 입력이 없어요. 내 자산을 확인해 주세요.": "No current draft was found. Check your inputs to continue.",
  "로그인한 계정이 바뀌었어요. 입력을 확인한 뒤 다시 저장해 주세요.": "Your signed-in account changed. Review your inputs before saving again.",
  "다른 화면에서 입력이 바뀌었거나 저장이 취소됐어요. 최신 입력을 확인해 주세요.": "Your draft changed in another tab or saving was cancelled. Check your latest inputs.",
  "저장 공간이 가득 찼어요. 내 기록에서 이전 입력을 삭제해 주세요.": "Your saved-input limit is reached. Delete an older entry in My records.",
  "입력 보관 기간이 끝났어요. 내 자산을 다시 확인해 주세요.": "Your draft expired. Check your portfolio inputs again.",
  "저장하지 못했어요. 입력은 그대로 있으니 다시 시도해 주세요.": "Could not save. Your input is still here; try again.",
  "지금은 연결할 수 없어요. 잠시 후 다시 시도해 주세요.": "Could not connect. Please try again shortly.",
};
