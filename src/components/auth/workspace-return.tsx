"use client";

import { useEffect, useRef } from "react";
import { workspaceRequest } from "@/lib/auth/workspace-request";
import { parseWorkspaceReturn } from "@/lib/auth/workspace-return";
import { takeWorkspaceReturn } from "@/lib/auth/workspace-return-tab";
import { T } from "@/components/i18n/localized-text";

const fallback = "/portfolio/onboarding";

export function WorkspaceReturn({ returnToken }: { returnToken?: string }) {
  const pending = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    let active = true;
    if (!pending.current) {
      const saved = takeWorkspaceReturn();
      const token = returnToken ?? saved;
      pending.current = token ? workspaceRequest({ token }).then(href => parseWorkspaceReturn(href)?.href ?? null).catch(() => null) : Promise.resolve(null);
    }
    void pending.current.then(href => {
      if (active) window.location.replace(href ?? fallback);
    });
    return () => { active = false; };
  }, [returnToken]);
  return <main><p role="status"><T ko="작업 화면으로 돌아가고 있어요." en="Returning to your work." /></p>
    <a href={fallback}><T ko="포트폴리오로 계속" en="Continue to portfolio" /></a></main>;
}
