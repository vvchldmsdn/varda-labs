"use client";

import { useEffect, useState } from "react";
import { Button, Field, Form, Input, Select, SectionTitle, Status } from "@/components/cairn-ui";
import { nativeRecordAmountLabel, nativeRecordNumber, nativeRecordTypeLabel, type NativeLedgerRecord, type NativeLedgerRecordsRead } from "@/lib/native-ledger-records";
import { Plus } from "lucide-react";
import { useI18n } from "./i18n/locale-provider";
import { useMobileTradeEntry } from "./cairn-v2/mobile-trade-entry-context";
import styles from "./native-ledger-records.module.css";

type ReadyRecords = Extract<NativeLedgerRecordsRead, { state: "ready" }>;
type ReadState = { key: string; result: ReadyRecords | null; error: boolean; changed?: boolean };

type EditRecord = (id: string, accountId: string, retainDraft?: boolean, intent?: "void" | "settlement") => void;
export function NativeLedgerRecords({ accountId, sessionKey, refreshKey = "", locale = "ko", journal = false, entryHref, initialAssetId, onEdit, editingDisabled }: {
  accountId: string; sessionKey: string; journal?: boolean; initialAssetId?: string; refreshKey?: string | number; locale?: "ko" | "en"; entryHref?: string; onEdit?: EditRecord; editingDisabled?: boolean;
}) {
  const [retry, setRetry] = useState(0), [state, setState] = useState<ReadState | null>(null);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState<{ cursors: number[]; sequence?: number; refresh?: string | number }>({cursors:[]});
  const cursors = page.refresh === refreshKey ? page.cursors : [];
  const before = cursors.at(-1);
  const query = new URLSearchParams(filter);
  query.set("accountId", accountId);
  if (before !== undefined && page.sequence !== undefined) {
    query.set("before",String(before));
    query.set("sequence",String(page.sequence));
  }
  const url = "/api/portfolio/ledger/records?" + query.toString();
  const key = JSON.stringify([accountId, sessionKey, refreshKey, retry, url]);
  const visible = state?.key === key ? state : null;
  const t = (ko: string, en: string) => locale === "en" ? en : ko;
  useEffect(() => {
    // Account data mounts this section after navigation; complete the explicit link's anchor.
    if (window.location.hash === "#native-records") document.getElementById("native-records")?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    void (async () => {
      try {
        const response = await fetch(url, {
          cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        const result = await response.json();
        if (active && response.status === 409) { setState({key,result:null,error:true,changed:true}); return; }
        if (!response.ok || result.sessionKey !== sessionKey || result.state !== "ready" || result.account?.id !== accountId || !Array.isArray(result.records) || result.records.some((row: NativeLedgerRecord) => row.accountId !== accountId)) throw new Error("unavailable");
        if (active) setState({ key, result, error: false });
      } catch { if (active) setState({ key, result: null, error: true }); }
    })();
    return () => { active = false; controller.abort(); };
  }, [accountId, sessionKey, key, url]);

  const createAction = (icon: boolean) => <JournalCreateAction icon={icon} label={t("매수·매도 기록","Record a trade")} accountId={accountId} assetId={initialAssetId} entryHref={entryHref} canWrite={!!onEdit}/>;
  const refreshButton = <Button type="button" variant="ghost" size="sm" onClick={() => { setPage({cursors:[]});setRetry(value => value + 1); }} disabled={!visible}>{t("새로고침", "Refresh")}</Button>;
  return <section id="native-records" className={styles.section} data-mobile-journal={journal || undefined} aria-busy={!visible} aria-label={t("직접 기록한 거래", "Recorded transactions")}>
    {journal && <JournalHeading locale={locale} count={visible?.result?.records.length} limited={false} action={createAction(true)}/>}
    <header className={styles.header}><div><SectionTitle>{t("직접 기록한 거래", "Recorded transactions")}</SectionTitle>
      {visible?.result && <p>{visible.result.account.name} · {t(`${visible.result.records.length}건`, `${visible.result.records.length} records`)}
        {(visible.result.hasMore || cursors.length > 0) && t(` · ${cursors.length+1}페이지`, ` · Page ${cursors.length+1}`)}</p>}</div>
      {entryHref ? <div className={styles.headerActions}>
        <JournalEntryLink href={entryHref} accountId={accountId} assetId={initialAssetId} label={t("거래 기록하기", "Record a transaction")} />
        {refreshButton}
      </div> : refreshButton}</header>
    <details className={styles.search}><summary>{t("기간·종목 검색","Search by date or holding")}{filter && t(" · 적용 중"," · Filtered")}</summary>
      <Form onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget), next = new URLSearchParams();
        for (const name of ["from","to","q"]) { const value = String(values.get(name) ?? "").trim(); if (value) next.set(name,value); }
        setPage({cursors:[]});setFilter(next.toString());
      }} onReset={() => {setPage({cursors:[]});setFilter("");}}>
        <Field label={t("시작일","From")}><Input name="from" type="date" /></Field>
        <Field label={t("종료일","To")}><Input name="to" type="date" /></Field>
        <Field label={t("종목명·티커","Holding or ticker")}><Input name="q" maxLength={100} type="search" /></Field>
        <Button variant="secondary" type="submit">{t("검색","Search")}</Button>
        <Button variant="ghost" type="reset">{t("초기화","Reset")}</Button>
      </Form>
    </details>
    {!visible ? <div className={styles.recordLoading} role="status">
      <p>{t("기록을 불러오고 있어요…", "Loading records…")}</p>
      {journal && <div className={styles.loadingRows} aria-hidden="true"><span /><span /><span /></div>}
    </div> : visible.error ? <Status as="p" tone="warning" role="status">{visible.changed
      ? t("다른 창에서 기록이 바뀌었어요. 새로고침하면 첫 페이지부터 볼 수 있어요.", "Records changed. Refresh to start from page one.")
      : t("기록을 불러오지 못했어요. 다시 시도해 주세요.", "Records could not be loaded. Try again.")}</Status> : visible.result && <>
      {journal ? <RecordJournal key={JSON.stringify([accountId,initialAssetId])} records={visible.result.records} locale={locale} limited={visible.result.hasMore}
        initialAssetId={initialAssetId} createAction={createAction(false)} onEdit={onEdit} editingDisabled={editingDisabled} searching={!!filter}/> : visible.result.records.length===0 ? <p>{t("해당 조건의 거래가 없어요.", "No transactions found.")}</p> : <ol className={styles.list}>{visible.result.records.map(record => <NativeRecordItem key={record.id} record={record} locale={locale} onEdit={onEdit} editingDisabled={editingDisabled} />)}</ol>}
      {(cursors.length > 0 || visible.result.hasMore) && <div className={styles.pages}>
        <Button variant="secondary" type="button" disabled={!cursors.length} onClick={()=>setPage({...page,cursors:cursors.slice(0,-1)})}>{t("이전 페이지","Previous page")}</Button>
        <Button variant="secondary" type="button" disabled={!visible.result.hasMore} onClick={()=>{
          if (visible.result?.before !== undefined) setPage({cursors:[...cursors,visible.result.before],sequence:visible.result.sequence,refresh:refreshKey});
        }}>{t("다음 페이지","Next page")}</Button>
      </div>}
    </>}
  </section>;
}

