"use client";

import { instrumentLabel } from "@/lib/instrument-display";
import { useActionFormReset } from "@/components/cairn-ui/client";
import { TargetApprovalControls } from "@/components/portfolio/target-approval-controls";
import { TargetBuyHoldField, useTargetBuyHolds } from "@/components/portfolio/target-buy-hold";

import { InstrumentSearch, type InstrumentChoice } from "@/components/onboarding/instrument-search";
import { RecoveryBackLink as Link } from '@/components/recovery/recovery-return';
import { ArrowRight, Check, RotateCcw } from "lucide-react";
import { useActionState, useState, type ComponentProps } from "react";
import { savePortfolioTargetPolicy } from "@/app/portfolio/targets/actions";
import { ManagementText } from "@/components/i18n/management-text";
import { useI18n } from "@/components/i18n/locale-provider";
import type { PortfolioTargetPolicyActionState } from "@/lib/portfolio-target-policy-write";
import { currentTargetEditorWeights, parseDisplayedTargetPercent, targetInputPercent, type PortfolioTargetEditorRow } from "./portfolio-target-policy-editor";
import styles from "./portfolio-target-policy.module.css";
import { Button as CairnButton, Field as CairnField, Form as CairnForm, Input as CairnInput, InfoDisclosure, SectionTitle as CairnSectionTitle, Select as CairnSelect, Status as CairnStatus } from "@/components/cairn-ui";


const INITIAL_STATE: PortfolioTargetPolicyActionState = Object.freeze({ status: "idle", message: null });

