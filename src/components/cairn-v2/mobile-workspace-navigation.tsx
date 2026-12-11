"use client";

import { Button } from "@/components/cairn-ui";

import { Clock3, FlaskConical, Grid2X2, Menu, Moon, Plus, Sun, Wallet } from "lucide-react";
import { RecoveryJourneyLink as Link } from "@/components/recovery/recovery-return";
import { useI18n } from "@/components/i18n/locale-provider";
import { V16QuoteButton } from "./v16-refresh";
import css from "./mobile-workspace.module.css";

export type MobileDestination = "home" | "lab" | "records" | "assets";
const places = [
  ["home", "홈", "Home", Grid2X2], ["lab", "투자 랩", "Investment lab", FlaskConical],
  ["records", "기록", "Records", Clock3], ["assets", "자산", "Assets", Wallet],
] as const;

export function MobileWorkspaceHeader({ homeHref, dark, onTheme, onMenu, expanded, mobile }: { mobile: boolean;
  homeHref: string; dark: boolean; onTheme: () => void; onMenu: (trigger: HTMLButtonElement) => void; expanded: boolean;
}) {
  const {t} = useI18n();
  return <header className={css.header}>
    <Link prefetch={false} className={css.wordmark} href={homeHref} data-home-focus-anchor={mobile || undefined} aria-label={t("Cairn Labs 홈", "Cairn Labs Home")}>cairn labs</Link>
    <Button variant="bare" type="button" className={css.menuButton} aria-label={t("조회 범위와 메뉴", "Scope and menu")} aria-haspopup="dialog" aria-expanded={expanded} onClick={event => onMenu(event.currentTarget)}><Menu size={15} aria-hidden/></Button>
    <Button variant="bare" type="button" className={css.theme} aria-label={dark ? t("라이트 모드로 전환","Use light mode") : t("다크 모드로 전환","Use dark mode")} aria-pressed={dark} onClick={onTheme}>{dark ? <Sun size={17} aria-hidden/> : <Moon size={17} aria-hidden/>}</Button>
    <V16QuoteButton/>
  </header>;
}

export function MobileWorkspaceNavigation({ active, hrefs, tradeOpen, onTrade }: {
  active: MobileDestination; hrefs: Record<MobileDestination,string>;
  tradeOpen: boolean; onTrade: (trigger: HTMLElement) => void;
}) {
  const {t} = useI18n();
  const links = places.map(([key, ko, en, Icon]) =>
    <Link key={key} prefetch={false} href={hrefs[key]} aria-current={key === active ? "page" : undefined}>
      <Icon aria-hidden size={17}/><span>{t(ko,en)}</span>
    </Link>
  );
  return <nav className={css.nav} aria-label={t("주요 화면", "Main screens")}>
    {links.slice(0,2)}
    <Button variant="bare" type="button" className={css.trade} aria-label={t("매수 또는 매도 기록 입력","Record a buy or sell")} aria-haspopup="dialog" aria-expanded={tradeOpen} onClick={event=>onTrade(event.currentTarget)}>
      <span className={css.pebble}><Plus size={22} aria-hidden/></span><span>{t("매수/매도","Buy / sell")}</span>
    </Button>
    {links.slice(2)}
  </nav>;
}