function JournalHeading({locale,count,limited,action}:{locale:"ko"|"en";count?:number;limited?:boolean;action:React.ReactNode}) {
  return <header className={styles.mobileHeading}><div><p>{locale==="ko" ? "나의 투자 기록" : "My investment journal"}</p>
    <h1>{locale==="ko" ? "기록" : "Records"} {count!==undefined && <small>{limited && (locale==="ko" ? "최근 " : "Latest ")}{count}{locale==="ko" ? "건" : " records"}</small>}</h1></div>{action}</header>;
}

export function FixtureRecordJournal() {
  const { locale,t } = useI18n();
  const open = useMobileTradeEntry();
  const action = (icon:boolean) => open ? <Button variant="bare" type="button" className={icon ? styles.add : styles.emptyAction} aria-label={t("매수·매도 기록","Record a trade")} onClick={event=>open(event.currentTarget)}>{icon ? <Plus size={20} aria-hidden="true"/> : t("매수·매도 기록","Record a trade")}</Button> : null;
  return <section className={styles.section} data-mobile-journal aria-label={t("예시 거래 기록","Example transaction journal")}>
    <JournalHeading locale={locale} count={0} action={action(true)}/>
    <p className={styles.exampleSource}>{t("예시 화면 · 실제 계좌와 연결되지 않아요","Example journal · no account is linked")}</p>
    <RecordJournal locale={locale} records={[]} createAction={action(false)} limited={false}/>
  </section>;
}

