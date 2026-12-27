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
  return <RecoveryJourneyLink {...props} onNavigate={event=>{
    if (props["aria-current"] === "page" && typeof props.href==="string" && !document.querySelector("[data-beta-pending]")) {
      const target=new URL(props.href,location.href);
      // Ledger fragments and query selections can switch from the editor to
      // the journal without changing pathname. Never discard those changes.
      const sameView=target.search===location.search && target.hash===location.hash;
      const homeTab=target.pathname==="/beta" && !target.hash && !location.hash;
      if (target.origin===location.origin && target.pathname===location.pathname &&
          (sameView || homeTab)) {
        event.preventDefault();
        return;
      }
    }
    // Load only the home UI in parallel with the requested server read.
    // Next owns the actual navigation, retries and route error boundary.
    if (typeof props.href === "string" && /^\/beta(?:[?#]|$)/.test(props.href) && location.pathname !== "/beta") {
      void import("./beta-home").catch(() => {});
    }
    props.onNavigate?.(event);
  }}>{children}<PendingLink /></RecoveryJourneyLink>;
}
