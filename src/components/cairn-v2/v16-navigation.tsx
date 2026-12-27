"use client";

import { Button as CairnButton } from "@/components/cairn-ui";
import { Fragment } from "react";

import { Banknote, ChartNoAxesCombined, ChevronDown, Clock3, FlaskConical, Grid2X2, Info, Landmark, Leaf, Moon, Sun, Wallet } from "lucide-react";
import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { CairnMark } from "@/components/brand-logo";
import { useI18n } from "@/components/i18n/locale-provider";
import type { purposeDestinations } from "@/lib/cairn-v2/navigation";
import { V16QuoteButton } from "./v16-refresh";
import type { CardKind } from "./card-definition";
import css from "./v16-shell.module.css";

type Destination = (typeof purposeDestinations)[number]["label"] | "투자 랩";
const menu: Record<Destination, {icon: typeof Grid2X2; en: string; detail?: CardKind}> = {
  홈: {icon: Grid2X2, en: "Home"}, 자산: {icon: Wallet, en: "Assets", detail: "structure"},
  "투자 랩": {icon: FlaskConical, en: "Investment lab"},
  분석: {icon: ChartNoAxesCombined, en: "Analysis", detail: "history"},
  계획: {icon: Leaf, en: "Plan", detail: "contribution"}, 기록: {icon: Clock3, en: "Records"},
};
type Props = {
  pending?: boolean;
  items: { label: Destination; href: string }[];
  onDetail?: (kind: CardKind, trigger: HTMLElement) => void;
  onHoldings?: (trigger: HTMLElement) => void;
  scopeLabel: string; currency: string; dark: boolean; toggleTheme: () => void;
  settingsOpen: boolean; scopeOpen: boolean; settings: (button: HTMLButtonElement) => void;
  scope: (button: HTMLButtonElement) => void; tradeHref?: string; onTrade?: (trigger: HTMLElement) => void;
  researchTitle?: string;
};

export function WorkspaceLinks({ items, current, className, tradeHref, onTrade }: Pick<Props, "items" | "tradeHref" | "onTrade"> & {current?: Destination; className: string}) {
  const { t } = useI18n();
  return <>
    {items.map(item => {
      const { icon: Icon, en } = menu[item.label];
      const label = item.label === "계획" ? t("추가 투자","Additional investment") : t(item.label,en);
      return <div key={item.label}><Link className={className} href={item.href} prefetch={false}
        aria-current={item.label === current ? "page" : undefined} title={label}>
        <span><Icon size={16} aria-hidden/></span><span>{label}</span>
      </Link></div>;
    })}
    {tradeHref && onTrade && <div><CairnButton variant="bare" className={className} type="button" aria-haspopup="dialog"
      onClick={event => onTrade(event.currentTarget)}>
      <span><Banknote size={16} aria-hidden/></span><span>{t("매수·매도 기록","Record a trade")}</span>
    </CairnButton></div>}
  </>;
}

export function V16Navigation({ pending, items, onDetail, onHoldings, scopeLabel, currency, dark, toggleTheme, settingsOpen, scopeOpen, settings, scope, tradeHref, onTrade, researchTitle }: Props) {
  const { t } = useI18n();
  const links = (pills: boolean) => items.map(item => {
    const {icon: Icon, en, detail: kind} = menu[item.label];
    // Keep the rail for page changes and the top row for in-place tools.
    if (pills && (!kind || !onDetail)) return null;
    const label = item.label === "계획" ? t("추가 투자", "Additional investment") : t(item.label, en);
    const content = <><Icon size={16} aria-hidden="true" /><span>{label}</span></>;
    if (!pills && item.label === "자산" && onHoldings) {
      return <Fragment key={item.label}>
        <Link className={css.desktopAssetLink} href={item.href} prefetch={false} aria-label={label} title={label}>{content}</Link>
        <CairnButton variant="bare" type="button" className={css.mobileAssetLink} aria-haspopup="dialog" onClick={event => onHoldings(event.currentTarget)}>{content}</CairnButton>
      </Fragment>;
    }
    if (!pills && item.label === "계획" && onDetail) return <Fragment key={item.label}>
      <Link className={css.desktopAnalysis} href={item.href} prefetch={false} aria-label={label} title={label} onClick={event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onDetail("contribution", event.currentTarget);
      }}>{content}</Link>
      <CairnButton variant="bare" type="button" className={css.mobileAssetLink} aria-haspopup="dialog" onClick={event => onDetail("contribution", event.currentTarget)}>{content}</CairnButton>
    </Fragment>;
    return pills && kind && onDetail
      ? <CairnButton variant="bare" key={item.label} type="button" title={label + t(" · 빠른 보기", " · Quick view")} aria-haspopup="dialog" onClick={e => onDetail(kind, e.currentTarget)}>{content}<ChevronDown aria-hidden size={12}/></CairnButton>
      : <Link key={item.label} className={!pills && item.label === "분석" ? css.desktopAnalysis : undefined} href={item.href} prefetch={false} aria-label={label} title={label} aria-current={item.label === (researchTitle ? "투자 랩" : "홈") ? "page" : undefined}>{content}</Link>;
  });
  return <>
    <aside data-mobile-replaced="" className={css.rail} aria-label="목적별 내비게이션">
      <Link className={css.railLogo} href={items[0].href} prefetch={false} aria-label="Cairn Labs 홈"><CairnMark /></Link>
      <nav id="beta-home-navigation" aria-label="주요 메뉴">{links(false)}</nav>
      {tradeHref && <Link className={css.railTrade} href={tradeHref} prefetch={false} aria-label={t("매수·매도 기록","Record a trade")} title={t("매수·매도 기록","Record a trade")} aria-haspopup={onTrade ? "dialog" : undefined} onClick={event => {
        if (!onTrade || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onTrade(event.currentTarget);
      }}><Banknote size={17} /></Link>}
    </aside>
    <header data-mobile-replaced="" className={css.topbar}>
      <Link href={items[0].href} prefetch={false} className={css.wordmark} data-home-focus-anchor>cairn <span>labs</span></Link>
      {onDetail && <nav className={css.pills} aria-label="홈 바로가기">{links(true)}</nav>}
      <div className={css.actions}>
        <CairnButton variant="bare" type="button" className={css.theme} onClick={toggleTheme} aria-label={dark ? t("라이트 모드로 전환","Use light mode") : t("다크 모드로 전환","Use dark mode")} aria-pressed={dark}>{dark ? <Sun size={16} /> : <Moon size={16} />}</CairnButton>
        {!researchTitle && <V16QuoteButton />}
        <CairnButton variant="bare" type="button" className={css.settings} aria-label={t("화면 설정","Display settings")} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={e=>settings(e.currentTarget)}><Info size={17} /></CairnButton>
      </div>
    </header>
    <section data-mobile-replaced="" className={css.welcome}>
      <h1>{researchTitle ?? <><span className={css.desktopTitle}>{t("나의 투자,", "My portfolio,")} <span>{t("한눈에.", "at a glance.")}</span></span><span className={css.mobileTitle}>{t("내 투자자산", "My investments")}</span></>}</h1>
      <CairnButton variant="bare" className={css.scopeButton} disabled={pending} type="button" aria-label={scopeLabel+" · "+currency+" 조회 범위"} aria-expanded={scopeOpen} aria-haspopup="dialog" onClick={e=>scope(e.currentTarget)}>
        <Landmark size={14} /><span>{scopeLabel}</span><small>{currency}</small><ChevronDown size={12}/>
      </CairnButton>
    </section>
  </>;
}