function JournalEntryLink({ href, accountId, assetId, label }: {href:string;accountId:string;assetId?:string;label:string}) {
  const open = useMobileTradeEntry();
  return <a href={href} aria-haspopup={open ? "dialog" : undefined} onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (open) {
      event.preventDefault();
      open(event.currentTarget, {accountId,assetId,action:"buy"});
    } else {
      const form = document.getElementById(href.slice(1));
      if (!form) return;
      event.preventDefault();
      form.focus({preventScroll:true});
      form.scrollIntoView({block:"start"});
    }
  }}>{label}</a>;
}

function JournalCreateAction({ icon, label, accountId, assetId, entryHref, canWrite }: {
  icon:boolean;label:string;accountId:string;assetId?:string;entryHref?:string;canWrite:boolean;
}) {
  const open = useMobileTradeEntry();
  const content = icon ? <Plus size={20} aria-hidden="true"/> : label;
  const className = icon ? styles.add : styles.emptyAction;
  if (open && canWrite) return <Button variant="bare" type="button" className={className} aria-label={label} onClick={e=>open(e.currentTarget,{accountId,assetId,action:"buy"})}>{content}</Button>;
  return entryHref ? <a href={entryHref} className={className} aria-label={label}>{content}</a> : null;
}

export function NativeRecordItem({ record, locale, journal = false, onEdit, editingDisabled }: { onEdit?: EditRecord; editingDisabled?: boolean; record: NativeLedgerRecord; locale: "ko" | "en"; journal?: boolean }) {
  const t = (ko: string, en: string) => locale === "en" ? en : ko;
  const stamp = record.reportedDate ?? new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ko-KR", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(record.at));
  const typeLabel = nativeRecordTypeLabel(record.type, locale);
  const action = (intent?: "void" | "settlement") => {
    if (!onEdit || (record.type !== "buy" && record.type !== "sell")) return null;
    const label = intent === "void" ? t("기록 삭제","Delete record") : intent === "settlement" ? t("정산 보완","Add settlement") : t("기록 수정", "Edit record");
    return <Button type="button" variant="secondary" size="sm" className={!intent && journal ? styles.editButton : undefined} disabled={editingDisabled}
      aria-label={[record.assetName || record.ticker, typeLabel, label].filter(Boolean).join(" ")} onClick={() => onEdit(record.id, record.accountId,false,intent)}>{intent ? label : t("수정","Edit")}</Button>;
  };
  const evidence = <>
    <div className={styles.identity}><time dateTime={record.reportedDate ?? record.at}>{stamp} · {t(record.reportedDate ? "날짜만 확인" : "한국시간", record.reportedDate ? "Date only" : "Korea time")}</time>
      <div><strong>{nativeRecordTypeLabel(record.type, locale)}{record.direction ? ` · ${t(record.direction === "in" ? "받음" : "보냄", record.direction === "in" ? "Incoming" : "Outgoing")}` : ""}</strong>
        {(record.assetName || record.ticker) && <span>{record.assetName ?? record.ticker}{record.assetName && record.ticker && (!journal || record.assetName !== record.ticker) ? ` · ${record.ticker}` : ""}</span>}</div></div>
    <div className={styles.values}>
      {record.quantity && <strong>{nativeRecordNumber(record.quantity)} {t("주", "shares")}</strong>}
      {record.unitPrice && <span>{t("체결 단가", "Execution price")} {nativeRecordNumber(record.unitPrice.amount)} {record.unitPrice.currency}</span>}
      {record.amounts.map((amount, index) => <span key={`${amount.kind}:${index}`}>{record.fractionalOrder && amount.kind === "execution" ? t("계산한 체결금액", "Calculated consideration") : nativeRecordAmountLabel(amount.kind, locale)} <strong>{nativeRecordNumber(amount.amount, record.fractionalOrder && amount.currency === "USD" ? 2 : 0)} {amount.currency}</strong></span>)}
      {record.fractionalOrder && <span>{t("원화 주문금액", "KRW order amount")} <strong>{nativeRecordNumber(record.fractionalOrder.amountKrw)} KRW</strong></span>}
      {record.fractionalOrder?.reportedFxRate && <span>{t("실제 적용환율", "Reported exchange rate")} <strong>{nativeRecordNumber(record.fractionalOrder.reportedFxRate)} KRW/USD</strong></span>}
      {record.ratio && <span>{t("수량 비율", "Quantity ratio")} {record.ratio.n}:{record.ratio.d}</span>}
      {record.costLotCount !== null && <span>{t(`매입 근거 ${record.costLotCount}건`, `${record.costLotCount} acquisition cost entries`)}</span>}
      {record.settlementUnconfirmed && <span className={styles.note}>{t("현금 정산 미확인", "Cash settlement unconfirmed")}</span>}
    </div>
    {record.memo && <p className={styles.memo}>{record.memo}</p>}
    {onEdit && (record.type === "buy" || record.type === "sell") && <div className={styles.recordActions}>
      {!journal && action()}{record.settlementUnconfirmed && action("settlement")}{action("void")}
    </div>}
  </>;
  if (!journal) return <li className={styles.record}>{evidence}</li>;
  const time = record.reportedDate ? t("날짜만 확인", "Date only") : new Intl.DateTimeFormat(locale, {
    timeZone:"Asia/Seoul", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
  }).format(new Date(record.at));
  const amounts = record.amounts.filter(({kind}) => ["execution", "amount", "debit", "credit"].includes(kind));
  const settlement = record.amounts.find(({kind}) => kind === "settlement");
  const amountLabel = amounts.map(({amount, currency}) => {
    const digits = currency === "USD" ? 2 : 0;
    const rounded = new Intl.NumberFormat(locale, { minimumFractionDigits:record.fractionalOrder ? digits : 0, maximumFractionDigits:digits }).format(amount as `${number}`);
    const approximate = /[1-9]/.test(amount.split(".")[1]?.slice(digits) ?? "");
    return `${approximate ? "≈" : ""}${rounded} ${currency}`;
  });
  return <li className={styles.journalRow} data-editable={!!onEdit && (record.type === "buy" || record.type === "sell") || undefined}><details>
    <summary>
      {(record.type === "buy" || record.type === "sell") && <span aria-hidden="true" className={styles.side} data-side={record.type}>{typeLabel}</span>}
      <span><strong>{record.assetName || record.ticker || typeLabel}</strong>
        <small>{[record.reportedDate ?? koreaDate.format(new Date(record.at)), time, record.direction ? t(record.direction === "in" ? "받음" : "보냄",record.direction === "in" ? "Incoming" : "Outgoing") : null].filter(Boolean).join(" · ")}{record.fractionalOrder && <span className={styles.fractionalBadge}>{t("소수점", "Fractional")}</span>}</small>
      </span>
      <span className={styles.journalAmount}>
        {amountLabel.length > 0 && <strong>{amountLabel.map((label,index)=><span key={index}>{index > 0 && <span>→ </span>}{label}</span>)}</strong>}
        {settlement && <span className={styles.cashSummary}>{t("정산 기준금액","Settlement before costs")} {nativeRecordNumber(settlement.amount)} {settlement.currency}</span>}
        {record.quantity && <small>{nativeRecordNumber(record.quantity)} {t("주","shares")}</small>}
        {record.settlementUnconfirmed && <small>{t("현금 정산 미확인","Settlement pending")}</small>}
      </span>
    </summary>
    <div className={styles.record}>{evidence}</div>
  </details>{action()}</li>;
}

