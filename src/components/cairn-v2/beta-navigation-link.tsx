"use client";

import { LoadingStatus } from "@/components/cairn-ui/atoms";
import { useLinkStatus } from "next/link";
import type { ComponentProps } from "react";
import { createPortal } from "react-dom";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { T } from "@/components/i18n/localized-text";
import styles from "./beta-loading-screen.module.css";

// Next owns this state, including cancelled transitions and superseding clicks.
// Keep the progress line outside the transformed, clipped mobile navigation.
function PendingLink() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <>
    <span hidden data-beta-pending="" />
    {createPortal(<div className={styles.progress}>
      <LoadingStatus><T ko="화면을 불러오고 있어요" en="Loading your screen" /></LoadingStatus>
    </div>, document.body)}
  </>;
}

export function BetaNavigationLink({children, ...props}: ComponentProps<typeof RecoveryJourneyLink>) {
  return <RecoveryJourneyLink {...props}>{children}<PendingLink /></RecoveryJourneyLink>;
}
