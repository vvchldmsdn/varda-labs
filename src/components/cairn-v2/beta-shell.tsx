"use client";
import {useV42} from "./v42/mobile";
import "./v42/tension.css";
import "./v42/tension-glass.css";
import { TradeSnapshotStatus } from "@/components/trade-snapshot-status";
import { Check, Moon, Sun } from "lucide-react";
import { T } from "@/components/i18n/localized-text";
import { useI18n } from "@/components/i18n/locale-provider";
import { useHomeTheme } from "./use-home-theme";
import homeNavigation from "@/components/home/home-navigation.module.css";
import homeDesign from "./home-shell.module.css";
import { Button as CairnButton, Checkbox as CairnCheckbox, Field as CairnField, Input as CairnInput, PageTitle as CairnPageTitle, Select as CairnSelect, SectionTitle as CairnSectionTitle, Status as CairnStatus } from "@/components/cairn-ui";

import { BetaNavigationLink as Link } from "./beta-navigation-link";
import { labHref } from "@/lib/cairn-v2/lab-contract";
import {remainingWorkspaceHref} from "@/lib/cairn-v2/remaining-workspace-contract";
import {targetEditorHref} from '@/lib/cairn-v2/target-editor-contract';
import {ownedManagementHref} from '@/lib/cairn-v2/owned-management-contract';
import {managementHref} from "@/lib/cairn-v2/account-management-contract";
import { FrontendChoice } from "./frontend-choice";
import type { FrontendFeature } from "@/lib/cairn-v2/frontend-choice";
import {accountsHref} from "@/lib/cairn-v2/account-contract";
import {holdingsHref} from "@/lib/cairn-v2/holding-contract";
import {eventHref} from "@/lib/cairn-v2/event-contract";
import {snapshotHref} from "@/lib/cairn-v2/snapshot-contract";
import { usePathname, useRouter } from "next/navigation";
import { isCurrentWorkspaceLink, supportsExactFrontendChoice, workspacePresentation } from "@/lib/cairn-v2/workspace-presentation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { betaReadHref, betaHref, originalHref, purposeDestinations, type BetaContext } from "@/lib/cairn-v2/navigation";
import { retryReadNeeded } from "@/lib/cairn-v2/read-display";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import { fixtureNotice, fixtureScopes } from "@/lib/cairn-v2/fixtures";
import { BetaDialog, type ExpansionOrigin } from "./beta-dialog";
import { useResearchNavigation } from "./use-research-navigation";
import { useBetaPreferences, useBetaReadFreshness, useBetaExistingCrudAvailable } from "./beta-provider";
import { BrandLogo } from "@/components/brand-logo";
import { V16QuoteProvider, V16WealthRefresh } from "./v16-refresh";
import { V16Navigation } from "./v16-navigation";
import { MobileWorkspaceHeader, MobileWorkspaceNavigation, type MobileDestination } from "./mobile-workspace-navigation";
import { MobileTradeEntryContext } from "./mobile-trade-entry-context";
import { useTransientBack } from "./use-transient-back";
import { useV38Mobile } from "./use-v38-mobile";
import { MobileTradeEntry } from "./mobile-trade-entry";
import type { TradeRecordHint } from "@/lib/trade-record-intent";
import mobile from "./mobile-workspace.module.css";
import type { CardKind } from "./card-definition";
import v16 from "./v16-shell.module.css";
import styles from "./beta.module.css";
import tokens from "./ui/tokens.module.css";
import controls from "./workspace-controls.module.css";

const ScopePickerContext = createContext<((trigger: HTMLButtonElement) => void) | null>(null);
export const useBetaScopePicker = () => useContext(ScopePickerContext);

// The mobile bar already names the page. Focusing a second, in-flow heading
// after a save would move the links under the pointer when focus leaves it.
export function focusDetailHeading(heading: HTMLHeadingElement | null) {
  const mobileTitle = heading?.closest("main[data-mobile-detail]")
    ?.querySelector<HTMLHeadingElement>("[data-workspace-bar] h1");
  (mobileTitle?.getClientRects().length ? mobileTitle : heading)?.focus({preventScroll:true});
}

const primaryTitles: Readonly<Record<string, string>> = {
  "/beta": "대시보드",
  "/beta/portfolio/structure": "자산",
  "/beta/investment-lab": "분석",
  "/beta/plans": "계획",
  "/beta/portfolio/ledger": "기록",
  "/beta/history": "히스토리",
};

