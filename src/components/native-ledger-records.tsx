"use client";

import {useV42} from "./cairn-v2/v42/mobile";
import { trackMobileListBar } from "./cairn-v2/mobile-list-bar";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { JournalPosition, JournalVisit } from "@/lib/cairn-v2/visit-memory";
import { Button, Field, Form, Input, Select, SectionTitle, Status } from "@/components/cairn-ui";
import { nativeRecordAmountLabel, nativeRecordNumber, nativeRecordTypeLabel, type NativeLedgerRecord, type NativeLedgerRecordsRead } from "@/lib/native-ledger-records";
import { ArrowUp, ChevronDown, ChevronUp, Plus, Search as SearchIcon, X } from "lucide-react";
import { useI18n } from "./i18n/locale-provider";
import { useMobileTradeEntry } from "./cairn-v2/mobile-trade-entry-context";
import styles from "./native-ledger-records.module.css";
import { JournalTotals } from "./cairn-v2/journal-totals";
import journalStyles from "./cairn-v2/journal.module.css";

type ReadyRecords = Extract<NativeLedgerRecordsRead, { state: "ready" }>;
type ReadState = { generation?: number; key: string; result: ReadyRecords | null; error: boolean; changed?: boolean };

type EditRecord = (id: string, accountId: string, retainDraft?: boolean, intent?: "void", trigger?: HTMLElement, receipt?: NativeLedgerRecord) => void;
type Search = { from: string; to: string; q: string };
type Side = "all" | "buy" | "sell";
const emptySearch: Search = { from: "", to: "", q: "" };
const koreaDate = new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"});
const recordDate = (row: NativeLedgerRecord) => row.reportedDate ?? koreaDate.format(new Date(row.at));
const recordMonth = (row: NativeLedgerRecord) => recordDate(row).slice(0, 7);

function useRecordFilters(initialAssetId?: string, saved?:JournalPosition | null) {
  const [draft, setDraft] = useState(emptySearch);
  const [applied, setApplied] = useState(emptySearch);
  const [error, setError] = useState<{ field: keyof Search; message: string } | null>(null);
  const [side, setSide] = useState<Side>(saved?.side ?? "all");
  const [month, changeMonth] = useState(saved?.month ?? "");
  const [day, setDay] = useState(saved?.day ?? "");
  function setMonth(value: string) {
    changeMonth(value);
    setDay("");
  }
  const [assetId, setAssetId] = useState(initialAssetId);
  const searching = !!(applied.from || applied.to || applied.q);
  const pending = draft.from !== applied.from || draft.to !== applied.to || draft.q.trim() !== applied.q;
  function reset() {
    setDraft(emptySearch); setApplied(emptySearch); setError(null);
    setMonth(""); setSide("all"); setAssetId(undefined);
  }
  return { draft, setDraft, applied, setApplied, pending, error, setError, searching,
    month, setMonth, day, setDay, assetId, setAssetId, side, setSide, reset };
}

