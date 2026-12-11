"use client";

import { useI18n } from "@/components/i18n/locale-provider";
import { RecoveryJourneyLink } from "@/components/recovery/recovery-return";
import { betaHref, betaReadHref, type BetaContext } from "@/lib/cairn-v2/navigation";
import { useBetaReadFreshness } from "./beta-provider";
import styles from "./mobile-research.module.css";

type Screen = "allocation" | "past" | "future";

export function MobileResearchTabs({ context, screen, standalone = false }: {
  context: BetaContext; screen: Screen; standalone?: boolean;
}) {
  const { t } = useI18n();
  const epoch = useBetaReadFreshness()?.store.pendingEpoch();
  const base = { mode: "domain" as const, scope: context.scope, currency: context.currency, fixture: context.fixture };
  const pastQuery = new URLSearchParams({ mode: base.mode, scope: base.scope, currency: base.currency });
  const destinations = [
    { id: "allocation", label: t("포트 분석", "Portfolio"), href: betaHref("/beta/investment-lab/portfolio", context) },
    { id: "past", label: t("과거 비교", "Past comparison"), href: "/beta/investment-lab?" + pastQuery },
    { id: "future", label: t("미래 경로", "Future paths"), href: betaHref("/beta/simulation", base) },
  ];
  return <header className={styles.heading} data-standalone={standalone || undefined}>
    <div className={styles.headingRow}><h1>{t("투자 랩", "Investment lab")}</h1>{context.mode !== "domain" && <small>{t("예시", "Example")}</small>}</div>
    <nav className={styles.tabs} aria-label={t("투자 랩 화면", "Investment lab views")}>
      {destinations.map(item => <RecoveryJourneyLink key={item.id} prefetch={false}
        href={betaReadHref(item.href, epoch)} onClick={event => { if (screen === item.id) event.preventDefault(); }} aria-current={screen === item.id ? "page" : undefined}>
        {item.label}
      </RecoveryJourneyLink>)}
    </nav>
  </header>;
}
