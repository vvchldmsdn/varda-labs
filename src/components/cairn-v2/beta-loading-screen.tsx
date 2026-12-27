"use client";

import { LoadingStatus } from "@/components/cairn-ui/atoms";
import { usePathname } from "next/navigation";
import { BrandLogo } from "@/components/brand-logo";
import { T } from "@/components/i18n/localized-text";
import mobile from "./mobile-workspace.module.css";
import frame from "./v16-shell.module.css";
import styles from "./beta-loading-screen.module.css";
import tabs from "./mobile-view-tabs.module.css";
import {createContext, useContext, type ReactNode} from "react";

export const LoadingFrame = createContext<((children:ReactNode)=>ReactNode) | null>(null);

const rowKeys = ["first", "second", "third"] as const;

/** Neutral until the requested screen and its access checks have completed. */
export function BetaLoadingScreen({ checkingAccess = false }: { checkingAccess?: boolean }) {
  const pathname = usePathname();
  const wrap = useContext(LoadingFrame);
  const home = !pathname || pathname === "/beta";
  const research = pathname === "/beta/simulation" ? "future"
    : pathname === "/beta/investment-lab" ? "past"
    : pathname === "/beta/investment-lab/portfolio" ? "allocation" : null;
  const list = /^\/beta\/(history|portfolio\/(?!structure))/.test(pathname ?? "");

  const editor = /\/portfolio\/(?:targets|groups|(?:holdings|accounts)\/(?:manage|new))$/.test(pathname ?? "");
  const journal = pathname === "/beta/portfolio/ledger";
  const body = <>
    <div className={styles.progress} aria-hidden="true" />
    <LoadingStatus className={styles.status}>{checkingAccess
      ? <T ko="접속을 확인하고 있어요" en="Checking your session" />
      : journal ? <T ko="거래 기록을 불러오고 있어요" en="Loading trades" />
      : editor ? <T ko="저장된 설정을 확인하고 있어요" en="Loading saved settings" />
      : home ? <T ko="홈을 불러오고 있어요" en="Loading home" />
      : research === "allocation" ? <T ko="보유 비중을 확인하고 있어요" en="Loading holdings" />
      : research === "past" ? <T ko="과거 기록을 불러오고 있어요" en="Loading history" />
      : research === "future" ? <T ko="미래 경로를 준비하고 있어요" en="Preparing simulation" />
      : <T ko="화면을 불러오고 있어요" en="Loading your screen" />}</LoadingStatus>
    <div className={styles.skeleton} data-layout={editor ? "editor" : journal ? "journal" : research ?? undefined} aria-busy="true">
      <div className={styles.intro} aria-hidden="true"><i /><i /><i /></div>
      {home ? <div className={styles.homeCards} aria-hidden="true"><i /><i /><i /><i /></div>
        : list ? <div className={styles.rows} aria-hidden="true">{rowKeys.map(key => <div key={key}><i /><i /></div>)}</div>
        : <div className={styles.chart} aria-hidden="true"><i /><i /><i /></div>}
    </div>
  </>;
  if (wrap && !checkingAccess) return wrap(
    <div className={styles.loading} data-beta-loading="" data-loading-layout={home ? "home" : list ? "list" : "chart"}>{body}</div>
  );
  return <div
    className={`${frame.frame} ${mobile.root} ${styles.loading}`}
    data-mobile-v38=""
    data-beta-loading=""
    data-checking-access={checkingAccess || undefined}
    data-loading-layout={home ? "home" : list ? "list" : "chart"}
  >
    <div className={styles.content}>
      <div className={styles.brand} data-research={research && !checkingAccess ? "" : undefined}><BrandLogo /></div>
      {research && !checkingAccess && <div className={styles.research} aria-hidden="true">
        <strong><T ko="투자 랩" en="Investment lab" /></strong>
        <div className={tabs.strip}>
          <span data-active={research === "allocation"}><T ko="포트 분석" en="Portfolio" /></span>
          <span data-active={research === "past"}><T ko="과거 비교" en="Past comparison" /></span>
          <span data-active={research === "future"}><T ko="미래 경로" en="Future paths" /></span>
        </div>
      </div>}
      {body}
    </div>
  </div>;
}