export function NativeLedgerRecords({ journalVisit, review, reviewOpen, accountId, accountName, sessionKey, refreshKey = "", locale = "ko", journal = false, entryHref, initialAssetId, onEdit, editingDisabled, onIdentityChange, gramAssetIds }: {
  journalVisit?: JournalVisit;
  gramAssetIds?: ReadonlySet<string>;
  reviewOpen?: boolean;
  onIdentityChange?: () => void;
  review?: React.ReactNode; accountId: string; accountName?: string; sessionKey: string; journal?: boolean; initialAssetId?: string; refreshKey?: string | number; locale?: "ko" | "en"; entryHref?: string; onEdit?: EditRecord; editingDisabled?: boolean;
}) {
  const [retry, setRetry] = useState(0), [state, setState] = useState<ReadState | null>(null);
  const calendarView = useV42() && journal && !!review;
  const accountTools = useRef<HTMLDetailsElement>(null);
  // Only the applied calendar and side survive navigation. Never restore a
  // search draft, an editor, a pagination cursor or a different ledger version.
  const memory = journal && !initialAssetId ? journalVisit?.memory : undefined;
  const positionKey = JSON.stringify([journalVisit?.scopeKey,accountId,sessionKey,refreshKey,locale]);
  const filters = useRecordFilters(initialAssetId, memory?.journalPosition(positionKey));
  const [page, setPage] = useState<{ cursors: number[]; sequence?: number; refresh?: string | number }>({cursors:[]});
  const cursors = page.refresh === refreshKey ? page.cursors : [];
  const before = cursors.at(-1);
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters.applied)) if (value) query.set(name, value);
  query.set("accountId", accountId);
  if (before !== undefined && page.sequence !== undefined) {
    query.set("before",String(before));
    query.set("sequence",String(page.sequence));
  }
  const url = "/api/portfolio/ledger/records?" + query.toString();
  const key = JSON.stringify([accountId, sessionKey, refreshKey, retry, url]);
  const visible = state?.key === key ? state : null;
  const expire = useRef(onIdentityChange);
  const t = (ko: string, en: string) => locale === "en" ? en : ko;
  useEffect(() => {
    // Account data mounts this section after navigation; complete the explicit link's anchor.
    if (window.location.hash === "#native-records") document.getElementById("native-records")?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(()=>{ expire.current = onIdentityChange; }, [onIdentityChange]);
  // Reloading the ledger after a receipt remounts the menu around the selected month.
  useEffect(() => {
    if (calendarView && reviewOpen && accountTools.current) accountTools.current.open = true;
  }, [calendarView, reviewOpen]);
  useEffect(() => {
    const generation = memory?.generation();
    const controller = new AbortController(); let active = true;
    void (async () => {
      try {
        const response = await fetch(url, {
          cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        if (active && (response.status === 401 || response.status === 403)) expire.current?.();
        const result = await response.json();
        if (active && ((response.ok && result.sessionKey !== sessionKey) || result.error === "account_changed")) expire.current?.();
        if (active && response.status === 409) { setState({key,result:null,error:true,changed:true}); return; }
        if (!response.ok || result.sessionKey !== sessionKey || result.state !== "ready" || result.account?.id !== accountId || !Array.isArray(result.records) || result.records.some((row: NativeLedgerRecord) => row.accountId !== accountId)) throw new Error("unavailable");
        if (active) setState({ key, generation, result, error: false });
      } catch { if (active) setState({ key, result: null, error: true }); }
    })();
    return () => { active = false; controller.abort(); };
  }, [accountId, sessionKey, key, url, memory]);

  const pageRecords = visible?.result?.records ?? [];
  const limited = !!visible?.result?.hasMore || cursors.length > 0;
  const {month,day,side} = filters;
  useEffect(() => {
    if (visible?.generation !== undefined && !editingDisabled && !filters.searching && !cursors.length)
      memory?.saveJournalPosition(positionKey,{month,day,side},visible.generation);
  },[visible,editingDisabled,filters.searching,cursors.length,memory,positionKey,month,day,side]);
  const filterRows = (rows: ReadyRecords["records"]) => rows.filter(record =>
    (!filters.assetId || record.assetId === filters.assetId)
    && (!filters.month || recordMonth(record) === filters.month)
    && (!filters.day || recordDate(record) === filters.day)
    && (filters.side === "all" || record.type === filters.side));
  const records = journal ? filterRows(pageRecords) : pageRecords;
  const returnTo = useRef<{ids:string[];refresh:typeof refreshKey}|null>(null);
  const edit:EditRecord|undefined = onEdit ? (id,account,retain,intent,trigger,receipt)=>{
    const index = records.findIndex(record => record.id === id);
    const nearby = index < 0 ? [] : [...records.slice(index + 1), ...records.slice(0,index).reverse()];
    returnTo.current = {ids:[id, ...nearby.map(record => record.id)], refresh:refreshKey};
    onEdit(id,account,retain,intent,trigger,receipt);
  } : undefined;
  useEffect(()=>{
    const previous=returnTo.current;
    if (!previous || previous.refresh===refreshKey || !visible || editingDisabled) return;
    returnTo.current=null;
    const container=document.getElementById("native-records");
    if (!container || document.querySelector("dialog[open]") ||
      (document.activeElement!==document.body && !container.contains(document.activeElement))) return;
    const targets = new Map(Array.from(container.querySelectorAll<HTMLElement>("[data-record-edit]:not(:disabled)"),
      button => [button.dataset.recordEdit,button] as const));
    const target = previous.ids.map(id => targets.get(id)).map(button =>
      button?.getClientRects().length ? button : button?.closest("details")?.querySelector("summary")
    ).find(button => button?.getClientRects().length)
      ?? container.querySelector<HTMLElement>(container.querySelector("[data-record-bar]") ? "li summary" : "summary") ?? container;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"nearest"});
  },[refreshKey,visible,editingDisabled]);
  const hasFilter = filters.searching || !!filters.month || !!filters.day || !!filters.assetId || filters.side !== "all";
  const firstPage = () => setPage({cursors:[]});
  const reset = () => { filters.reset(); firstPage(); };
  const createAction = (icon: boolean) => <JournalCreateAction icon={icon} label={t("매수·매도 기록","Record a trade")} accountId={accountId} assetId={filters.assetId} side={filters.side} entryHref={entryHref} canWrite={!!onEdit}/>;
  const refreshButton = <Button key="refresh" type="button" variant={visible?.changed ? "secondary" : "ghost"} size="sm"
    onClick={() => { firstPage(); setRetry(value => value + 1); }} disabled={!visible}>
    {visible?.error && !visible.changed ? t("다시 시도", "Retry") : t("새로고침", "Refresh")}
  </Button>;
  const pageInfo = visible?.result && <div className={styles.pageInfo}>
    <p aria-live="polite">{t(`${records.length}건 표시 · ${cursors.length+1}페이지`, `${records.length} shown · Page ${cursors.length+1}`)}{limited && t(" · 현재 페이지 내 필터"," · Filters apply to this page")}</p>
    {refreshButton}
  </div>;
  const accountHeader = <header className={styles.header}>
      {calendarView ? <details ref={accountTools} className={styles.accountTools}>
        <summary>
          {visible?.result?.account.name ?? accountName ?? t("계좌", "Account")}<span className="sr-only">{t(" · 월간 결산과 계좌 메뉴"," · Monthly review and account menu")}</span><ChevronDown size={16} aria-hidden/>
        </summary>
        {review}
      </details> : <SectionTitle>{visible?.result?.account.name ?? accountName ?? t("계좌", "Account")}</SectionTitle>}
      {journal && <div className={styles.mobileHeading}>{createAction(true)}</div>}
      {entryHref && <div className={styles.headerActions}>
        <JournalEntryLink href={entryHref} accountId={accountId} assetId={filters.assetId} side={filters.side} label={t("거래 기록하기", "Record a transaction")} />
      </div>}
    </header>;
  return <>{!calendarView && review}<section id="native-records" tabIndex={-1} className={styles.section} data-mobile-journal={journal || undefined} aria-busy={!visible} aria-label={t("직접 기록한 거래", "Recorded transactions")}>
    {!calendarView && accountHeader}
    <RecordFilters filters={filters} journal={journal} records={pageRecords} locale={locale} firstPage={firstPage} reset={reset}
      ready={!!visible?.result} limited={limited}/>
    {journal && journalVisit && !filters.searching && !filters.assetId && !initialAssetId && !filters.pending && !retry && !cursors.length && !editingDisabled ?
      <JournalPreview filterRows={filterRows} visit={journalVisit} identity={key} locale={locale} visible={visible} gramAssetIds={gramAssetIds}/> :
      !visible && <div className={styles.recordLoading} role="status">
      <p>{t("기록을 불러오고 있어요…", "Loading records…")}</p>
      {journal && <div className={styles.loadingRows} aria-hidden="true"><span /><span /><span /></div>}
    </div>}
    {visible && (visible.error ? <Status as="div" tone="warning" role="status">
      <p key="read-error">{visible.changed
        ? t("다른 창에서 기록이 바뀌었어요. 새로고침하면 첫 페이지부터 볼 수 있어요.", "Records changed. Refresh to start from page one.")
        : t("기록을 불러오지 못했어요. 다시 시도해 주세요.", "Records could not be loaded. Try again.")}</p>
      {refreshButton}
    </Status> : visible.result && <>
      {(!calendarView || limited) && pageInfo}
      {journal ? <RecordJournal records={records} locale={locale} limited={limited} reset={hasFilter ? reset : undefined}
        gramAssetIds={gramAssetIds} createAction={createAction(false)} onEdit={edit} editingDisabled={editingDisabled}/>
        : records.length===0 ? <p>{t("해당 조건의 거래가 없어요.", "No transactions found.")}</p>
        : <ol className={styles.list}>{records.map(record => <NativeRecordItem key={record.id} record={record} locale={locale}
            gramAssetIds={gramAssetIds} onEdit={edit} editingDisabled={editingDisabled} />)}</ol>}
      {calendarView && !limited && pageInfo}
      {(cursors.length > 0 || visible.result.hasMore) && <div className={styles.pages}>
        <Button variant="secondary" type="button" disabled={!cursors.length} onClick={()=>setPage({...page,cursors:cursors.slice(0,-1)})}>{t("이전 페이지","Previous page")}</Button>
        <Button variant="secondary" type="button" disabled={!visible.result.hasMore} onClick={()=>{
          if (visible.result?.before !== undefined) setPage({cursors:[...cursors,visible.result.before],sequence:visible.result.sequence,refresh:refreshKey});
        }}>{t("다음 페이지","Next page")}</Button>
      </div>}
    </>)}
    {calendarView && accountHeader}
  </section></>;
}

// This component mounts only after a fresh form GET has verified the session,
// account and ledger sequence/revision. It never supplies editable records.
function JournalPreview({visit, identity, locale, visible, gramAssetIds,filterRows}: {
  filterRows: (rows:ReadyRecords["records"])=>ReadyRecords["records"];
  visit: JournalVisit; identity: string; locale: "ko" | "en"; visible: ReadState | null; gramAssetIds?: ReadonlySet<string>;
}) {
  const { memory, scopeKey } = visit;
  const key = JSON.stringify([scopeKey, identity, locale]);
  const previous = useSyncExternalStore(memory.subscribe, () => memory.previousJournal(key), () => null);
  useEffect(() => {
    if (visible && (!visible.result || visible.generation === memory.generation())) memory.rememberJournal(key, visible.result);
  }, [visible, key, memory]);
  if (visible) return null;
  if (!previous) return <div className={styles.recordLoading} role="status">
    <p>{locale === "ko" ? "기록을 불러오고 있어요…" : "Loading records…"}</p>
    <div className={styles.loadingRows} aria-hidden="true"><span /><span /><span /></div>
  </div>;
  return <>
    <p role="status">{locale === "ko" ? "이전 기록 · 갱신 중" : "Previous records · Updating"}</p>
    <div inert><RecordJournal records={filterRows(previous.records)} locale={locale} limited={previous.hasMore}
      gramAssetIds={gramAssetIds} createAction={null}/></div>
  </>;
}

function RecordCalendar({ records, months, filters, locale, limited, hidden }: {
  records: NativeLedgerRecord[]; months: string[]; filters: ReturnType<typeof useRecordFilters>;
  locale: "ko" | "en"; limited: boolean; hidden: boolean;
}) {
  const ko = locale === "ko";
  const t = (a: string, b: string) => ko ? a : b;
  const month = filters.month || filters.day.slice(0,7) || months[0] || filters.applied.to.slice(0,7)
    || filters.applied.from.slice(0,7) || koreaDate.format(new Date()).slice(0,7);
  const [year, number] = month.split("-").map(Number);
  const first = new Date(month + "-01T00:00:00Z");
  const title = ko ? `${year}년 ${number}월` : new Intl.DateTimeFormat("en", {
    month: "long", year: "numeric", timeZone: "UTC",
  }).format(first);
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const days = Array.from({ length: count }, () => [] as string[]);
  const rows = records.filter(row => recordMonth(row) === month && (filters.side === "all" || filters.side === row.type));
  const [expanded, setExpanded] = useState(false);
  const period = records.filter(row => filters.day ? recordDate(row) === filters.day
    : !filters.month || recordMonth(row) === filters.month);
  for (const row of rows) {
    const type = row.type === "buy" || row.type === "sell" ? row.type : "other";
    days[Number(recordDate(row).slice(8)) - 1].push(type);
  }
  const dot = (type: string, index = 0) => <i className={styles.dot} key={index} aria-hidden data-kind={type}/>;
  return <section hidden={hidden} className={journalStyles.summary} aria-label={t("거래 요약", "Trade summary")}>
    <div className={journalStyles.scope}>
      <Field presentation="bare">
          {filters.day ? filters.day.replaceAll("-", ".") : filters.month ? title : t("전체 기간", "All dates")}
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden><path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round"/></svg>
          <Select presentation="bare" id="record-month" aria-label={t("기록한 달", "Record month")} value={filters.month}
            onChange={event => filters.setMonth(event.currentTarget.value)}>
            <option value="">{t("모든 달", "All months")}</option>
            {months.map(value => <option key={value} value={value}>{value}</option>)}
          </Select>
      </Field>
      <Button variant="bare" type="button" aria-expanded={expanded} aria-controls="ledger-calendar" onClick={()=>setExpanded(value=>!value)}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" aria-hidden>
          <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h1m3 0h1"/>
        </svg>{expanded ? t("달력 접기","Hide calendar") : t("달력","Calendar")}
      </Button>
    </div>
    <div hidden={!expanded} id="ledger-calendar" className={journalStyles.dates}>
    {!filters.month && <div>{title}</div>}
    <div className={styles.calendarGrid}>
      {(ko ? [..."일월화수목금토"] : ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]).map(name => <small key={name}>{name}</small>)}
      {Array.from({ length: first.getUTCDay() }, (_, index) => <span key={index}/>)}
      {days.map((hits, index) => {
        const day = index + 1;
        const date = month + "-" + String(day).padStart(2, "0");
        const active = filters.day === date;
        const dots = hits.length > 3 ? [...new Set(hits)] : hits;
        return <Button type="button" variant="bare" key={date} disabled={!hits.length} aria-pressed={active}
          aria-label={t(`${number}월 ${day}일 거래 ${hits.length}건`, `${date} · ${hits.length} records`)}
          onClick={() => filters.setDay(active ? "" : date)}>
          {day}<span>{dots.map(dot)}</span>
        </Button>;
      })}
    </div>
    </div>
    <JournalTotals rows={period} limited={limited} locale={locale}/>
  </section>;
}

