"use client";

import { useBackStep, type BackStepRef } from "./use-transient-back";
import { ChevronRight } from "lucide-react";
import { minimumExecutionKrw } from "@/lib/minimum-execution";
import { instrumentLabel } from "@/lib/instrument-display";
import { RecoveryNotice } from '@/components/recovery/recovery-notice';
import { RecoveryJourneyLink } from '@/components/recovery/recovery-return';
import { contributionJourneyHref, type ContributionJourney } from '@/lib/contribution-journey';
import { betaHref } from '@/lib/cairn-v2/navigation';
import { Button as CairnButton, Field as CairnField, Form as CairnForm, FormActions as CairnFormActions, Input, Status as CairnStatus, InfoDisclosure } from "@/components/cairn-ui";

import { useV42 } from "./v42/mobile";
import { InvestmentInputs } from "./v42/investment-inputs";
import { ContributionOrderOptions } from "./contribution-order-options";
import { useContributionOrderPlan } from "./contribution-order-context";
import { validContributionOrderRule, type ContributionOrderSettings } from "@/lib/cairn-v2/contribution-order-plan";
import {parseSaleExclusionKeys} from "@/lib/additional-contribution-sale-exclusions";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { PlannedTrades } from "@/components/additional-contribution/planned-trades";
import { parseContributionInput, parseMinimumBuyPct, wonFromManwon } from "@/lib/cairn-v2/planning-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import { requestKey, type BetaView } from "@/lib/cairn-v2/read-contract";
import { useBetaContext } from "./use-beta-context";
import { useBetaExistingCrudAvailable } from './beta-provider';
import { ContributionOrderPreview } from "./contribution-order-preview";
import { ContributionFundingBar } from "./contribution-funding-bar";
import { createPortal } from "react-dom";
import { MobileInvestmentSummary } from "./v38-investment-summary";
import mobile from "./v38-investment-sheet.module.css";
import { ContributionRuleReceipt } from "./contribution-rule-receipt";
import { useV16InvestmentDraft } from "./v16-investment-draft";
import styles from "./beta.module.css";

import {AdditionalContributionAllocationTable} from "./reused/allocation-list";
import {MoneyInput} from "./reused/money-input";
import presentation from "./reused/contribution.module.css";

const krw = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 0 });
export { driftNumber, targetMessage } from "@/lib/cairn-v2/target-presentation";
import { driftNumber, targetMessage } from "@/lib/cairn-v2/target-presentation";
export { ContributionHome } from "./home-contribution";