/* eslint-disable @next/next/no-img-element -- Figma SVG assets retain their own root dimensions. */
export function BetaShell({ children, context, setContext, readView, workspace, fixedAnalysisCurrency, homeSummary, onHomeDetail, onHomeHoldings, originalPath = "/", entryComplete = false }: {
  entryComplete?: boolean;
  onHomeDetail?: (kind: CardKind, trigger: HTMLElement) => void;
  onHomeHoldings?: (trigger: HTMLElement) => void;
  homeSummary?: { count: number | null; balance: string | null; change: string | null };
  fixedAnalysisCurrency?: "KRW";
  children: ReactNode; context: BetaContext; setContext: (value: BetaContext) => void;
  readView?: BetaView; workspace?: "history" | "structure" | "holdings" | "accounts" | "analysis" | "simulation" | "etfs" | "lab" | "groups" | "targets" | "ledger" | "plans"; originalPath?: string;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const research = workspace === "lab" || workspace === "simulation";
  const v28 = !workspace || research;
  const presentation = workspacePresentation(pathname, context.analysis);
  const existingCrudAvailable = useBetaExistingCrudAvailable();
  const frontendFeature = ({"/portfolio/ledger":"ledger","/plans":"plans","/":"home","/history":"history","/portfolio/structure":"structure","/portfolio/risk":"risk","/portfolio/accounts":"accounts","/portfolio/holdings":"holdings","/etfs":"etfs","/simulation":"simulation","/investment-lab":"lab","/portfolio/groups":"groups","/portfolio/holdings/new":"onboarding","/portfolio/targets":"targets"} as Record<string, FrontendFeature>)[originalPath];
  const freshness = useBetaReadFreshness();
  const readHref = (href: string) => { const epoch = context.mode === "domain" ? freshness?.store.pendingEpoch() : undefined; return betaReadHref(href, epoch); };
  const [popover, setPopover] = useState<{kind: 'scope' | 'settings' | 'menu'; fromMenu?:boolean; origin: ExpansionOrigin} | null>(null);
  const menuBack = useRef<(() => void) | null>(null);
  function closePopover(leaving = false) {
    if (!leaving && menuBack.current) {
      menuBack.current();
      return false;
    }
    if (popover?.fromMenu && !leaving) {
      const kind = popover.kind;
      setPopover({kind:"menu",origin:popover.origin});
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-menu-item="'+kind+'"]')?.focus({preventScroll:true}));
      return false;
    }
    setPopover(null);
  }
  const dismissPopover = useTransientBack(!!popover, closePopover);
  function selectScope(scope: string) {
    const navigate = () => {
      if (scope !== context.scope) setContext({ ...context, scope });
    };
    if (dismissPopover(navigate)) return;
    // No transient entry (for example, browser history is unavailable).
    setPopover(null);
    navigate();
  }
  const scopeOrigin = popover?.kind === 'scope' ? popover.origin : null;
  const settingsOrigin = popover?.kind === 'settings' ? popover.origin : null;
  const setScopeOrigin = (origin: ExpansionOrigin | null) => setPopover(origin ? {kind:'scope',origin} : null);
  const openSettings = (trigger: HTMLButtonElement) => setPopover({kind:'settings',origin:{rect:trigger.getBoundingClientRect(),trigger}});
  const { dark, toggle } = useHomeTheme();
  const [search, setSearch] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => { rootRef.current?.setAttribute("data-beta-ready", "true"); }, []);
  const { reduceEffects, setReduceEffects, positions } = useBetaPreferences();
  const scopes = context.mode === "domain" ? readView?.domain?.scopes ?? [] : fixtureScopes;
  const selectedScope = scopes.find((s) => s.key === context.scope) ?? { label: "범위 확인 전" };
  const researchNav = useResearchNavigation(context);
  const subnav = workspace === "plans" ? [
    {label:"저장된 투자계획",href:remainingWorkspaceHref("plans",context),beta:true},
    {label:"추가 투자 계산",href:betaHref("/beta",context)+"#beta-contribution",beta:true},
    {label:"목표비중 관리",href:targetEditorHref(context),beta:true},
  ] : (workspace === "analysis" || workspace === "simulation" || workspace === "etfs" || workspace === "lab") ? [
    {label:"포트 분석",href:betaHref("/beta/investment-lab/portfolio",context),beta:true},
    {label:"과거 비교",href:researchNav.past,beta:true},
    {label:"미래 경로",href:researchNav.future,beta:true},
    {label:"ETF 구성",href:"/beta/etfs?"+new URLSearchParams({mode:"domain",scope:context.scope,currency:context.currency}),beta:true},
    {label:"위험·분산",href:betaHref("/beta/analysis",{...context,analysis:"risk"}),beta:true},
    {label:"집중·통화",href:betaHref("/beta/analysis",{...context,analysis:"holdings"}),beta:true},
  ] : workspace === "history" || workspace === "ledger" ? [
    ...(context.mode === "domain" && existingCrudAvailable ? [{label:"거래 기록",href:remainingWorkspaceHref("ledger",context),beta:true}] : []),
    { label: "히스토리", href: betaHref("/beta/history", context), beta: true },
    context.mode === "domain" ? { label: "날짜별 이벤트", href: eventHref(context, undefined), beta: true } : { label: "거래 내역", href: originalHref("/portfolio/events", context) },
    { label: "저장된 평가", href: context.mode === "domain" ? snapshotHref(context, undefined) : originalHref("/portfolio/portfolio-snapshots", context), beta: context.mode === "domain" },
  ] : [
    context.mode === "domain" ? { label: "저장 보유 근거", href: holdingsHref(context), beta: true } : { label: "보유 현황", href: originalHref("/portfolio/holdings", context) },
    { label: "포트 구조", href: betaHref("/beta/portfolio/structure", context), beta: true },
    context.mode === "domain" ? { label: "계좌 현황", href: accountsHref(context), beta: true } : { label: "계좌", href: originalHref("/portfolio/accounts", context) },
    ...(context.mode === "domain" && existingCrudAvailable ? [{ label: "계좌 관리", href: managementHref(context), beta: true }] : []),
    ...(context.mode === "domain" && existingCrudAvailable ? [{ label: "보유 관리", href: ownedManagementHref("holdings", context), beta: true }, { label: "범위 관리", href: ownedManagementHref("groups", context), beta: true }] : [context.mode === "domain" ? { label: "범위 관리 · 미연결", note: "기존 조회 범위의 선택만 지원하며 범위 생성·편집은 연결하지 않았습니다" } : { label: "분석 범위", href: originalHref("/portfolio/groups", context) }]),
  ];
  if(context.mode==='domain'&&existingCrudAvailable&&workspace&&['structure','holdings','accounts','groups','targets'].includes(workspace))subnav.push({label:'목표비중 관리',href:targetEditorHref(context),beta:true},{label:'거래 기록',href:remainingWorkspaceHref('ledger',context),beta:true},{label:'저장된 투자계획',href:remainingWorkspaceHref('plans',context),beta:true});
  const ledgerAccount = context.scope.startsWith("account:") ? context.scope.slice(8) : undefined;
  const purposeHref = (item: Extract<(typeof purposeDestinations)[number], { beta: string }>) => {
    if (item.label === "분석" && context.mode === "domain") return labHref(context, { run: "1" });
    if (item.label === "계획" && existingCrudAvailable) return remainingWorkspaceHref("plans", context);
    if (item.label === "기록" && existingCrudAvailable)
      return remainingWorkspaceHref("ledger", context, undefined, { accountId: ledgerAccount }).replace("#trade-ledger", ledgerAccount ? "#trade-ledger" : "#choose-record-account");
    return betaHref(item.beta, context) + ("hash" in item ? item.hash : "");
  };
  const pageTitle = primaryTitles[pathname] ?? presentation?.title ?? (workspace === "history" ? "히스토리" : "대시보드");
  const readUnavailable = retryReadNeeded(readView);
  const canSwitchFrontend = existingCrudAvailable && frontendFeature && supportsExactFrontendChoice(pathname);
  const observedTimes = !workspace ? (readView?.domain?.priceObservedAt ?? []).map(date => date ? Date.parse(date) : NaN).filter(Number.isFinite) : [];
  const latestQuote = observedTimes.length ? new Date(Math.max(...observedTimes)) : null;
  const currentLink = (href: string) => isCurrentWorkspaceLink(pathname, context.analysis, href) ? 'page' as const : undefined;
  const openScope = (trigger: HTMLButtonElement) => { setSearch(""); setScopeOrigin({ rect: trigger.getBoundingClientRect(), trigger }); };
  const tradeHref = !workspace && context.mode === "domain" && existingCrudAvailable
    ? readHref(remainingWorkspaceHref("ledger", context, undefined, { accountId: ledgerAccount, action: "buy" })) : undefined;
  const tension = useV42();
  const isMobile = useV38Mobile() === true;
  useEffect(()=>{
    if (!isMobile || !workspace || location.hash || document.activeElement !== document.body) return;
    rootRef.current?.querySelector<HTMLElement>("[data-workspace-bar] h1")?.focus({preventScroll:true});
  },[isMobile,pathname,workspace]);
  const mobileWorkspace: MobileDestination = !workspace ? "home" : ["lab","simulation","analysis","etfs"].includes(workspace) ? "lab" : ["ledger","history"].includes(workspace) ? "records" : workspace === "plans" ? "home" : "assets";
  const mobileHrefs = {
    home: readHref(betaHref("/beta",context)),
    lab: readHref(betaHref("/beta/investment-lab/portfolio",context)),
    records: readHref(purposeHref(purposeDestinations[4])),
    assets: readHref(betaHref("/beta/portfolio/structure",context)),
  };
  const [trade, setTrade] = useState<{origin: HTMLElement; hint?: TradeRecordHint; identity: string} | null>(null);
  const identity = JSON.stringify([pathname,context.mode,context.scope,context.currency]);
  useEffect(()=>{
    if (!isMobile || !positions || (location.hash && location.hash!=="#trade-ledger")) return;
    let observer: ResizeObserver | undefined;
    let timeout: number | undefined;
    function stop() {
      observer?.disconnect();
      window.clearTimeout(timeout);
      for(const event of ["pointerdown","wheel","keydown"]) window.removeEventListener(event,stop);
    }
    const frame=requestAnimationFrame(()=>{
      const y=positions.restore(mobileWorkspace,identity);
      if(y==null || y<=0) return;
      const restore = () => {
        // Ledger entries arrive above the editor. Waiting for those rows avoids
        // anchoring the browser to a control that will move when the list loads.
        const root=rootRef.current;
        if (!root?.isConnected) return;
        if (workspace==="ledger" && context.mode==="domain" &&
            !root.querySelector('#native-records[aria-busy="false"]')) return;
        window.scrollTo({top:y,behavior:"instant"});
        if (Math.abs(scrollY-y)<2) stop();
      }
      for(const event of ["pointerdown","wheel","keydown"]) window.addEventListener(event,stop,{passive:true});
      observer=new ResizeObserver(restore);
      observer.observe(document.body);
      timeout=window.setTimeout(stop,2500);
      restore();
    });
    return ()=>{cancelAnimationFrame(frame);stop();};
  },[isMobile,positions,identity,mobileWorkspace,workspace,context.mode]);
  const showingTrade = trade?.identity === identity;
  const openTrade = (origin: HTMLElement, hint?: TradeRecordHint) => setTrade({origin, hint, identity});
  const [savedTrade,setSavedTrade]=useState<{identity:string;epoch:string} | null>(null);
  const refreshTrade = () => {
    setTrade(null);
    const url = new URL(window.location.href);
    if (url.pathname !== pathname || url.searchParams.get("mode") !== "domain" || (url.searchParams.get("scope") ?? "all") !== context.scope) return;
    const epoch = crypto.randomUUID();
    if (!workspace) setSavedTrade({identity,epoch});
    freshness?.store.begin(epoch);
    router.replace(betaReadHref(url.pathname + url.search + url.hash,epoch),{scroll:false});
  };
  const openMobileMenu = (trigger: HTMLButtonElement) => setPopover({kind:"menu",origin:{trigger,rect:trigger.getBoundingClientRect()}});
  const {t}=useI18n();
  const detailTitles:Record<string,string>={
    "/beta/portfolio/holdings/new":t("보유 종목 등록","Add holdings"),
    "/beta/portfolio/holdings/manage":t("보유 관리","Manage holdings"),
    "/beta/portfolio/accounts/manage":t("계좌 관리","Manage accounts"),
    "/beta/portfolio/groups":t("자산 그룹 관리","Manage groups"),
    "/beta/portfolio/targets":t("목표 비중","Target weights"),
    "/beta/portfolio/accounts":t("계좌 현황","Accounts"),
    "/beta/portfolio/holdings":t("보유 종목","Holdings"),
    "/beta/plans":t("투자 계획","Investment plans"),
  };
  const holdingEntry = originalPath==="/portfolio/holdings/new";
  const detailTitle = detailTitles[holdingEntry ? "/beta/portfolio/holdings/new" : pathname];
  const detail=detailTitle?{
    title:detailTitle, editing:holdingEntry && !entryComplete,
    href:holdingEntry?readHref(ownedManagementHref("holdings",context)):mobileHrefs[mobileWorkspace],
  }:undefined;
  const mobileHeader = <MobileWorkspaceHeader dark={dark} onTheme={toggle} onMenu={openMobileMenu} expanded={popover?.kind === "menu"} mobile={isMobile}
    screen={mobileWorkspace} detail={detail} demo={context.mode!=="domain"}/>;
  const shell = <div ref={rootRef} className={`${mobile.root} ${styles.scope} ${tokens.scope} ${v28 || isMobile ? v16.frame : [styles.shell, styles.workspaceShell, homeNavigation.shell, homeDesign.shell, controls.workspaceFrame].join(" ")}`} data-home-theme={dark ? "dark" : "light"} data-cairn-v42={tension ? "" : undefined} data-mobile-v38="" data-mobile-workspace={mobileWorkspace} data-beta-workspace={workspace} data-home-dashboard={!workspace || undefined} data-v28-research={research || undefined} data-reduced={reduceEffects} data-read-mode={context.mode ?? "demo"} data-beta-root>
    {!v28 && <aside className={styles.navigation} data-mobile-replaced="" aria-label="목적별 내비게이션">
      <Link prefetch={context.mode === "domain" ? false : undefined} className={styles.brand} href={readHref(betaHref("/beta", context))}><BrandLogo /></Link>
      <nav aria-label="주요 메뉴">{purposeDestinations.map((item) => <div key={item.label}>
        {"beta" in item && (item.label !== "분석" || context.mode === "domain") && (item.label !== "계획" || context.mode === "domain") ? <Link prefetch={context.mode === "domain" ? false : undefined} className={styles.purposeLink} aria-current={((workspace === "plans" && item.label === "계획") || ((workspace === "history" || workspace === "ledger") && item.label === "기록") || ((workspace === "structure" || workspace === "holdings" || workspace === "accounts" || workspace === "groups" || workspace === "targets") && item.label === "자산") || ((workspace === "analysis" || workspace === "etfs") && item.label === "분석")) ? "page" : undefined} href={readHref(purposeHref(item))}>
          <span className={styles.navIcon}><img src={`/cairn-v2/figma/${item.icon}`} alt="" /></span><span>{item.label}</span>
        </Link> : <a className={styles.purposeLink} href={originalHref(item.original, context)} title="기존 화면에서 계속"><span className={styles.navIcon}><img src={`/cairn-v2/figma/${item.icon}`} alt="" /></span><span>{item.label}</span><small>기존</small></a>}
      </div>)}</nav>
      <CairnButton variant="bare" className={controls.workspaceThemeToggle} type="button" aria-label={dark ? "라이트 모드로 전환" : "다크 모드로 전환"} onClick={toggle}>
        {dark ? <Sun key="sun" size={17} aria-hidden /> : <Moon key="moon" size={17} aria-hidden />}
      </CairnButton>
      <CairnButton variant="bare" className={`${styles.settingsLink} ${controls.settingsTrigger}`} type="button" aria-label="화면 설정" aria-haspopup="dialog" aria-expanded={!!settingsOrigin} onClick={e=>openSettings(e.currentTarget)}><span className={styles.navIcon}><img src="/cairn-v2/figma/75-319-0ad84.svg" alt="" /></span><span>설정</span></CairnButton>
    </aside>}
    <main className={v28 ? v16.main : styles.main} data-mobile-detail={detail ? "" : undefined}>
      {workspace ? <V16QuoteProvider enabled={context.mode === "domain" && existingCrudAvailable && isMobile} asOf={null}>{mobileHeader}</V16QuoteProvider> : mobileHeader}
      {!v28 ? <header data-mobile-replaced="" className={`${styles.topbar} ${controls.workspaceTopbar}`}>
        <CairnPageTitle>{pageTitle}</CairnPageTitle>
        <CairnButton variant="bare" className={styles.scopeTrigger} type="button" aria-haspopup="dialog" aria-expanded={!!scopeOrigin} onClick={e=>openScope(e.currentTarget)}><span className={controls.scopeName}>{selectedScope.label}</span><span aria-hidden>⌄</span></CairnButton>
        <div className={styles.topbarActions}>
          {fixedAnalysisCurrency ? <span className={styles.currency}>분석 기준 · {fixedAnalysisCurrency}</span> : <CairnField className={styles.currency}><span className={styles.visuallyHidden}>표시 통화</span><CairnSelect aria-label="표시 통화" value={context.currency} onChange={(e) => setContext({ ...context, currency: e.target.value === "USD" ? "USD" : "KRW" })}><option>KRW</option><option>USD</option></CairnSelect></CairnField>}
        <CairnButton variant="bare" className={controls.mobileSettingsTrigger} type="button" aria-label="화면 설정" aria-haspopup="dialog" aria-expanded={!!settingsOrigin} onClick={e=>openSettings(e.currentTarget)}><img src="/cairn-v2/figma/75-319-0ad84.svg" alt="" /></CairnButton>
        </div>
      </header> : <V16Navigation items={purposeDestinations.map(item=>({label:item.label, href:
        item.label === "계획" ? readHref(betaHref("/beta",context)+"#beta-contribution") :
        item.label === "분석" ? context.mode === "domain" ? readHref(betaHref("/beta/analysis", context)) : originalHref(item.original,context) :
        readHref(purposeHref(item))}))}
        dark={dark} toggleTheme={toggle} onDetail={onHomeDetail} onHoldings={onHomeHoldings} scope={openScope} settings={openSettings}
        scopeLabel={selectedScope.label} currency={context.currency} scopeOpen={!!scopeOrigin} settingsOpen={!!settingsOrigin} tradeHref={tradeHref} onTrade={tradeHref ? openTrade : undefined}
        labHref={context.mode === "domain" ? readHref(researchNav.past) : originalHref("/investment-lab", context)}
        researchTitle={research ? context.mode !== "domain" ? t("투자 랩 · 예시","Investment lab · Example") : t("투자 랩","Investment lab") : undefined} />}
      {!workspace && readView?.domain && (readView.domain.valueState !== "ready" || readUnavailable) && <CairnStatus as="p" role="status" data-read-state={readView.domain.state} className={styles.readStatus}>{readUnavailable ? "일부 자료를 불러오지 못했어요. 다시 조회해 주세요." : readView.domain.message}</CairnStatus>}
      {readUnavailable && <CairnButton variant="bare" className={styles.continueLink} type="button" onClick={() => router.refresh()}>조회 다시 시도</CairnButton>}
      {readView?.domain?.state === "unauthorized" && <CairnButton type="button" variant="bare" className={styles.continueLink}
        onClick={() => context.scope === "all" ? router.refresh() : setContext({ ...context, scope: "all" })}>
        {context.scope === "all" ? "접근 다시 확인" : "전체 계좌로 다시 보기"}
      </CairnButton>}
      {research && <nav data-mobile-replaced="" className={v16.researchSections} aria-label="투자 랩 메뉴">
        {subnav.filter(sub => sub.beta && sub.href).map(sub => <Link key={sub.label} prefetch={false} href={readHref(sub.href!)}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            if (currentLink(sub.href!)) event.preventDefault();
            else researchNav.rememberInputs();
          }} aria-current={currentLink(sub.href!)}>{sub.label}</Link>)}
      </nav>}
      {workspace && !research && <details data-mobile-replaced="" className={controls.mobileMenu}>
        <summary>{presentation?.menuLabel ?? '작업 메뉴'}<span aria-hidden>⌄</span></summary>
        <nav aria-label={presentation?.menuLabel ?? '작업 메뉴'}>{subnav.map(sub => sub.beta && sub.href ? <Link key={sub.label} prefetch={false} href={readHref(sub.href)} aria-current={currentLink(sub.href)} onClick={e=>{const menu=e.currentTarget.closest('details');menu?.removeAttribute('open');menu?.querySelector('summary')?.focus({preventScroll:true});}}>{sub.label}</Link> : 'note' in sub ? <span key={sub.label}>{sub.label}</span> : <a key={sub.label} href={sub.href}>{sub.label}</a>)}</nav>
      </details>}
      {context.mode==="domain" && scopes.some(s=>s.key===context.scope) && (workspace==="history" || workspace==="holdings") &&
        <TradeSnapshotStatus scope={context.scope} epoch={pathname}/>}
      {!workspace && savedTrade?.identity===identity && <TradeSnapshotStatus scope={context.scope} epoch={savedTrade.epoch} silent/>}
      <MobileTradeEntryContext.Provider value={existingCrudAvailable ? openTrade : null}><ScopePickerContext.Provider value={scopes.length > 0 ? openScope : null}>{children}</ScopePickerContext.Provider></MobileTradeEntryContext.Provider>
      <div data-mobile-replaced="utilities" className={v28 ? v16.utilities : `${styles.homeUtilities} ${existingCrudAvailable ? styles.crudUtilities : ""}`}>
      {v28 && <CairnButton variant="bare" type="button" className={v16.mobileSettings} aria-haspopup="dialog" aria-expanded={!!settingsOrigin} onClick={e=>openSettings(e.currentTarget)}><T ko="화면 설정" en="Display settings"/></CairnButton>}
      <footer className={styles.homeFooter}>{tradeHref && <Link href={tradeHref} prefetch={false}><T ko="매수·매도 기록" en="Record a trade" /></Link>}<span>{context.mode === "domain" ? existingCrudAvailable ? "" : "읽기 전용 · 관리·저장 화면 미연결" : fixtureNotice}</span>{context.mode !== "domain" && <a href={originalHref(originalPath, context)}>기존 화면으로</a>}</footer>
      {context.mode === "domain" && <details className={styles.developmentTools}><summary id="beta-read-support">지원 범위 안내</summary><p>{existingCrudAvailable ? "계좌·보유·범위·목표·거래·계획 관리는 기존 처리 경로를 사용합니다. 각 작업에서 로그인·소유권과 지원 조건을 확인합니다. 원장 기록은 증권사 주문이 아닙니다. 보유 기반 추가 투자 계획의 새 계산·저장과 기타 온보딩은 별도입니다. 시세 수집은 관리 기능과 별도 설정을 따릅니다." : "이 환경에서는 연결된 읽기 화면을 사용할 수 있습니다. 관리·저장 화면은 제공하지 않습니다. 기존 관리 화면으로 이동하지 않습니다."}</p></details>}
      {context.mode !== "domain" && <details className={styles.developmentTools} aria-label="개발용 검증 설정"><summary>개발 검증 설정</summary><div className={styles.developmentSettings}>
        <CairnField>Fixture <CairnSelect aria-label="개발용 fixture 상태" value={context.fixture} onChange={(e) => setContext({ ...context, fixture: e.target.value as BetaContext["fixture"] })}><option value="standard">기본</option><option value="empty">빈 상태</option><option value="partial">부분 데이터</option><option value="large">큰 금액 · 긴 이름</option></CairnSelect></CairnField>
        {context.scope !== "all" && <span>가상 범위는 기존 화면에 전달되지 않습니다.</span>}
      </div></details>}
      </div>
    </main>
    <MobileWorkspaceNavigation active={mobileWorkspace} hrefs={mobileHrefs} onNavigate={to=>{
      if (mobileWorkspace === "lab") researchNav.rememberInputs();
      positions?.navigate(mobileWorkspace,to,identity,window.scrollY);
    }} tradeOpen={showingTrade} onTrade={openTrade}/>
    {showingTrade && <MobileTradeEntry origin={trade.origin} hint={trade.hint} context={context} scopes={scopes}
      writable={context.mode === "domain" && existingCrudAvailable && readView?.domain?.state !== "unauthorized" && readView?.domain?.state !== "loading"}
      onClosed={()=>setTrade(null)} onSaved={refreshTrade}/>}
    {popover?.kind === "menu" && <BetaDialog v16 homeMotion label="조회 범위와 메뉴" origin={popover.origin} onClosed={()=>setPopover(null)}>
      <div className={mobile.tools}>
        {context.mode==="domain" && <Link prefetch={false} href={"/beta/profile?"+new URLSearchParams({mode:"domain",scope:context.scope,currency:context.currency})} replace><T ko="계정 및 설정" en="Account and settings"/></Link>}
        {!workspace && <V16WealthRefresh backStepRef={menuBack}/>}
        <CairnButton type="button" variant="secondary" data-menu-item="scope" onClick={()=>setPopover({kind:"scope",origin:popover.origin,fromMenu:true})}><span>조회 범위</span><strong>{selectedScope.label} · {context.currency}</strong></CairnButton>
        <CairnButton type="button" variant="secondary" data-menu-item="settings" onClick={()=>setPopover({kind:"settings",origin:popover.origin,fromMenu:true})}>화면 설정</CairnButton>
        {workspace && <nav aria-label="관련 작업">{subnav.map(sub=>sub.href ? <Link key={sub.label} prefetch={false} href={sub.beta ? readHref(sub.href) : sub.href} replace>{sub.label}</Link> : null)}</nav>}
        {context.mode !== "domain" && <CairnField>개발용 예시 상태<CairnSelect value={context.fixture} onChange={e=>setContext({...context,fixture:e.target.value as BetaContext["fixture"]})}><option value="standard">기본</option><option value="empty">빈 상태</option><option value="partial">부분 데이터</option><option value="large">큰 금액 · 긴 이름</option></CairnSelect></CairnField>}
      </div>
    </BetaDialog>}
    {settingsOrigin && <BetaDialog v16={v28 || isMobile} homeMotion={v28} popover={!v28} label="화면 설정" origin={settingsOrigin} onClosed={()=>closePopover()}>
      <div data-settings-content className={controls.settingsContent}>
        {context.mode==="domain" && <Link prefetch={false} href={"/beta/profile?"+new URLSearchParams({mode:"domain",scope:context.scope,currency:context.currency})} replace><T ko="계정 및 설정" en="Account and settings"/></Link>}
        <CairnSectionTitle level="h2">화면 설정</CairnSectionTitle>
        {!v28 && <CairnField className={`${controls.effectSetting} ${controls.mobileThemeSetting}`}><CairnCheckbox checked={dark} onChange={toggle} /><span>다크 모드</span></CairnField>}
        <CairnField className={controls.effectSetting}><CairnCheckbox checked={reduceEffects} onChange={e=>setReduceEffects(e.target.checked)} /><span>모션·투명 효과 줄이기<small>기기의 효과 감소 설정도 함께 적용합니다.</small></span></CairnField>
        <section aria-label="화면 버전"><CairnSectionTitle level="h3">기존 화면과 새 화면</CairnSectionTitle>
          {canSwitchFrontend ? <FrontendChoice enabled feature={frontendFeature} current="beta" context={{...context,_betaRead:freshness?.store.pendingEpoch() ?? undefined}} admittedScopeKeys={scopes.map(scope=>scope.key)}/> : <p>{context.mode === 'domain' && !supportsExactFrontendChoice(pathname) ? '이 화면의 날짜·범위를 유지하는 기존 화면 전환은 지원하지 않습니다.' : '이 환경에서는 기존 화면으로 전환하지 않습니다.'}</p>}
        </section>
        <p className={controls.settingsNote}>화면 설정은 입력값·선택·금융 데이터를 변경하지 않습니다.</p>
      </div>
    </BetaDialog>}
    {scopeOrigin && <BetaDialog v16={v28 || isMobile} homeMotion={v28} popover={!v28} compactScope={v28} label="조회 범위" origin={scopeOrigin} onClosed={()=>closePopover()}>
      <div data-scope-content className={`${styles.scopeContent} ${v28 ? homeDesign.scopeMenu : ""}`}><CairnSectionTitle level="h2">조회 범위</CairnSectionTitle>{(!v28 || scopes.length > 6) && <CairnField><span className={styles.visuallyHidden}>계좌 또는 범위 찾기</span><CairnInput type="search" placeholder="계좌 또는 범위 찾기" value={search} onChange={(e) => setSearch(e.target.value)} /></CairnField>}
        {(v28 || isMobile) && !fixedAnalysisCurrency && <div data-scope-currency className={v16.currency} role="group" aria-label="표시 통화">{(["KRW","USD"] as const).map(currency=><CairnButton variant="bare" key={currency} type="button" aria-pressed={context.currency === currency} onClick={()=>setContext({...context,currency})}>{currency}</CairnButton>)}</div>}
        <div className={styles.scopeOptions} role="group" aria-label={context.mode === "domain" ? "소유 조회 범위" : "가상 조회 범위"}>{scopes.filter((s) => `${s.label} ${s.detail}`.toLowerCase().includes(search.toLowerCase())).map((s) => <CairnButton variant="selection" type="button" key={s.key} aria-pressed={s.key === context.scope} onClick={() => selectScope(s.key)}><span>{s.label}<small>{!workspace && s.key === context.scope && homeSummary?.balance ? homeSummary.balance : s.detail}</small></span><span className={workspace ? undefined : homeDesign.scopeSelection}>{!workspace && s.key === context.scope && homeSummary?.change && <small>{homeSummary.change}</small>}{s.key === context.scope && <Check size={14} aria-hidden />}</span></CairnButton>)}{scopes.filter((s) => `${s.label} ${s.detail}`.toLowerCase().includes(search.toLowerCase())).length === 0 && <p className={styles.empty}>일치하는 범위 없음</p>}</div>
        {context.mode === "domain" ? existingCrudAvailable ? <Link prefetch={false} className={styles.scopeManage} href={readHref(ownedManagementHref("groups",context))} replace>분석 범위 관리</Link> : <p className={styles.scopeManage}>기존 조회 범위 선택만 지원 · 계좌·범위 생성/편집 미연결</p> : <a className={styles.scopeManage} href={originalHref("/portfolio/groups", context)}>분석 범위 관리 · 기존 화면에서 계속</a>}
      </div>
    </BetaDialog>}
  </div>;
  return workspace ? shell : <V16QuoteProvider enabled={context.mode === "domain" && existingCrudAvailable} asOf={latestQuote?.toISOString() ?? null}>{shell}</V16QuoteProvider>;
}
