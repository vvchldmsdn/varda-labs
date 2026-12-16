"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Status } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { workspaceRequest } from "@/lib/auth/workspace-request";
import { cancelGuestHandoff } from "@/lib/financial-draft-storage";

/** Keep incomplete input mounted, but conceal it until the same session
 * has been confirmed after a tab switch or a back/forward cache restore. */
export function DraftSessionBoundary({ owner, children }: { owner?: string; children: ReactNode }) {
  const [state, setState] = useState<"ready" | "checking" | "failed">("ready");
  const { t } = useI18n();
  const generation = useRef(0);
  const invalidate = useCallback(() => ++generation.current, []);
  const check = useCallback(async () => {
    const token = invalidate();
    setState("checking");
    try {
      const current = await workspaceRequest({ check: true });
      if (token !== generation.current) return;
      if (current !== owner) {
        window.location.replace(current ? "/auth/session?view=account" : "/auth/sign-in");
        return;
      }
      setState("ready");
    } catch {
      if (token === generation.current) setState("failed");
    }
  }, [owner, invalidate]);

  useEffect(() => {
    if (!owner) {
      const returned = () => cancelGuestHandoff();
      returned();
      window.addEventListener("pageshow", returned);
      return () => window.removeEventListener("pageshow", returned);
    }
    const conceal = () => { invalidate(); setState("checking"); };
    const visibility = () => document.hidden ? conceal() : void check();
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted && !document.hidden) void check();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restored);
    return () => {
      invalidate();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restored);
    };
  }, [owner, check, invalidate]);

  if (!owner) return children;
  return <>
    {state === "checking" && <Status as="p" role="status" tone="neutral">{t("계정 확인 중…", "Checking account…")}</Status>}
    {state === "failed" && <Status as="div" role="alert" tone="danger">
      {t("계정을 확인할 때까지 입력을 가렸어요.", "Inputs are hidden until your account is verified.")}
      <Button type="button" variant="secondary" onClick={() => void check()}>{t("다시 확인", "Retry")}</Button>
    </Status>}
    <div hidden={state !== "ready"} inert={state !== "ready"}>{children}</div>
  </>;
}