function RecordFilters({ filters, journal, records, locale, firstPage, reset, ready = true, limited = false }: {
  filters: ReturnType<typeof useRecordFilters>; journal: boolean; records: NativeLedgerRecord[];
  locale: "ko" | "en"; firstPage: () => void; reset: () => void; ready?: boolean; limited?: boolean;
}) {
  const t = (ko: string, en: string) => locale === "ko" ? ko : en;
  const tension = useV42() && journal;
  const { draft, applied, pending, error, setError, month, day, side, assetId } = filters;
  const [finding, setFinding] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchPanel = useRef<HTMLDetailsElement>(null);
  function toggleSearch() {
    setFinding(!finding);
    requestAnimationFrame(() => {
      const target = finding ? searchButton.current : searchPanel.current?.querySelector("input");
      if (!target) return;
      target.scrollIntoView({ block: finding ? "nearest" : "center", behavior: "instant" });
      target.focus({preventScroll: true});
    });
  }
  function recent(event: React.MouseEvent<HTMLButtonElement>) {
    if (day) { filters.setDay(""); return; }
    const target = event.currentTarget.closest("[data-mobile-journal]")?.querySelector<HTMLElement>("li summary, [data-tx-empty] h3");
    if (!target) return;
    if (target.tagName === "H3") target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"center"});
  }
  // The API applies dates and text before pagination. Side, month and a linked
  // holding narrow the current page without issuing another account read.
  const scoped = tension && assetId ? records.filter(row => row.assetId === assetId) : records;
  const months = [...new Set([...scoped.map(recordMonth), month, day.slice(0,7)].filter(Boolean))].sort().reverse();
  const asset = assetId && records.find(record => record.assetId === assetId);
  const range = applied.from || applied.to
    ? [applied.from || t("처음","First"), applied.to || t("최근","Latest")].join(" ~ ") : "";
  const labels = { all:t("전체","All"), buy:t("매수","Buy"), sell:t("매도","Sell") };
  const conditions = [assetId && (asset && (asset.assetName || asset.ticker) || t("선택한 종목","Selected holding")),
    applied.q, range, !tension && (day || month), !tension && side !== "all" && labels[side]].filter(Boolean);
  const fieldProps = (name: keyof Search) => ({
    name, value: draft[name], "aria-invalid": error?.field === name || undefined,
    "aria-describedby": error?.field === name ? "record-search-error" : undefined,
    onChange(event: React.ChangeEvent<HTMLInputElement>) {
      const value = event.currentTarget.value;
      filters.setDraft(current => ({...current, [name]:value}));
      setError(null);
    },
  });
  return <>
    {tension && ready && <RecordCalendar hidden={finding} records={scoped} filters={filters} months={months} locale={locale} limited={limited}/>}
    {journal && <div className={styles.journal} data-record-bar={tension || undefined} ref={tension ? trackMobileListBar : undefined}><aside>
      <div role="group" className={styles.filters} aria-label={t("거래 종류","Transaction type")}>
        {(["all","buy","sell"] as const).map(type => <Button variant="bare" key={type} type="button"
          aria-pressed={side === type} onClick={() => filters.setSide(type)}>{labels[type]}</Button>)}
      </div>
      {tension ? <>
        <Button type="button" variant="bare" className={styles.recent} disabled={!ready} onClick={recent}
          aria-label={day ? t("날짜 해제","Clear day") : t("최근 거래 목록으로 이동","Go to recent records")}>
          {day ? <>{day.slice(5).replace("-", ".")}<X size={14} aria-hidden/></> : t("최근 거래", "Recent")}
        </Button>
        <Button type="button" variant="bare" ref={searchButton} className={styles.find}
          aria-label={finding ? t("검색 닫기", "Close search") : t("날짜·종목으로 기록 찾기", "Search by date or holding")} aria-expanded={finding} onClick={toggleSearch}>
          {finding ? <X size={18} aria-hidden/> : <SearchIcon size={18} aria-hidden/>}
        </Button>
      </> : months.length > 0 && <div className={styles.monthFilter}>
        <Field htmlFor="record-month">{t("기록한 달","Record month")}</Field>
        <Select id="record-month" value={month} onChange={event => filters.setMonth(event.target.value)}>
          {["", ...months].map(value => <option key={value} value={value}>{value || t("모든 달","All months")}</option>)}
        </Select>
      </div>}
    </aside></div>}
    <details data-tx-filter="" className={styles.search} ref={searchPanel} open={tension ? finding : undefined}
      onKeyDown={event => {
        if (tension && finding && event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          toggleSearch();
        }
      }}>
      <summary>{t("날짜·종목으로 기록 찾기","Search by date or holding")}{(pending || error) && t(" · 변경 중 · 미적용"," · Unapplied")}</summary>
      <Form noValidate onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        function reject(field: keyof Search, message: string) {
          setError({field, message});
          const input = form.elements.namedItem(field);
          if (input instanceof HTMLInputElement) input.focus();
        }
        for (const name of ["from","to"] as const) {
          const input = form.elements.namedItem(name) as HTMLInputElement;
          const value = draft[name];
          if (input.validity.badInput || (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))
            || new Date(value).toISOString().slice(0,10) !== value))) {
            return reject(name, t("날짜를 확인해 주세요.","Check this date."));
          }
        }
        if (draft.from && draft.to && draft.from > draft.to) {
          return reject("to", t("종료일은 시작일과 같거나 더 늦어야 해요.","End date must be on or after the start date."));
        }
        const q = draft.q.trim();
        if (q.length > 100 || Array.from(q).some(char => char.charCodeAt(0) < 32)) {
          return reject("q", t("종목명이나 티커를 확인해 주세요.","Check the holding name or ticker."));
        }
        setError(null);
        if (tension && finding) toggleSearch();
        if (!pending) return;
        const next = {...draft, q};
        filters.setDraft(next); filters.setApplied(next); filters.setMonth("");
        if (q) filters.setAssetId(undefined);
        firstPage();
      }} onReset={reset}><div data-tx-fields="" className={styles.searchGrid}>
        <Field label={t("종목명·티커","Holding or ticker")}><Input {...fieldProps("q")} maxLength={100} type="search" /></Field>
        <Field label={t("시작일","From")}>{tension ? <span className="txDate"><Input {...fieldProps("from")} type="date" /><span aria-hidden="true">{draft.from?.replaceAll("-",".") || t("날짜 선택","Select date")}</span></span> : <Input {...fieldProps("from")} type="date" />}</Field>
        <Field label={t("종료일","To")}>{tension ? <span className="txDate"><Input {...fieldProps("to")} type="date" /><span aria-hidden="true">{draft.to?.replaceAll("-",".") || t("날짜 선택","Select date")}</span></span> : <Input {...fieldProps("to")} type="date" />}</Field>
        <div data-tx-buttons="" className={styles.filterActions}>
          <Button variant="secondary" type="submit">{t("조건 적용","Apply filters")}</Button>
          <Button variant="ghost" type="reset">{t("초기화","Reset")}</Button>
        </div>
        {(pending || error) && <p role="status">{t("변경한 조건은 아직 적용되지 않았어요.","Changed filters have not been applied.")}</p>}
        {error && <p role="alert" id="record-search-error">{error.message}</p>}
      </div></Form>
    </details>
    {conditions.length > 0 && <div data-tx-applied="" className={styles.applied}>
      <p>{t("적용 중","Applied")} · {conditions.join(" · ")}</p>
      <Button type="button" variant="ghost" size="sm" onClick={() => {reset(); if (finding) toggleSearch();}}>{t("조건 모두 해제","Clear all filters")}</Button>
    </div>}
  </>;
}