const koreaDate = new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"});

function RecordJournal({records,locale,limited,initialAssetId,createAction,onEdit,editingDisabled,searching}:{initialAssetId?:string;createAction:React.ReactNode;onEdit?:EditRecord;editingDisabled?:boolean;records:NativeLedgerRecord[];locale:"ko"|"en";limited:boolean;searching?:boolean}) {
  const [assetFilter,setAssetFilter]=useState(initialAssetId);
  const assetName=assetFilter && records.find(record=>record.assetId===assetFilter)?.assetName;
  const t = (ko:string,en:string) => locale === "ko" ? ko : en;
  const [requestedMonth,setMonth]=useState("");
  const [filter,setFilter]=useState<"all"|"buy"|"sell">("all");
  const dated=records.map(record=>({record,day:record.reportedDate ?? koreaDate.format(new Date(record.at))}));
  const months=Array.from(new Set(dated.map(({day})=>day.slice(0,7)))).sort().reverse();
  const month=months.includes(requestedMonth)?requestedMonth:"";
  const groups=new Map<string,NativeLedgerRecord[]>();
  for(const {record,day} of dated) {
    const group = day.slice(0,7);
    if((month && group!==month) || (filter!=="all" && filter!==record.type) || (assetFilter && assetFilter!==record.assetId)) continue;
    const entries=groups.get(group) ?? [];
    entries.push(record);groups.set(group,entries);
  }
  const hasFilter = !!month || !!assetFilter || filter !== "all";
  return <div className={styles.journal}>
    <aside>{months.length > 0 && <div className={styles.monthFilter}><Field htmlFor="record-month">{locale==="ko"?"기록한 달":"Record month"}</Field>
      <Select id="record-month" value={month} onChange={e=>setMonth(e.target.value)}><option value="">{locale==="ko"?"모든 달":"All months"}</option>{months.map(value=><option key={value}>{value}</option>)}</Select>
      </div>}<div role="group" className={styles.filters} aria-label={locale==="ko"?"거래 종류":"Transaction type"}>{(["all","buy","sell"] as const).map(type=><Button variant="bare" key={type} type="button" aria-pressed={filter===type} onClick={()=>setFilter(type)}>{{all:t("전체", "All"),buy:t("매수", "Buy"),sell:t("매도", "Sell")}[type]}</Button>)}</div>
    </aside>
    {assetFilter && <Button variant="bare" className={styles.removeFilter} type="button" onClick={()=>setAssetFilter(undefined)}>{assetName ?? t("선택한 종목","Selected holding")} · {t("필터 해제","Clear filter")} ×</Button>}
    <div className={styles.days}>{[...groups.keys()].sort().reverse().map(group=><section key={group}><h3><time dateTime={group}>{locale==="ko" ? group.slice(0,4)+"년 "+Number(group.slice(5))+"월" : group}</time> <small>{groups.get(group)!.length}{t("건"," records")}</small></h3>
      <ol className={styles.list}>{groups.get(group)!.map(record=><NativeRecordItem key={record.id} record={record} journal locale={locale} onEdit={onEdit} editingDisabled={editingDisabled}/>)}</ol>
    </section>)}{groups.size===0&&<div className={styles.journalEmpty}>
      <svg className={styles.emptyStone} viewBox="0 0 90 80" fill="currentColor" aria-hidden="true">
        <path d="M13 49C16 31 29 22 47 23C68 23 80 34 79 49C78 65 62 69 43 67C24 65 10 61 13 49Z" opacity=".22"/>
        <path d="M26 23C29 11 39 6 49 9C60 10 68 18 64 27C60 35 43 37 31 32C26 30 24 27 26 23Z" opacity=".65"/>
      </svg>
      <h3 role="status">{!hasFilter && !searching ? t("첫 거래를 남겨보세요","Record your first trade") : t("이 조건의 기록이 없어요","No matching records")}</h3>
      <p>{limited ? t("다음 페이지에서 더 이전 기록을 확인하세요.","See earlier records on the next page.") : !hasFilter && !searching ? t("매수와 매도를 날짜별로 모아볼 수 있어요.","See your trades by date.") : t("선택한 기간이나 거래 종류를 바꾸면 다시 볼 수 있어요.", "Change the date range or transaction type to see more records.")}</p>
      {hasFilter ? <Button variant="bare" type="button" className={styles.emptyAction}
        onClick={()=>{setMonth("");setFilter("all");setAssetFilter(undefined);}}>{t("필터 초기화", "Reset filters")}</Button> : createAction}
    </div>}</div>
  </div>;
}