export function TargetDetail({view}: {view: BetaView}) {
  const target = view.domain?.planning?.targets;
  const available = useBetaExistingCrudAvailable();
  return <div className={styles.planningDetail} data-target-state={target?.state ?? view.domain?.state}>
    {target?.state !== "ready" && <CairnStatus as="p" role="status" className={styles.muted}>{targetMessage(view)}</CairnStatus>}
    {target && target.state !== 'ready' && <RecoveryNotice beta allowResolve={available && Boolean(view.domain)} scope={target.provenance?.scopeKey} kind={target.state === 'missing' ? 'targets' : target.state === 'partial' ? 'market' : 'retry'} />}
    {target?.provenance && <InfoDisclosure summary="목표 기준"><p className={styles.muted}>{target.state === "ready" ? "승인 목표" : "목표 정책 조회 근거"} · revision {target.provenance.approvalRevision ?? "없음"} · 적용일 {target.provenance.effectiveServiceDate ?? "없음"} · 평가 기준일 {target.provenance.serviceDate}</p></InfoDisclosure>}
    {target?.maxDrift && <p className={styles.detailNumber}>{driftNumber(target.maxDrift.driftPct)}<small>%p</small></p>}
    <p className={styles.muted}>현재 비중과 목표의 차이 · %p</p>
    {target?.state === "ready" && target.rows.length > 0 && <div className={styles.planningTableViewport}><table className={styles.planningTable}><caption>승인 목표와 비교 가능한 현재 비중</caption><thead><tr><th>종목 · 계좌</th><th>현재</th><th>승인 목표</th><th>편차</th></tr></thead><tbody>{target.rows.map(row => <tr key={row.key}><th>{instrumentLabel(row)}<small>{instrumentLabel(row)} · {row.account} · {row.currency}{row.plannedOnly ? " · 미보유 계획" : ""}</small></th><td>{row.currentWeightPct.toFixed(2)}%</td><td>{row.effectiveTargetPct?.toFixed(2) ?? "—"}%</td><td>{driftNumber(row.driftPct, 2)}%p</td></tr>)}</tbody></table></div>}
  </div>;
}
export function ContributionDetail({view, context, onEdit, onCalculate, v16 = false, initialSettings = false, investmentAmount, mobileSheet}: {mobileSheet?: {footer:HTMLElement|null; calculateOnOpen?:boolean; backStepRef?:BackStepRef}; view: BetaView; context: BetaContext; v16?: boolean; initialSettings?: boolean; investmentAmount?: string; onEdit?: (dirty: boolean) => void; onCalculate?: (amount: string, keys?: string[], minBuyPct?: string, pnl?: string) => void}) {
  const inputId = useId();
  const tension=useV42() && !!mobileSheet;
  const { locale, t } = useI18n();
  const available = useBetaExistingCrudAvailable();
  const [, setContext] = useBetaContext(context);
  const submitted = typeof context.cashAmountKrw === "string" ? context.cashAmountKrw : "";
  const submittedFloor = typeof context.minBuyPct === "string" ? context.minBuyPct : "";
  const committedSale = parseSaleExclusionKeys(context.excludeSell);
  const committedKeys = committedSale.ok ? committedSale.keys : [];
  // A single URL parameter returns as a string, while the picker submits a list.
  const queryKey = requestKey(committedSale.ok
    ? { ...context, excludeSell: committedKeys.length ? committedKeys : undefined }
    : context);
  const homeDraft = useV16InvestmentDraft();
  const shared = v16 ? homeDraft : null;
  const terms = mobileSheet && shared?.terms?.key === queryKey ? shared.terms : null;
  const [draft, setDraft] = useState({ key: queryKey, amount: submitted, keys: terms?.keys ?? committedKeys, floor: terms?.floor ?? submittedFloor });
  const [requestedAmount, setRequestedAmount] = useState(investmentAmount);
  const [editorKey, setEditorKey] = useState<string | null>(initialSettings ? queryKey : null);
  const editableAmount = shared ? (shared.won ?? "") : draft.key === queryKey ? draft.amount : submitted;
  const amount = v16 && requestedAmount !== undefined && editorKey === null ? requestedAmount : editableAmount;
  const excludedSales = draft.key === queryKey ? draft.keys : committedKeys;
  const floor = draft.key === queryKey ? draft.floor : submittedFloor;
  const read = view.domain?.planning?.contribution;
  const {settings, setSettings, orderResult} = useContributionOrderPlan(read?.orderBasis);
  const [orderDraft, setOrderDraft] = useState<{key: string; settings: ContributionOrderSettings} | null>(
    terms?.orders ? {key:queryKey, settings:terms.orders} : null);
  const orders = orderDraft?.key === queryKey ? orderDraft.settings : settings;
  const ordersChanged = orders !== settings;
  const [orderError, setOrderError] = useState("");
  const changedInputs = amount !== submitted || floor !== submittedFloor || JSON.stringify(excludedSales) !== JSON.stringify(committedKeys);
  const dirty = changedInputs || ordersChanged;
  const input = parseContributionInput(submitted);
  const awaitingAmount = context.mode === "domain" && v16 && requestedAmount !== undefined && requestedAmount !== submitted && editorKey === null;
  const pending = context.currency === "KRW" && (awaitingAmount ||
    (requestedAmount !== undefined && editorKey === null && read?.state==="idle" && input.state==="ready") || (input.state === "ready" &&
    (view.domain?.state === "loading" || (read != null && read.inputKrw !== input.amount))));
  const result = !dirty && !pending && read?.state === "ready" ? orderResult?.strategy ?? read.result : null;
  const [asset, setAsset] = useState<string | null>(null);
  const focusAsset = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [validate, setValidate] = useState(false);
  const showForm = editorKey === queryKey || (!result && (!v16 || requestedAmount === undefined));
  const backStepRef = mobileSheet?.backStepRef;
  useBackStep(backStepRef, asset && !showForm && result ? () => setAsset(null) : null);
  const invalid = validate && parseContributionInput(amount).state !== "ready";
  const invalidFloor = validate && !parseMinimumBuyPct(floor || undefined).ok;
  const calculatedFloor = read?.result?.calculationParameters?.minimumExecutionRatioPct;
  const savedFloor = !submittedFloor ? calculatedFloor : undefined;
  const receiptRef = useRef<HTMLHeadingElement>(null);
  const issueRef = useRef<HTMLParagraphElement>(null);
  const scrollBeforeDrill = useRef(0);
  const focusAfterCalculate = useRef<string | null>(null);
  const focusOnFirstResult = useRef(v16 && !initialSettings);
  useEffect(() => {
    const scroller = panelRef.current?.closest<HTMLElement>("[data-beta-panel-scroll]");
    if (asset) {
      if (scroller) scroller.scrollTop = 0;
      const back = backStepRef ? scroller?.closest("dialog")?.querySelector<HTMLButtonElement>("[data-dialog-close]")
        : panelRef.current?.querySelector<HTMLButtonElement>("[data-v16-back]");
      back?.focus({preventScroll:true});
    }
    else if (focusAsset.current) {
      const trigger = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("[data-holding-key]") ?? [])
        .find(button => button.dataset.holdingKey === focusAsset.current);
      for (let parent = trigger?.closest("details"); parent; parent = parent.parentElement?.closest("details")) {
        parent.open = true;
      }
      if (scroller) scroller.scrollTop = scrollBeforeDrill.current;
      trigger?.focus({preventScroll:true});
      focusAsset.current = null;
    }
  }, [asset, backStepRef]);

  useEffect(() => {
    if (result && !showForm && (focusOnFirstResult.current || queryKey === focusAfterCalculate.current)) {
      const withinDialog = receiptRef.current?.closest("dialog");
      if (!focusOnFirstResult.current || withinDialog?.querySelector("[data-dialog-close]") === document.activeElement) {
        const scroller = panelRef.current?.closest("[data-beta-panel-scroll]");
        if (scroller) scroller.scrollTop = 0;
        receiptRef.current?.focus({preventScroll:!!scroller});
      }
      focusOnFirstResult.current = false;
      focusAfterCalculate.current = null;
    }
  }, [queryKey, result, showForm]);

  function edit(nextAmount: string, keys: string[], nextFloor = floor) {
    setDraft({ key: queryKey, amount: nextAmount, keys, floor: nextFloor });
    if (mobileSheet) shared?.setTerms({key:queryKey,keys,floor:nextFloor,orders:ordersChanged ? orders : undefined});
    onEdit?.(ordersChanged || nextAmount !== submitted || nextFloor !== submittedFloor || JSON.stringify(keys) !== JSON.stringify(committedKeys));
  }

  function calculate(event?: FormEvent) {
    event?.preventDefault();
    if (parseContributionInput(amount).state !== "ready") {
      setValidate(true);
      document.getElementById(inputId)?.focus();
      return;
    }
    const parsedFloor = parseMinimumBuyPct(floor || undefined);
    if (!parsedFloor.ok) {
      setValidate(true);
      setEditorKey(queryKey);
      requestAnimationFrame(() => document.getElementById(inputId + "-floor")?.focus());
      return;
    }
    const invalidOption = read?.orderOptions?.find(option => {
      const rule = orders.rules[option.key];
      return rule && !validContributionOrderRule(rule, option.currency, option.unit);
    });
    if (invalidOption) {
      setEditorKey(queryKey);
      setOrderError(t(`${invalidOption.label}의 주문 단위, 최소 매수액과 수수료를 확인해 주세요.`, `Check order increments, minimum purchase and fees for ${invalidOption.label}.`));
      requestAnimationFrame(() => issueRef.current?.focus());
      return;
    }
    if (ordersChanged) setSettings(orders);
    if (v16) setRequestedAmount(amount);

    setOrderDraft(null);
    if (mobileSheet && context.mode === "domain") shared?.setTerms(null);
    setOrderError("");
    const minBuyPct = parsedFloor.value?.toString();
    const nextContext = { ...context, pnl: undefined, cashAmountKrw: amount, excludeSell: excludedSales.length ? excludedSales : undefined, minBuyPct };
    const nextKey = requestKey(nextContext);
    setDraft({ key: mobileSheet && context.mode !== "domain" ? queryKey : nextKey, amount, keys: excludedSales, floor: minBuyPct ?? "" });
    focusAfterCalculate.current = nextKey;
    setEditorKey(null);
    setValidate(false);
    onEdit?.(false);
    if (mobileSheet && !changedInputs && read?.state === "ready" && !context.pnl) return;
    if (onCalculate) onCalculate(amount, excludedSales, minBuyPct);
    else setContext(nextContext);
  }

  // The card and the form submit the same draft, including sale exclusions
  // and order terms. A deep link or a restored result must never auto-submit.
  const calculateOnce = useEffectEvent(() => calculate());
  const cardRequest = useRef(mobileSheet?.calculateOnOpen);
  useLayoutEffect(() => {
    if (!cardRequest.current) return;
    cardRequest.current = false;
    calculateOnce();
  }, []);

  const formatWon = (value: number) => locale === "en" ? `₩${krw(value)}` : `${krw(value)}원`;
  const journey: ContributionJourney = { scope: context.scope, amount, currency: "KRW", beta: true, excludeSell: excludedSales };
  const trades = result?.rows.map((row, index) => ({
    key: row.allocationKey ?? `${row.accountCode}:${row.ticker ?? row.name}:${index}`,
    name: instrumentLabel(row), account: context.scope === "all" ? row.accountName : undefined,
    sell: row.trimAmountKrw, buy: row.allocationKrw,
  }));
  const baseAllocation = result?.rows.reduce((sum, row) => sum + row.strategicAllocationKrw, 0) ?? 0;
  const gapReserve = result ? Math.max(0, (result.buyBudgetKrw ?? result.totalAvailableFundsKrw) - baseAllocation) : 0;
  const ruleReserve = result ? Math.max(0, baseAllocation - result.totalAllocatedKrw) : 0;
  const minimumTopup = result?.rows.reduce((sum, row) =>
    sum + (row.ruleSteps?.find(step => step.rule === "minimum")?.deltaKrw ?? 0), 0) ?? 0;

  const minimumPct = floor ? Number(floor) : savedFloor ?? read?.result?.effectiveMinimumRatioPct;
  const hasMinimum = (submittedFloor !== "" && parseMinimumBuyPct(submittedFloor).ok)
    || Number.isFinite(calculatedFloor ?? read?.result?.effectiveMinimumRatioPct);
  const setOrderOptions = <ContributionOrderOptions tension={tension} options={read?.orderOptions ?? []} settings={orders} excluded={excludedSales}
    onSettings={next => {
      setOrderDraft({key:queryKey, settings:next});
      if (mobileSheet) shared?.setTerms({key:queryKey,keys:excludedSales,floor,orders:next});
      setOrderError("");
      onEdit?.(true);
    }}
    onExclude={keys => edit(amount, keys)} />;
  function editInputs() {
    setEditorKey(queryKey);
    requestAnimationFrame(() => {
      const scroller = panelRef.current?.closest("[data-beta-panel-scroll]");
      if (scroller) scroller.scrollTop = 0;
      document.getElementById(inputId)?.focus();
    });
  }
  const receipt = result && <ContributionRuleReceipt mobileSheet={!!mobileSheet} result={result} basis={read?.orderBasis} showAccount={context.scope === "all"}
    formatWon={formatWon} drill={v16 ? {asset, select: key => {
      if (key) {
        focusAsset.current = key;
        scrollBeforeDrill.current = panelRef.current?.closest("[data-beta-panel-scroll]")?.scrollTop ?? 0;
      }
      setAsset(key);
    }} : undefined} />;
  if (asset && !showForm && receipt) return <div data-invest-view={mobileSheet ? "result" : undefined} ref={panelRef} className={mobileSheet ? mobile.body : presentation.surface} data-v16-receipt-body>{receipt}</div>;
  return <div ref={panelRef} className={tension ? "tiSurface "+mobile.body : mobileSheet ? mobile.body : `${styles.planningDetail} ${presentation.surface}`} data-invest-view={mobileSheet ? showForm ? "settings" : "result" : undefined} data-v16-receipt-body={v16 || undefined} data-contribution-state={pending ? "loading" : dirty ? "edited" : read?.state ?? view.domain?.state}>
    {showForm && !pending && <CairnForm id={inputId + "-form"} className={mobileSheet ? mobile.form : presentation.form} noValidate onSubmit={calculate}>
      {tension && shared ? <>
        <InvestmentInputs id={inputId} text={shared.text} floor={floor} savedFloor={submittedFloor ? undefined : calculatedFloor ?? read?.result?.effectiveMinimumRatioPct}
          read={read?.state === "ready" ? read : undefined} orders={orders} excludedSales={excludedSales}
          invalid={invalid} invalidFloor={invalidFloor}
          onAmount={text=>{shared.setText(text);edit(wonFromManwon(text)??"",excludedSales);}}
          onFloor={value=>edit(amount,excludedSales,value)}/>
        {setOrderOptions}
      </> : <>
      <CairnField htmlFor={inputId}>{mobileSheet ? t("이번에 더할 금액", "Amount to add") : t("얼마를 더 투자할까요?", "How much will you add?")}</CairnField>
      <div className={mobileSheet ? mobile.amount : presentation.amountInput}
        style={mobileSheet && shared ? {"--digits":Math.max(1,shared.text.length)} as CSSProperties : undefined}>
        {shared ? <Input presentation="amount" id={inputId} name="cashAmountManwon" inputMode="decimal" enterKeyHint="go" autoComplete="off" data-v16-initial-focus
          aria-label={t("신규 투자금 (만원)", "New investment (₩10,000)")} placeholder="0"
          value={shared.text} aria-invalid={invalid || undefined} aria-describedby={invalid ? inputId + "-error" : undefined}
          onChange={event => { shared.setText(event.target.value); edit(wonFromManwon(event.target.value) ?? "", excludedSales); }} />
        : <MoneyInput presentation="amount" data-long={amount.length > 9} id={inputId} name="cashAmountKrw"
          aria-label={t("신규 투자금", "New investment")} autoComplete="off" value={amount}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? inputId + "-error" : undefined}
          placeholder={t("금액 입력", "Enter amount")} onValueChange={value => edit(value, excludedSales)} />}
        <span>{shared ? t("만원", "× ₩10k") : t("원", "KRW")}</span>
      </div>
      {invalid && <p role="alert" id={inputId + "-error"}>{t("0원부터 1,000억 원까지 원 단위로 입력해 주세요.", "Enter a whole amount from ₩0 to ₩100 billion.")}</p>}
      {mobileSheet && <div className={mobile.equivalent}>{amount ? formatWon(Number(amount)) : "—"}</div>}
      <div className={mobileSheet ? mobile.presets : presentation.presets} role="group" aria-label={t("투입 금액 빠른 선택", "Investment presets")}>
        {(shared ? [500000, 1000000, 2000000, 5000000] : [1000000, 3000000, 5000000, 10000000]).map(value => <CairnButton variant="bare" type="button"
          key={value} aria-pressed={amount === String(value)}
          onClick={() => { shared?.setText(String(value / 10000)); edit(String(value), excludedSales); if (!mobileSheet) document.getElementById(inputId)?.focus(); }}>
          {mobileSheet && locale !== "en" ? <>{value/10000}<small>만원</small></> : locale === "en" ? `₩${value / 1000000}M` : `${value / 10000}만`}
        </CairnButton>)}
      </div>
      {mobileSheet && hasMinimum && !invalidFloor && Number.isFinite(minimumPct) ? <div className={mobile.minimum}>
        <CairnField htmlFor={inputId + "-floor"}>{t("최소 매수", "Minimum buy")}<b>{minimumPct}%</b></CairnField>
        <Input type="range" id={inputId + "-floor"} min={0} max={100} step={0.01} value={minimumPct}
          onChange={event => edit(amount, excludedSales, event.target.value)} />
        <div className={mobile.ends}><span>0%</span><span>100%</span></div>
        <div className={mobile.minimumMoney}><span>{t("신규 자금 매수 목표", "Minimum from new funds")}</span>
          <b>{amount && Number.isSafeInteger(Number(amount)) && Number(amount)>0 ? formatWon(minimumExecutionKrw(Number(amount), minimumPct!)) : "—"}</b></div>
      </div> : <div className={presentation.floorInput}>
        <CairnField htmlFor={inputId + "-floor"}>{t("이번 계산의 최소 매수비율 (%)", "Minimum buy ratio for this calculation (%)")}</CairnField>
        <Input id={inputId + "-floor"} inputMode="decimal" autoComplete="off"
          placeholder={savedFloor != null ? String(savedFloor) : t("저장된 설정", "Saved setting")}
          value={floor} onChange={event => edit(amount, excludedSales, event.target.value)}
          aria-invalid={invalidFloor || undefined} aria-describedby={inputId + "-floor-help"} />
        <p id={inputId + "-floor-help"}>{invalidFloor
          ? t("0~100 사이의 비율을 소수 둘째 자리까지 입력해 주세요.", "Enter 0–100 with up to two decimal places.")
          : t("새 투자금 중 매수할 최소 비율이에요. 재투자할 매도대금은 전액을 더해요.", "This is the minimum share of new money to invest. Reinvestable sale proceeds are added in full.")}</p>
      </div>}
      {mobileSheet ? <details className={mobile.disclosure} open={orderError ? true : undefined}>
        <summary>{t("계산 기준", "Calculation settings")}</summary>
        <p>{t("0원으로 보유자산만 재배분할 수 있어요. 최소 매수비율은 이번 신규 투자금에 적용해요.", "Enter zero to rebalance existing holdings. The minimum applies to this plan’s new funds.")}</p>{setOrderOptions}
      </details> : setOrderOptions}
      </>}
      {orderError && <p role="alert" ref={issueRef} tabIndex={-1}>{orderError}</p>}
      {mobileSheet ? mobileSheet.footer && createPortal(<CairnButton variant="bare" form={inputId + "-form"} className={mobile.primary} type="submit"
        disabled={context.currency !== "KRW"}>{t("배분 계산","Calculate allocation")}</CairnButton>, mobileSheet.footer) : <CairnFormActions className={presentation.submitRow}>
        <CairnButton variant="primary" className={presentation.calculate} type="submit" disabled={context.currency !== "KRW"}>{t("배분 계산", "Calculate allocation")}</CairnButton>
        {read?.state === "ready" && <CairnButton variant="bare" type="button" onClick={() => {

          edit(submitted, committedKeys, submittedFloor);
          shared?.setText(submitted ? String(Number(submitted) / 10000) : "");
          setOrderDraft(null);
          setOrderError("");
          onEdit?.(false);
          setValidate(false);
          setEditorKey(null);
          focusAfterCalculate.current = queryKey;
        }}>{t("취소", "Cancel")}</CairnButton>}
      </CairnFormActions>}
    </CairnForm>}

    {context.currency !== "KRW" ? <CairnStatus as="p" role="status" className={styles.muted}>{t("이 화면에서 계산하려면 표시 통화를 원화로 바꿔 주세요.", "Switch the display currency to KRW to calculate here.")}</CairnStatus>
      : pending ? <CairnStatus as="p" role="status" className={styles.muted}>{t(`${formatWon(awaitingAmount ? Number(requestedAmount) : input.amount!)} 배분을 계산 중이에요.`, `Calculating the allocation for ${formatWon(awaitingAmount ? Number(requestedAmount) : input.amount!)}.`)}</CairnStatus>
      : mobileSheet && context.mode !== "domain" && !read ? <CairnStatus as="p" role="status" className={styles.muted}>{t("예시 화면에는 배분 계산 자료가 없어요.", "Allocation data is unavailable in this preview.")}</CairnStatus>
      : !read && v16 && view.domain?.state !== "loading" ? <RecoveryNotice beta allowResolve={available} kind="retry" scope={context.scope} />
      : (read?.state === "blocked" || read?.state === "unavailable") ? <RecoveryNotice beta allowResolve={available && context.mode === "domain"} scope={context.scope} reasons={read.blockers} kind={read.state === "unavailable" ? "retry" : undefined} returnHref={betaHref("/beta", { ...context, cashAmountKrw: amount, excludeSell: excludedSales }) + "#beta-contribution"} />
      : !dirty && !result && read?.state !== "idle" && <CairnStatus as="p" role="status" className={styles.muted}>{read?.message ?? t("계산 조건 확인 중", "Checking inputs")}</CairnStatus>}
    {v16 && !pending && !showForm && !result && (tension && mobileSheet?.footer
      ? createPortal(<CairnButton type="button" variant="bare" className={mobile.edit} onClick={editInputs}>{t("금액·조건 변경", "Edit amount and settings")}</CairnButton>,mobileSheet.footer)
      : <CairnButton type="button" variant="secondary" onClick={editInputs}>{t("금액·조건 변경", "Edit amount and settings")}</CairnButton>)}

    {!showForm && result && trades && <>
      {mobileSheet ? <MobileInvestmentSummary headingRef={receiptRef} result={result} basis={read?.orderBasis} formatWon={formatWon}
        showAccount={context.scope === "all"} canRecord={context.mode === "domain" && available}
        tracked={view.domain?.currentValuePresentation?.kind === "tracked"}/> : <>
      <h3 ref={receiptRef} tabIndex={-1} data-v16-initial-focus={v16 || undefined} className={v16 ? undefined : styles.visuallyHidden}>{v16 ? t("계산 결과", "Calculation result") : t("매수 계획", "Purchase plan")}</h3>
      {v16 && <p data-v16-result-basis><span>{t("추가 투자", "New investment")} <b>{formatWon(result.cashAmountKrw)}</b></span>
        {calculatedFloor != null && <span>{t("최소 매수", "Minimum buy")} <b>{calculatedFloor}%</b></span>}</p>}
      <ContributionFundingBar result={result} basis={read?.orderBasis} /></>}
      {tension && available && <RecoveryJourneyLink className={mobile.tracking} prefetch={false} href={contributionJourneyHref("tracking", journey)}>
        {t("배분안 기록과 성과 보기", "View saved allocations and results")} <ChevronRight size={15} strokeWidth={1.5} aria-hidden/>
      </RecoveryJourneyLink>}
      {tension ? <details className={mobile.disclosure}><summary>{t("종목별 배분 규칙", "Allocation rules by holding")}</summary>{receipt}</details> : receipt}
      {mobileSheet && <details className={mobile.disclosure}><summary>{t("주문 시점과 자금 내역","Order timing and funding")}</summary><ContributionFundingBar result={result} basis={read?.orderBasis}/></details>}

      {mobileSheet ? mobileSheet.footer && createPortal(<CairnButton variant="bare" type="button" className={mobile.edit} onClick={editInputs}>{tension?t("금액·조건 변경","Edit amount and settings"):t("금액·비율 수정","Edit amount and ratio")}</CairnButton>,mobileSheet.footer) : <div className={presentation.conditions}>
        <span>{t("새 투자금", "New investment")} <strong>{formatWon(result.cashAmountKrw)}</strong>{excludedSales.length > 0 && ` · ${t(`매도 제외 ${excludedSales.length}건`, `${excludedSales.length} excluded from sales`)}`}</span>
        <CairnButton type="button" variant="bare" onClick={() => {
          setEditorKey(queryKey);
          requestAnimationFrame(() => document.getElementById(inputId)?.focus());
        }}>{t("조건 변경", "Edit inputs")}</CairnButton>
      </div>}
      {read?.orderBasis && <details className={presentation.evidence}>
        <summary>{result.totalTrimProceedsKrw > 0 ? t("매도 계획·수수료·남는 현금", "Sales, fees and remaining cash") : t("수수료와 남는 현금", "Fees and remaining cash")}</summary>
        <ContributionOrderPreview basis={read.orderBasis} preview={result} formatWon={formatWon} />
      </details>}
      <details className={presentation.evidence}>
        <summary>{t("배분 기준과 목표 비중", "Allocation rules and target weights")}</summary>
        <dl className={presentation.allocationBasis}>
          {result.newBudgetKrw != null && !result.calculationPolicy?.version.endsWith("_v10") && <div><dt>{t("이번 입력에서 투입할 예산", "Planned use of input budget")}</dt><dd>{formatWon(result.newBudgetKrw)}</dd></div>}
          {calculatedFloor != null && <div><dt>{t("최소 매수비율", "Minimum buy ratio")}</dt><dd>{calculatedFloor}%</dd></div>}
          <div><dt>{t("기본 배분", "Base allocation")}</dt><dd>{formatWon(baseAllocation)}</dd></div>
          <div><dt>{t("규칙 감액", "Rule reductions")}</dt><dd>{formatWon(result.totalAllocatedKrw - minimumTopup - baseAllocation)}</dd></div>
          <div><dt>{t("매수 여력 보충", "Allocation top-up")}</dt><dd>{formatWon(minimumTopup)}</dd></div>
          <div><dt>{t("목표 매수액", "Target buy amount")}</dt><dd>{formatWon(result.totalAllocatedKrw)}</dd></div>
          {gapReserve > 0 && <div><dt>{t("매수 목표 여력 밖의 금액", "Cash beyond eligible target gaps")}</dt><dd>{formatWon(gapReserve)}</dd></div>}
          {ruleReserve > 0 && <div><dt>{t("상한 적용 후 남는 배분 예산", "Budget remaining after applying caps")}</dt><dd>{formatWon(ruleReserve)}</dd></div>}
        </dl>
        <p>{t("최소 매수액은 재투자할 매도대금 전액에 새 투자금의 최소 매수비율을 적용한 금액을 더해요.", "The minimum purchase adds all reinvestable sale proceeds to the chosen share of new money.")}</p>
        {result.totalTrimProceedsKrw > 0 && <PlannedTrades rows={trades} totalSell={result.totalTrimProceedsKrw} totalBuy={result.totalAllocatedKrw}
          available={result.totalAvailableFundsKrw} remainingCash={result.residualCashKrw} formatAmount={formatWon} english={locale === "en"} />}
        <AdditionalContributionAllocationTable preview={result} basis={read?.orderBasis} />
        <p>{result.policyLabel} · {result.policyVersion}
          {read?.approvalRevision != null && ` · ${t("승인", "Revision")} ${read.approvalRevision}`}
          {result.source === "legacy_account_policy" && ` · ${t("기존 계좌 정책", "Legacy account policy")}`}
        </p>
        <p>{t("적용일", "Effective date")} {result.effectiveServiceDate ?? "—"} · {t("평가 기준일", "Valuation date")} {result.serviceDate}</p>
        <p>{t("예상 비중은 매수·매도 수량을 반영한 투자상품 평가액으로 계산해요.", "Projected weights use investment values after estimated buys and sales.")}</p>
        {view.domain?.planning?.targets.rows.some(row => row.plannedOnly) && <p>{t("미보유 계획 종목은 현재 보유액 0으로 계산합니다.", "Planned holdings start with zero current value.")}</p>}
      </details>
      {available && <nav className={presentation.resultActions} aria-label={t("투자 계획 이어가기", "Continue your plan")}>
        {!tension && <RecoveryJourneyLink className={presentation.primaryLink} prefetch={false} href={contributionJourneyHref("plan", journey)}>
          {t("계획 편집기 열기", "Open plan editor")} <span aria-hidden="true">→</span>
        </RecoveryJourneyLink>}
        <details>
          <summary>{t("다른 작업", "More actions")}</summary>
          <div>
            <RecoveryJourneyLink prefetch={false} href={contributionJourneyHref("compare", journey)}>{t("새 투자금 배분 비교", "Compare new-money allocations")}</RecoveryJourneyLink>
            <RecoveryJourneyLink prefetch={false} href={contributionJourneyHref(tension ? "plan" : "tracking", journey)}>{tension ? t("계획 편집기 열기", "Open plan editor") : t("저장한 배분안 보기", "View saved allocations")}</RecoveryJourneyLink>
          </div>
        </details>
      </nav>}
    </>}
  </div>;
}