function JournalHeading({locale,count,action}:{locale:"ko"|"en";count?:number;action:React.ReactNode}) {
  return <header className={styles.mobileHeading}><h2>{locale==="ko" ? "매수·매도" : "Trades"}
    {count!==undefined && <small>{count}{locale==="ko" ? "건" : " records"}</small>}</h2>{action}</header>;
}

export function FixtureRecordJournal() {
  const tension = useV42();
  const { locale,t } = useI18n();
  const filters = useRecordFilters();
  const open = useMobileTradeEntry();
  const action = (icon:boolean) => open ? <Button variant="bare" type="button" className={icon ? styles.add : styles.emptyAction} aria-label={t("매수·매도 기록","Record a trade")} onClick={event=>open(event.currentTarget)}>{icon ? <Plus size={20} aria-hidden="true"/> : t("매수·매도 기록","Record a trade")}</Button> : null;
  return <section id="native-records" tabIndex={-1} className={styles.section} data-mobile-journal aria-label={t("예시 거래 기록","Example transaction journal")}>
    {!tension && <JournalHeading locale={locale} count={0} action={action(true)}/>}
    {!tension && <p className={styles.exampleSource}>{t("예시 화면 · 실제 계좌와 연결되지 않아요","Example journal · no account is linked")}</p>}
    <RecordFilters filters={filters} journal records={[]} locale={locale} firstPage={()=>{}} reset={filters.reset}/>
    <RecordJournal example={tension} locale={locale} records={[]} createAction={action(false)} limited={false} reset={filters.searching || filters.side !== "all" ? filters.reset : undefined}/>
  </section>;
}

