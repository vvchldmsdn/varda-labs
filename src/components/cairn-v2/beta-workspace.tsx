"use client";

import { InfoDisclosure } from "@/components/cairn-ui";
import { type DomainRead } from "@/lib/cairn-v2/read-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { useI18n } from "@/components/i18n/locale-provider";
import {useV42} from "./v42/mobile";
import {revealSection} from "./v42/tension-asset-visual";
import { FixtureRecordJournal } from "../native-ledger-records";
import { JournalTabs } from "./journal-tabs";
import { BetaDetail } from "./beta-details";
import { BetaShell } from "./beta-shell";
import { HistoryReturnBoundary } from "./history-return-boundary";
import { HomePerformanceProvider } from "./home-performance";
import { MobileAssetWorkspace } from "./mobile-asset-workspace";
import { useBetaContext } from "./use-beta-context";
import { useBetaView } from "./use-beta-view";
import { useV38Mobile } from "./use-v38-mobile";
import styles from "./beta.module.css";
import assets from "./mobile-asset-workspace.module.css";

export function BetaWorkspace({ kind, initialContext, read }: { kind: "history" | "structure"; initialContext: BetaContext; read?: DomainRead }) {
  const mobile = useV38Mobile();
  const [context, setContext] = useBetaContext(initialContext);
  const view = useBetaView(context, read);
  const { t } = useI18n();
  const detail = kind === "history" ? <HomePerformanceProvider context={context} view={view} read={read}>
    <HistoryReturnBoundary context={context} view={view}>
      <BetaDetail kind={kind} view={view} context={context} historyRead={read} onAllHistoryAccounts={() => setContext({ ...context, scope: "all" })} workspace/>
    </HistoryReturnBoundary>
  </HomePerformanceProvider> : <BetaDetail kind={kind} view={view} context={context} workspace visualOnly={mobile}/>;
  const tension = useV42();
  const fixtureJournal = mobile && kind === "history" && context.mode !== "domain";
  return <BetaShell context={context} setContext={setContext} readView={view} workspace={kind} originalPath={kind === "history" ? "/history" : "/portfolio/structure"}>
    <div className={styles.workspacePaper}>
      {tension && kind === "history" && context.mode === "domain" && <JournalTabs active="history" context={context}/>}
      {fixtureJournal ? <><FixtureRecordJournal/>
      <details className={assets.more} data-tx-history={tension?"":undefined} onToggle={tension?revealSection:undefined}><summary>{t("평가액 이력","Valuation history")}</summary>{detail}</details></>
      : mobile && kind === "structure" ? <><MobileAssetWorkspace key={JSON.stringify([context.mode,context.scope,context.fixture,read?.displayBinding])} view={view} context={context} displayBinding={read?.displayBinding}
          onCurrency={currency=>setContext({...context,currency})}/>
        {(!tension || context.mode === "domain") && <InfoDisclosure className={assets.more} summary={tension ? t("가격 근거와 목표 편차","Price sources and target drift") : t("포트 구조 상세","Portfolio structure details")}>{detail}</InfoDisclosure>}</>
      : detail}</div>
  </BetaShell>;
}