export function PortfolioTargetPolicyForm({ universeHash, rows, scopeKey, approvalId = null, approvalRevision = null, policyRevision = approvalRevision ?? 0, isDesignPreview = false, returnHref, returnLabel, accounts = [], onSaved, onEdited }: {
  onSaved?: (message:string)=>void;
  onEdited?: ()=>void;
  accounts?: readonly {id:string;name:string;code:string}[];
  universeHash: string;
  rows: readonly PortfolioTargetEditorRow[];
  scopeKey: string;
  approvalId?: string | null;
  approvalRevision?: number | null;
  policyRevision?: number;
  isDesignPreview?: boolean;
  returnHref?: string;
  returnLabel?: { ko: string; en: string };
}) {
  const { t, locale } = useI18n();
  const holds = useTargetBuyHolds();
  const [state, action, pending] = useActionState(async (previous: PortfolioTargetPolicyActionState, formData: FormData) => {
    const result = await savePortfolioTargetPolicy(previous, formData);
    if (result.status === "success" && formData.get("intent") !== "revoke") holds.commit();
    if(result.status === "success" && result.message) onSaved?.(result.message);
    // A failed attempt must retain the last revision saved by this draft.
    // Refreshed server props must not silently rebase unsaved inputs.
    return { ...result, approvalId: result.approvalId === undefined ? previous.approvalId : result.approvalId, approvalRevision: result.approvalRevision ?? previous.approvalRevision, policyRevision: result.policyRevision ?? previous.policyRevision };
  }, { ...INITIAL_STATE, approvalId, approvalRevision: approvalRevision ?? 0, policyRevision });
  const {formRef: actionFormRef, onReset: actionFormOnReset} = useActionFormReset(state);
  const [candidates,setCandidates]=useState<(InstrumentChoice & {accountId:string;accountName:string;weight:string})[]>([]);
  const [removed,setRemoved]=useState<string[]>([]);
  const [candidateAccount,setCandidateAccount]=useState(accounts[0]?.id ?? "");
  const addedRows:PortfolioTargetEditorRow[]=candidates.map(row=>({...row,assetName:row.name,buyability:"buyable",currentValueKrw:0,targetWeightBps:null}));
  const editorRows=[...rows,...addedRows];
  const initialWeights = rows.map(row => row.buyability === "buyable" ? targetInputPercent(row.targetWeightBps) : "0");
  const [weights, setWeights] = useState(() => initialWeights);
  const [editedSinceSubmit, setEditedSinceSubmit] = useState(false);
  const currentWeights = currentTargetEditorWeights(editorRows);
  const allWeights=[...weights,...candidates.map(row=>row.weight)];
  const parsedWeights = allWeights.map((value,index)=>rows[index]?.assetId && removed.includes(rows[index].assetId!) ? 0 : parseDisplayedTargetPercent(value));
  const totalBps = parsedWeights.some(value => value === null) ? null : parsedWeights.reduce<number>((sum, value) => sum + value!, 0);
  const totalIsValid = totalBps === 10_000 || totalBps === 0;
  const changed = weights.some((value, index) => value !== initialWeights[index]);
  const holdsOnly = holds.changed && !changed && !removed.length && !candidates.length;
  const percent = (value: number) => new Intl.NumberFormat(locale === "en" ? "en-US" : "ko-KR", { maximumFractionDigits: 2 }).format(value);
  const status = totalBps === null ? t("입력을 확인해 주세요", "Check your inputs")
    : totalBps === 0 ? t("모든 목표가 0%입니다. 전체 청산을 계획합니다.", "All targets are zero. This plans liquidation.")
    : totalIsValid ? t("100%로 맞춰졌어요", "Your targets add up to 100%")
    : totalBps < 10_000 ? t(`${percent((10_000 - totalBps) / 100)}%p를 더 배분해 주세요`, `Allocate ${percent((10_000 - totalBps) / 100)} more percentage points`)
    : t(`${percent((totalBps - 10_000) / 100)}%p를 줄여 주세요`, `Reduce targets by ${percent((totalBps - 10_000) / 100)} percentage points`);

  return (
    <CairnForm onChange={()=>onEdited?.()} action={isDesignPreview ? undefined : action} className={styles.form} onSubmit={event => {
      if (isDesignPreview) event.preventDefault();
      else setEditedSinceSubmit(false);
    }} onReset={actionFormOnReset} ref={actionFormRef}>
      <input name="scope" type="hidden" value={scopeKey} />
      <input name="policyRevision" type="hidden" value={state.policyRevision ?? policyRevision} />
      <input name="approvalId" type="hidden" value={state.approvalId ?? ""} />
      <input name="approvalRevision" type="hidden" value={state.approvalRevision ?? 0} />
      <input name="rowCount" type="hidden" value={editorRows.length} />
      <input name="candidates" type="hidden" value={JSON.stringify(candidates.map(row=>({accountId:row.accountId,instrumentId:row.id})))} />
      <input name="removed" type="hidden" value={JSON.stringify(removed)} />
      <input name="universeHash" type="hidden" value={universeHash} />
      <div className={styles.mobileTotal}><div><span>{t("합계", "Total")}</span><strong data-valid={totalIsValid}>{totalBps === null ? "—" : `${percent(totalBps / 100)}%`}</strong><small>/ 100%</small></div><a href="#target-save-summary">{t("저장 확인", "Review & save")}<ArrowRight size={14} aria-hidden="true" /></a></div>
      <div className={styles.editor}>
        <div className={styles.editorHeading}>
          <div><CairnSectionTitle>{t("종목별 목표", "Targets by holding")}</CairnSectionTitle><p>{t("추가매수 보류를 켜면 해당 종목의 매수를 건너뜁니다. 목표 비중과 매도 설정은 유지됩니다.", "Pause purchases to skip buying a holding. Its target and sale settings still apply.")}</p></div>
          <CairnButton variant="secondary" className={`cairn-inline ${styles.reset}`} type="button" disabled={pending || (!holds.changed && !changed && !candidates.length && !removed.length)} onClick={() => {
            setWeights(initialWeights);setCandidates([]);setRemoved([]);holds.reset();
            setEditedSinceSubmit(true);
          }}><RotateCcw size={14} aria-hidden="true" />{t("입력 되돌리기", "Reset edits")}</CairnButton>
        </div>
        <div className={styles.columns} aria-hidden="true"><span>{t("종목", "Holding")}</span><span>{t("현재", "Current")}</span><span>{t("목표", "Target")}</span></div>
        <ol className={styles.rows}>
          {editorRows.map((row, index) => {
            if(row.assetId && removed.includes(row.assetId)) return <li key={row.assetId} hidden><input name={"targetWeight:"+index} type="hidden" value="0" /></li>;
            const buyable = row.buyability === "buyable";
            const invalid = parsedWeights[index] === null;
            const currentWeight = currentWeights[index];
            const fieldId = `target-weight-${index}`;
            const errorId = `${fieldId}-error`;
            return <li className={styles.row} key={`${row.accountName}:${row.market}:${row.currency}:${row.ticker ?? row.assetName}`}>
              <div className={styles.identity}><span className={styles.rowNumber}>{String(index + 1).padStart(2, "0")}</span><div><CairnField htmlFor={fieldId}>{instrumentLabel({...row, name:row.assetName})}</CairnField><p>{row.accountName}{row.ticker ? ` · ${row.ticker}` : ""}</p></div></div>
              <div className={styles.weightInput}><CairnField htmlFor={fieldId}>{t("목표 비중", "Target weight")}</CairnField><div><CairnInput
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : !buyable ? `${fieldId}-restriction` : undefined}
                autoComplete="off" disabled={!buyable || pending} id={fieldId} inputMode="decimal" max="100" min="0" name={`targetWeight:${index}`}
                onChange={event => { if(index<rows.length)setWeights(previous => previous.map((value, position) => position === index ? event.target.value : value));else setCandidates(previous=>previous.map((value,position)=>position===index-rows.length?{...value,weight:event.target.value}:value)); setEditedSinceSubmit(true); }}
                required step="0.01" type="number" value={buyable ? allWeights[index] : "0"}
              /><span aria-hidden="true">%</span></div>{!buyable ? <input name={`targetWeight:${index}`} type="hidden" value="0" /> : null}</div>
              <div className={styles.comparison}>
                <div className={styles.tracks} aria-hidden="true"><span style={{ width: `${currentWeight ?? 0}%` }} /><span style={{ width: `${(parsedWeights[index] ?? 0) / 100}%` }} /></div>
                <span aria-label={t("현재 비중", "Current weight")}>{currentWeight === null ? "—" : `${percent(currentWeight)}%`}</span>
              </div>
              {invalid ? <p className={styles.fieldError} id={errorId}>{t("0~100 사이, 소수점 둘째 자리까지 입력하세요.", "Enter 0–100 with up to two decimal places.")}</p> : null}
              <TargetBuyHoldField {...holds.field(row)} disabled={pending || isDesignPreview} index={index} label={t("추가매수 보류","Pause additional buys")}/>
              {!buyable ? <p className={styles.restriction} id={`${fieldId}-restriction`}>{t("이 종목은 현재 목표 0%만 설정할 수 있어요.", "This holding currently supports a target of 0% only.")}</p> : null}
              {(index>=rows.length || row.heldAssetId===null) ? <CairnButton variant="secondary" type="button" disabled={pending} onClick={()=>{holds.discard(row);if(index>=rows.length)setCandidates(previous=>previous.filter((_,i)=>i!==index-rows.length));else if(row.assetId)setRemoved(previous=>[...previous,row.assetId!]);setEditedSinceSubmit(true);}}>{t("목표에서 제외","Remove target")}</CairnButton> : null}
              <details className={styles.rowDetails}><summary>{t("평가액·종목 정보", "Valuation & holding details")}<span aria-hidden="true">+</span></summary><dl>
                <div><dt>{t("현재 평가액", "Current value")}</dt><dd>{row.currentValueKrw === null || !Number.isFinite(row.currentValueKrw) ? t("가격 근거 없음", "Price unavailable") : `₩${new Intl.NumberFormat(locale === "en" ? "en-US" : "ko-KR", { maximumFractionDigits: 0 }).format(row.currentValueKrw)}`}</dd></div>
                <div><dt>{t("시장 · 통화", "Market · currency")}</dt><dd>{row.market === "korea" ? t("한국", "Korea") : row.market === "us" ? t("미국", "US") : row.market} · {row.currency}</dd></div>
              </dl></details>
            </li>;
          })}
        </ol>
        {!isDesignPreview && accounts.length>0 ? <details><summary>{t("목표 종목 추가","Add a target")}</summary>
          <CairnField>{t("계좌","Account")}<CairnSelect className="cairn-form-select" value={candidateAccount} disabled={pending} onChange={e=>setCandidateAccount(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</CairnSelect></CairnField>
          <InstrumentSearch privateQuery manualEntryAvailable={false} label={{ko:"목표에 넣을 종목",en:"Choose a target instrument"}} disabled={pending || editorRows.length>=64} onSelect={instrument=>{
            const account=accounts.find(a=>a.id===candidateAccount);if(!account)return;
            const restore=rows.find(row=>row.accountId===account.id && row.market===instrument.market && row.currency===instrument.currency && row.ticker===instrument.ticker && row.assetId && removed.includes(row.assetId));
            if(restore?.assetId){setRemoved(previous=>previous.filter(id=>id!==restore.assetId));setEditedSinceSubmit(true);return;}
            if(editorRows.some(row=>row.accountId===account.id && row.market===instrument.market && row.currency===instrument.currency && row.ticker===instrument.ticker && !(row.assetId && removed.includes(row.assetId))))return;
            setCandidates(previous=>[...previous,{...instrument,accountId:account.id,accountName:account.name,weight:""}]);setEditedSinceSubmit(true);
          }} />
        </details> : null}
        {currentWeights.some(value => value === null) ? <p className={styles.dataNote}>{t("일부 평가액이 없거나 전체 평가액이 유효하지 않아 현재 비중은 표시하지 않습니다. 목표비중은 직접 입력할 수 있어요.", "Current weights are unavailable because some valuations are missing or the total is invalid. You can still enter targets.")}</p> : null}
      </div>
      <aside className={styles.summary} id="target-save-summary" aria-labelledby="target-total-heading">
        <p className={styles.eyebrow} id="target-total-heading">{t("내가 정한 비중", "YOUR ALLOCATION")}</p>
        <p className={styles.total} data-valid={totalIsValid}><strong>{totalBps === null ? "—" : percent(totalBps / 100)}</strong><span>%</span></p>
        <div className={styles.totalTrack} aria-hidden="true"><span style={{ width: `${Math.min(100, (totalBps ?? 0) / 100)}%` }} data-valid={totalIsValid} /></div>
        <p className={styles.totalStatus} aria-live="polite" data-valid={totalIsValid}>{totalIsValid ? <Check size={16} aria-hidden="true" /> : null}{status}</p>
        <div className={styles.saveArea}>
          <CairnButton variant="primary" className={`cairn-primary ${styles.save}`} disabled={isDesignPreview || pending || (!totalIsValid && !holdsOnly) || editorRows.length === removed.length} type="submit" name="intent" value={holdsOnly?"buy-hold":"approve"} formNoValidate={holdsOnly}>{pending ? <span className={styles.spinner} aria-hidden="true" /> : null}{pending?t("저장 중","Saving…"):holdsOnly?t("추가매수 설정 저장","Save buy settings"):t("목표비중 저장","Save targets")}<ArrowRight size={17} aria-hidden="true" /></CairnButton>
          {isDesignPreview ? <p>{t("예시 데이터입니다. 편집만 체험할 수 있으며 저장하지 않습니다.", "Demo data. Try editing; changes cannot be saved.")}</p> : null}
        </div>
        {state.message && !editedSinceSubmit && !(onSaved && state.status === "success") ? <CairnStatus as="div" tone="neutral" className={styles.feedback} role="status" data-success={state.status === "success"}><ManagementText>{state.message}</ManagementText>{state.status === "success" && returnHref && returnLabel ? <Link href={returnHref}>{t(returnLabel.ko, returnLabel.en)}<ArrowRight size={15} aria-hidden="true" /></Link> : null}</CairnStatus> : null}
        <InfoDisclosure summary={t("저장 기준 알아보기", "About saving targets")}>
          <p>{t("추가 투입과 포트폴리오 분석에 사용할 기준입니다. 저장해도 주문은 실행되지 않습니다.", "Your reference for contribution calculations and portfolio analysis. Saving does not place any orders.")}</p>
          <ul className="mt-2 grid list-disc gap-2 pl-4"><li>{t("각 비중은 0~100%, 소수점 둘째 자리까지 입력합니다.", "Each weight must be 0–100%, with up to two decimal places.")}</li><li>{t("합계는 100%입니다. 전체 청산을 계획하려면 모든 목표를 0%로 설정하세요.", "Use a total of 100%, or set every target to zero to plan liquidation.")}</li><li>{t("같은 종목이어도 계좌가 다르면 각각 설정합니다.", "The same holding in different accounts has a separate target in each account.")}</li><li>{t("저장하면 새 승인본으로 적용되며, 이전 승인본은 이력으로 보존합니다.", "Saving applies a new approved revision and preserves previous approvals in history.")}</li><li>{t("편집 중 보유종목 구성이 바뀌면 다시 확인한 뒤 저장해야 합니다.", "If holdings change while editing, review the updated list before saving.")}</li></ul>
        </InfoDisclosure>
        <TargetApprovalControls revision={state.approvalRevision ?? 0} pending={pending} disabled={isDesignPreview} />
      </aside>
    </CairnForm>
  );
}

/** Scope stays mounted when a successful save changes the editable universe. */
export function PortfolioTargetPolicyEditor(props: ComponentProps<typeof PortfolioTargetPolicyForm>) {
 const [saved,setSaved]=useState<string|null>(null);
 return <>{saved ? <CairnStatus as="div" tone="neutral" className={styles.feedback} role="status" data-success="true"><ManagementText>{saved}</ManagementText>{props.returnHref && props.returnLabel ? <Link href={props.returnHref}><ManagementText>{props.returnLabel.ko}</ManagementText></Link> : null}</CairnStatus> : null}
 <PortfolioTargetPolicyForm {...props} key={props.universeHash} onSaved={setSaved} onEdited={()=>setSaved(null)} /></>;
}