function JournalEntryLink({ href, accountId, assetId, side, label }: {href:string;accountId:string;assetId?:string;side:Side;label:string}) {
  const open = useMobileTradeEntry();
  return <a href={href} aria-haspopup={open ? "dialog" : undefined} onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (open) {
      event.preventDefault();
      open(event.currentTarget, {accountId,assetId,action:side === "sell" ? "sell" : "buy"});
    } else {
      const form = document.getElementById(href.slice(1));
      if (!form) return;
      event.preventDefault();
      form.focus({preventScroll:true});
      form.scrollIntoView({block:"start"});
    }
  }}>{label}</a>;
}

function JournalCreateAction({ icon, label, accountId, assetId, side, entryHref, canWrite }: {
  icon:boolean;label:string;accountId:string;assetId?:string;side:Side;entryHref?:string;canWrite:boolean;
}) {
  const open = useMobileTradeEntry();
  const content = icon ? <Plus size={20} aria-hidden="true"/> : label;
  const className = icon ? styles.add : styles.emptyAction;
  if (open && canWrite) return <Button variant="bare" type="button" className={className} aria-label={label} onClick={e=>open(e.currentTarget,{accountId,assetId,action:side === "sell" ? "sell" : "buy"})}>{content}</Button>;
  return entryHref ? <a href={entryHref} className={className} aria-label={label}>{content}</a> : null;
}

