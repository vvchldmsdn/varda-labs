"use client";

import { usePathname } from "next/navigation";
import { BrandLogo } from "@/components/brand-logo";
import { T } from "@/components/i18n/localized-text";
import mobile from "./mobile-workspace.module.css";
import frame from "./v16-shell.module.css";
import styles from "./beta-loading-screen.module.css";

const rowKeys = ["first", "second", "third"] as const;

/** Neutral until the requested screen and its access checks have completed. */
export function BetaLoadingScreen({ checkingAccess = false }: { checkingAccess?: boolean }) {
  const pathname = usePathname();
  const home = !pathname || pathname === "/beta";
  const list = /^\/beta\/(history|portfolio\/(?!structure))/.test(pathname ?? "");

  return <div
    className={`${frame.frame} ${mobile.root} ${styles.loading}`}
    data-mobile-v38=""
    data-beta-loading=""
    data-checking-access={checkingAccess || undefined}
    data-loading-layout={home ? "home" : list ? "list" : "chart"}
  >
    <div className={styles.content}>
      <div className={styles.brand}><BrandLogo /></div>
      <p className={styles.status} role="status">{checkingAccess
        ? <T ko="접속을 확인하고 있어요" en="Checking your session" />
        : <T ko="화면을 불러오고 있어요" en="Loading your screen" />}</p>
      <div className={styles.skeleton} aria-busy="true">
        <div className={styles.intro} aria-hidden="true"><i /><i /><i /></div>
        {home ? <div className={styles.homeCards} aria-hidden="true"><i /><i /><i /><i /></div>
          : list ? <div className={styles.rows} aria-hidden="true">{rowKeys.map(key => <div key={key}><i /><i /></div>)}</div>
          : <div className={styles.chart} aria-hidden="true"><i /><i /><i /></div>}
      </div>
    </div>
  </div>;
}