export function NativeRecordItem({ record, locale, journal = false, compact = false, onEdit, editingDisabled, gramAssetIds }: {
  onEdit?: EditRecord; editingDisabled?: boolean; record: NativeLedgerRecord; locale: "ko" | "en";
  journal?: boolean; compact?: boolean; gramAssetIds?: ReadonlySet<string>;
}) {
  const t = (ko: string, en: string) => locale === "en" ? en : ko;
  const quantityUnit = record.assetId && gramAssetIds?.has(record.assetId) ? "g" : t("주", "shares");
  const stamp = record.reportedDate ?? new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ko-KR", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(record.at));
  const editable = !!record.income || record.type==="buy" || record.type==="sell";
  const typeLabel = record.income?.kind === "distribution" ? t("분배금", "Distribution") : record.income?.kind === "tax"
    ? t("별도 세금","Separate tax") : record.income?.kind==="fee" ? t("별도 수수료","Separate fee") : nativeRecordTypeLabel(record.type, locale);
  const fx = record.reportedFxRate ?? record.fractionalOrder?.reportedFxRate;
  const realized = (value: string | null | undefined, sign = false) => value == null ? t("미산출", "Unavailable")
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 0, signDisplay: sign ? "exceptZero" : "auto" }).format(value as `${number}`) + " KRW";
  const action = (intent?: "void") => {
    if (!onEdit || !editable) return null;
    const label = intent === "void" ? t("기록 삭제","Delete record") : t("기록 수정", "Edit record");
    return <Button type="button" variant="secondary" size="sm" data-record-edit={intent ? undefined : record.id} className={!intent && journal && !compact ? styles.editButton : undefined} disabled={editingDisabled}
      aria-label={[record.assetName || record.ticker, stamp, typeLabel, label].filter(Boolean).join(" ")} onClick={event => onEdit(record.id, record.accountId,false,intent,event.currentTarget,record.income ? record : undefined)}>{intent ? label : t("수정","Edit")}</Button>;
  };
  const evidence = <>
    <div className={styles.identity}><time dateTime={record.reportedDate ?? record.at}>{stamp} · {t(record.reportedDate ? "날짜만 확인" : "한국시간", record.reportedDate ? "Date only" : "Korea time")}</time>
      <div><strong>{typeLabel}{record.direction ? ` · ${t(record.direction === "in" ? "받음" : "보냄", record.direction === "in" ? "Incoming" : "Outgoing")}` : ""}</strong>
        {(record.assetName || record.ticker) && <span>{record.assetName ?? record.ticker}{record.assetName && record.ticker && (!journal || record.assetName !== record.ticker) ? ` · ${record.ticker}` : ""}</span>}</div></div>
    <div className={styles.values}>
      {record.quantity && <strong>{nativeRecordNumber(record.quantity)} {quantityUnit}</strong>}
      {record.unitPrice && <span>{t("체결 단가", "Execution price")} {nativeRecordNumber(record.unitPrice.amount)} {record.unitPrice.currency}</span>}
      {record.amounts.map((amount, index) => <span key={`${amount.kind}:${index}`}>{record.income && record.type==="dividend" ? t("세후 수령액", "Net received") : record.fractionalOrder && amount.kind === "execution" ? t("계산한 체결금액", "Calculated consideration") : nativeRecordAmountLabel(amount.kind, locale)} <strong>{nativeRecordNumber(amount.amount, record.fractionalOrder && amount.currency === "USD" ? 2 : 0)} {amount.currency}</strong></span>)}
      {record.income && record.type==="dividend" && <span>{t("원천징수", "Withholding")} <strong>{record.income.withholding === undefined ? t("미확인","Unknown") : nativeRecordNumber(record.income.withholding) + " " + record.amounts[0].currency}</strong></span>}
      {record.income?.gross && <span>{t("세전 지급액","Gross payment")} <strong>{record.income.gross} {record.amounts[0].currency}</strong></span>}
      {record.income?.otherDeduction && <span>{t("기타 공제","Other deductions")} <strong>{record.income.otherDeduction} {record.amounts[0].currency}</strong></span>}
      {record.income?.actualKrw && <span>{t("확인 원화 금액","Confirmed KRW")} <strong>{nativeRecordNumber(record.income.actualKrw)} KRW</strong></span>}
      {record.income?.reportedFxRate && <span>{t("증빙 환율","Reported FX")} <strong>{record.income.reportedFxRate} KRW/USD</strong></span>}
      {record.income?.reinvestmentId && <span>{t("재투자 매수 참조","Reinvestment reference")}</span>}
      {record.income?.source==="photo" && <span>{t("사진 확인","Photo reviewed")}</span>}
      {record.fractionalOrder && <span>{t("원화 주문금액", "KRW order amount")} <strong>{nativeRecordNumber(record.fractionalOrder.amountKrw)} KRW</strong></span>}
      {fx && <span>{t("실제 적용환율", "Reported exchange rate")} <strong>{nativeRecordNumber(fx)} KRW/USD</strong></span>}
      {record.executionSource && record.executionSource !== "krw" && record.executionSource !== "legacy_gross" &&
        <span>{t("원화 체결대금 · 비용 제외", "Gross execution in KRW")}
          {record.executionSource === "daily_reference" && t(" (저장 기준환율로 추정)", " (estimated at reference FX)")}
          {record.executionSource === "reported_fx" && t(" (적용환율 환산)", " (reported FX)")}
          {" "}<strong>{record.grossKrw ? nativeRecordNumber(record.grossKrw) + " KRW" : t("미산출","Unavailable")}</strong></span>}
      {record.legacyFxConflict && <span>{t("기존 적용환율과 정산 기준금액이 달라요. 원본을 확인해 주세요.", "The recorded FX and settlement disagree. Check the original statement.")}</span>}
      {record.netSettlementKrw && <span>{record.type === "buy" ? t("실제 순출금액", "Net debit") : t("실제 순입금액", "Net credit")} <strong>{nativeRecordNumber(record.netSettlementKrw)} KRW</strong></span>}
      {record.type === "sell" && <>
        <span>{record.costEstimated ? t("매도분 추정 원가", "Estimated disposed cost") : t("매도분 취득원가", "Disposed cost basis")} <strong>{realized(record.disposedCostKrw)}</strong></span>
        <span>{record.costEstimated || record.executionSource === "daily_reference" ? t("추정 실현손익 · 비용 제외", "Estimated gain/loss before costs") : t("매도 실현손익 · 비용 제외", "Realized gain/loss before costs")} <strong>{realized(record.realizedPnlKrw, true)}</strong></span>
      </>}
      {record.ratio && <span>{t("수량 비율", "Quantity ratio")} {record.ratio.n}:{record.ratio.d}</span>}
      {record.costLotCount != null && <span>{t(`매입 근거 ${record.costLotCount}건`, `${record.costLotCount} acquisition cost entries`)}</span>}
    </div>
    {record.memo && <p className={styles.memo}>{record.memo}</p>}
    {onEdit && editable && <div className={styles.recordActions}>
      {(!journal || compact) && action()}{action("void")}
    </div>}
  </>;
  if (!journal) return <li className={styles.record}>{evidence}</li>;
  const time = record.income ? typeLabel : record.reportedDate ? t("날짜만 확인", "Date only") : new Intl.DateTimeFormat(locale, {
    timeZone:"Asia/Seoul", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
  }).format(new Date(record.at));
  const amounts = record.amounts.filter(({kind}) => ["execution", "amount", "debit", "credit"].includes(kind));
  const settlement = record.amounts.find(({kind}) => kind === "settlement");
  const amountLabel = amounts.map(({amount, currency}) => {
    const digits = currency === "USD" ? 2 : 0;
    const rounded = new Intl.NumberFormat(locale, { minimumFractionDigits:record.fractionalOrder ? digits : 0, maximumFractionDigits:digits }).format(amount as `${number}`);
    const approximate = /[1-9]/.test(amount.split(".")[1]?.slice(digits) ?? "");
    const unit = compact && currency === "KRW" && locale === "ko" ? "원" : " " + currency;
    return `${approximate ? "≈" : ""}${rounded}${unit}`;
  });
  const value = <>
    {amountLabel.length > 0 && <strong>{amountLabel.map((label,index)=><span key={index}>{index > 0 && <span>→ </span>}{label}</span>)}</strong>}
    {settlement && !amountLabel.length && <span className={styles.recordedAmount}>{t("정산 기준금액","Settlement before costs")} {nativeRecordNumber(settlement.amount)} {settlement.currency}</span>}
  </>;
  const date = recordDate(record);
  return <li className={styles.journalRow} data-editable={!!onEdit && editable || undefined}><details>
    {compact ? <summary className={journalStyles.line} data-kind={record.type}>
      <i aria-hidden><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
        <path d={record.type === "buy" ? "M5 19 19 5H7m12 0v12" : record.type === "sell" ? "M5 5 19 19H7m12 0V7" : "M4 12h16"}/>
      </svg></i>
      <span>
        <em>{typeLabel}</em>{record.assetName && /^\d{6}$/.test(record.ticker ?? "") ? record.assetName : record.ticker || record.assetName}
        <small className={journalStyles.facts}>
          <time dateTime={record.reportedDate ?? record.at} aria-label={stamp}>{date.slice(5).replace("-", ".")}{!record.income && " · " + time}</time>
          {record.quantity && <span> · {nativeRecordNumber(record.quantity) + t("", " ") + quantityUnit}</span>}
          {record.unitPrice && <span> · {nativeRecordNumber(record.unitPrice.amount) + (record.unitPrice.currency === "KRW" ? t("원"," KRW") : " USD")}</span>}
          {record.direction && " · " + (record.direction === "in" ? t("받음", "Incoming") : t("보냄", "Outgoing"))}
          {record.fractionalOrder && <span className={styles.fractionalBadge}>{t("소수점", "Fractional")}</span>}
          {record.settlementUnconfirmed && <span>{t(" · 정산 미확인", " · Settlement unconfirmed")}</span>}
        </small>
        {record.memo && <small className={styles.memoPreview}>{record.memo}</small>}
      </span>
      <span>{value}</span>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden><path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.15"/></svg>
    </summary> : <summary>
      {(record.type === "buy" || record.type === "sell") && <span aria-hidden="true" className={styles.side} data-side={record.type}>{typeLabel}</span>}
      <span><strong>{record.assetName || record.ticker || typeLabel}</strong>
        <small>{[record.reportedDate ?? koreaDate.format(new Date(record.at)), time, record.direction ? t(record.direction === "in" ? "받음" : "보냄",record.direction === "in" ? "Incoming" : "Outgoing") : null].filter(Boolean).join(" · ")}{record.fractionalOrder && <span className={styles.fractionalBadge}>{t("소수점", "Fractional")}</span>}</small>
        {record.memo && <small className={styles.memoPreview}>{record.memo}</small>}
      </span>
      <span className={styles.journalAmount}>
        {value}
        {record.quantity && <small>{nativeRecordNumber(record.quantity)} {quantityUnit}</small>}
      </span>
    </summary>}
    <div className={styles.record}>{evidence}</div>
  </details>{!compact && action()}</li>;
}

function RecordJournal({records,locale,limited,createAction,onEdit,editingDisabled,reset,example,gramAssetIds}:{
  example?:boolean;createAction:React.ReactNode;onEdit?:EditRecord;editingDisabled?:boolean;
  records:NativeLedgerRecord[];locale:"ko"|"en";limited:boolean;reset?:()=>void;gramAssetIds?:ReadonlySet<string>;
}) {
  const t = (ko:string,en:string) => locale === "ko" ? ko : en;
  const compact = useV42();
  const groups=new Map<string,NativeLedgerRecord[]>();
  for(const record of records) {
    const group = recordMonth(record);
    const entries=groups.get(group) ?? [];
    entries.push(record);groups.set(group,entries);
  }
  const months = [...groups.keys()].sort().reverse();
  const monthLabel = (month: string) => t(month.slice(0,4)+"년 "+Number(month.slice(5))+"월", month);
  function jump(id: string) {
    const target = document.getElementById(id);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"start", behavior:"instant"});
  }
  function monthMove(month: string | undefined, Icon: typeof ChevronUp) {
    if (!month) return null;
    return <Button variant="bare" type="button"
      aria-label={t(monthLabel(month)+" 기록으로 이동","Go to "+month+" records")}
      onClick={()=>jump("record-month-"+month)}><Icon size={18} aria-hidden="true"/></Button>;
  }
  return <div className={styles.journal}>
    <div className={styles.days}>{months.map((group,index)=><section key={group}>
      <div className={styles.monthHeading}>
        <h3 id={"record-month-"+group} tabIndex={-1}><time dateTime={group}>{monthLabel(group)}</time> <small>{groups.get(group)!.length}{t("건"," records")}</small></h3>
        {!compact && months.length > 1 && <div className={styles.monthMoves}>
          {monthMove(months[index-1], ChevronUp)}
          {monthMove(months[index+1], ChevronDown)}
        </div>}
      </div>
      <ol className={styles.list}>{groups.get(group)!.map(record=><NativeRecordItem key={record.id} record={record}
        journal compact={compact} locale={locale} gramAssetIds={gramAssetIds} onEdit={onEdit} editingDisabled={editingDisabled}/>)}</ol>
    </section>)}{groups.size===0&&<div data-tx-empty="" className={styles.journalEmpty}>
      <svg className={styles.emptyStone} viewBox="0 0 90 80" fill="currentColor" aria-hidden="true">
        <path d="M13 49C16 31 29 22 47 23C68 23 80 34 79 49C78 65 62 69 43 67C24 65 10 61 13 49Z" opacity=".22"/>
        <path d="M26 23C29 11 39 6 49 9C60 10 68 18 64 27C60 35 43 37 31 32C26 30 24 27 26 23Z" opacity=".65"/>
      </svg>
      <h3 role="status">{example && !reset ? t("기록된 거래가 없어요","No trades yet") : !reset ? t("첫 거래를 남겨보세요","Record your first trade") : limited ? t("이 페이지에 일치하는 기록이 없어요","No matches on this page") : t("이 조건의 기록이 없어요","No matching records")}</h3>
      <p>{limited ? t("다른 페이지도 확인해 주세요.","Check other pages too.") : example && !reset ? t("예시 공간은 실제 계좌와 연결되지 않아요.","The example is not linked to an account.") : !reset ? t("매수와 매도를 날짜별로 모아볼 수 있어요.","See your trades by date.") : t("선택한 기간이나 거래 종류를 바꾸면 다시 볼 수 있어요.", "Change the date range or transaction type to see more records.")}</p>
      {reset ? <Button variant="bare" type="button" className={styles.emptyAction}
        onClick={reset}>{t("필터 초기화", "Reset filters")}</Button> : createAction}
    </div>}</div>
    {records.length > 8 && <Button className={styles.backToFilters} variant="bare" type="button"
      onClick={()=>jump("native-records")}><><ArrowUp size={16} aria-hidden="true"/>{t("기록 필터로 돌아가기","Back to filters")}</></Button>}
  </div>;
}
