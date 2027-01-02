"use client";

import { useId, type ReactNode } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { MoneyInput } from "@/components/first-visit/money-input";
import { Decimal, type Currency } from "@/lib/money";
import { nativeRecordNumber } from "@/lib/native-ledger-records";
import { renderTradeAmount } from "./trade-amount";
import { resolveStoredNativeTrade } from "@/lib/native-portfolio-ledger";
import { tradeInputFromFields } from "./native-trade-input";
import defaultStyles from "./native-ledger-view.module.css";
import { Button as CairnButton, Field as CairnField, Input as CairnInput, Select as CairnSelect, Status as CairnStatus } from "@/components/cairn-ui";


export type TradeFieldsProps = {
  mobileLayout?: { quantityUnit: string; holding: ReactNode; date: ReactNode; instrument?: string; needsInstrument?: boolean };
  kind: "buy" | "sell"; fields: Record<string,string>; unit: Currency; quantity?: string;
  historical?: boolean; grams?: boolean; edit: (key:string,value:string)=>void; requiredErrors?: readonly string[];
  v40?: boolean; entrySheet?: boolean;
};
export function NativeTradeFields(props: TradeFieldsProps) {
  const i18n = useI18n();
  return <TradeExecutionFields {...props} {...i18n} />;
}
/** Shared controls; the two shells supply their locale and existing layout tokens. */
export function TradeExecutionFields({ mobileLayout, kind, fields, unit, quantity, historical = false, grams = false, edit, t, styles = defaultStyles, requiredErrors = [], v40 = false, entrySheet = false }: TradeFieldsProps & {
  t: (ko: string, en?: string) => string; locale: string; styles?: Record<string,string>;
}) {
  const quantityHint = useId();
  const errorId = useId();
  const missing = (name: string) => requiredErrors.includes(name) && !fields[name]?.trim();
  const requiredMessage = (name: string, ko: string, en: string) => missing(name) ? <span id={`${errorId}-${name}`} role="alert">{t(ko, en)}</span> : undefined;
  const fractional = fields.tradeKind === "fractional";
  const recordedGross = !!fields.replaces && fields.inputMode === "total";
  const legacyUnit = !!fields.replaces && (fields.inputMode === "unit" || fields.inputMode === "price");
  const executionTotalMode = fields.inputMode === "execution_total" || recordedGross && fields.executionInputMode === "execution_total";
  const paired = fields.inputMode === "execution" && fields.executionInputMode === "paired";
  const grossCurrency = recordedGross && fields.settlementCurrency || unit;
  const pastSale = kind === "sell" && (historical || !!fields.historyMode);
  let oversold = false;
  try { oversold = kind === "sell" && !!quantity && !pastSale && Decimal.from(fields.quantity || "0").compare(quantity) > 0; } catch { /* Validation also runs at save. */ }
  const detailsTitle = fractional && !entrySheet ? t("추가 정보", "Additional details")
    : unit === "USD" ? t("원화 체결대금·환율·수수료 등", "KRW amount, FX, fees and more")
    : t("수수료·세금·메모", "Fees, tax and memo");
  let preview: ReturnType<typeof resolveStoredNativeTrade> | undefined;
  let problem = "";
  try { preview = resolveStoredNativeTrade(tradeInputFromFields(kind, fields, unit, "preview")); }
  catch (cause) { problem = cause instanceof Error ? cause.message : "invalid_input"; }
  const consideration = preview?.calculatedConsideration;
  const amountMode = !fractional && !recordedGross && !legacyUnit && !paired && !(fields.replaces && fields.price && fields.executionTotal) && <div className={styles.tradeKinds} role="group" aria-label={t("체결금액 입력 방식", "Execution amount input")}><CairnButton variant="selection" type="button" aria-pressed={!executionTotalMode} onClick={() => edit("inputMode", "execution")}>{v40 ? t("수량 기준", "By quantity") : t("1주 가격", "Price per share")}</CairnButton><CairnButton variant="selection" type="button" aria-pressed={executionTotalMode} onClick={() => edit("inputMode", "execution_total")}>{v40 ? t("금액 기준", "By amount") : t("총 체결금액", "Total consideration")}</CairnButton></div>;
  const showUnits = fractional || !!mobileLayout || grams;
  const quantityUnit = grams ? "g" : mobileLayout?.quantityUnit ?? t("주", "shares");
  const priceLabel = mobileLayout && quantityUnit !== "g" ? t("주당 단가", "Price per share") : t("체결 단가", "Execution price");
  const converted = mobileLayout && !mobileLayout.needsInstrument && unit === "USD" && preview?.grossKrw != null && consideration;
  const reported = preview?.grossKrw != null ? { amount: preview.grossKrw, currency: "KRW" as const } : consideration;
  const formatAmount = (value: string, digits: number) => {
    const rounded = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    }).format(value as `${number}`);
    return !/[1-9]/.test(rounded) && /[1-9]/.test(value) ? nativeRecordNumber(value, digits) : rounded;
  };
  const amount = mobileLayout && !mobileLayout.needsInstrument && reported ? formatAmount(reported.amount, reported.currency === "USD" ? 2 : 0) : undefined;
  const amountNote = mobileLayout?.needsInstrument ? <span>{t("종목을 선택해 주세요.", "Choose a holding.")}</span>
    : <span className={converted ? styles.entryConversion : undefined}>
    {converted && <>{"$" + formatAmount(converted.amount, 2)} · </>}
    {unit === "USD" && (!fields.reportedFxRate
      ? <>{t("환율 미확인", "FX unconfirmed")} · </>
      : converted && <>{t("적용환율 ", "FX ")}{nativeRecordNumber(fields.reportedFxRate)}{t("원", " KRW")} · </>)}
    {(executionTotalMode || !fields.price) && <>{t("단가 미확인", "Price unconfirmed")} · </>}
    {t("수수료·세금 제외", "Before fees and taxes")}
  </span>;
  return <>
    {mobileLayout ? <>
      <div className={styles.entryTotal} aria-live="polite" aria-atomic="true">
        <span>{mobileLayout.instrument && <>{mobileLayout.instrument} · </>}{kind === "sell" ? t("매도 금액", "Sale amount") : t("매수 금액", "Purchase amount")}</span>
        {converted && amountNote}
        {amount && reported ? amount.length >= 13
          ? renderTradeAmount(reported, t, reported.currency === "USD" ? 2 : 0)
          : <strong>{reported.currency === "USD" ? "$" + amount : amount + t("원", " KRW")}</strong>
          : <strong aria-label={t("미확인", "Unconfirmed")}>—</strong>}
        {!converted && amountNote}
      </div>
      {mobileLayout.holding}
      {amountMode && <div className={styles.entryBasis}>
        <span>{t("입력 기준", "Enter by")}</span>
        {amountMode}
      </div>}
    </> : amountMode}
    {fractional && <>
      <CairnField error={requiredMessage("orderAmountKrw", "원화 주문금액을 입력해 주세요.", "Enter the KRW order amount.")}>
        {t("원화 주문금액", "KRW order amount")}
        <span className={styles.tradeNumber}><MoneyInput name="orderAmountKrw" value={fields.orderAmountKrw ?? ""} allowDecimals={false}
          onValueChange={value => edit("orderAmountKrw", value)} required placeholder="0"
          aria-invalid={missing("orderAmountKrw") || undefined} aria-describedby={missing("orderAmountKrw") ? `${errorId}-orderAmountKrw` : undefined} />
          <small aria-hidden="true">{t("원", "KRW")}</small></span>
      </CairnField>
      <p className={v40 ? styles.tradeHelp : styles.note}>{entrySheet
        ? t("주문금액과 체결금액은 다를 수 있어요.", "The order amount and executed amount can differ.")
        : t("주문금액과 실제 체결금액은 다를 수 있어요. 수량은 증권사의 체결내역 그대로 입력해 주세요.", "The order budget and executed amount can differ. Enter the quantity reported by your broker.")}</p>
    </>}
    {quantity && (kind === "sell" || !v40) && <div className={styles.holdingQuantity}>
      <span>{t("현재 보유", "Currently held")} <strong>{nativeRecordNumber(quantity)} {quantityUnit}</strong></span>
      {kind === "sell" && <CairnButton variant="secondary" type="button" className={styles.secondary}
        disabled={Decimal.from(quantity).compare(0) <= 0} onClick={() => edit("quantity", quantity)}>
        {pastSale ? t("현재 전량", "All held now") : t("전량", "All")}
      </CairnButton>}
    </div>}
    {pastSale && <p className={styles.note} id={quantityHint}>{t("체결 당시 수량은 현재와 다를 수 있어요. 저장할 때 체결일의 매도 가능 수량과 이후 거래를 확인해요.", `Holdings at execution may differ. Saving checks available ${quantityUnit === "g" ? "quantity" : "shares"} on the sale date and subsequent trades.`)}</p>}
    <div className={styles.executionFields}>
      <CairnField error={requiredMessage("quantity", "체결 수량을 입력해 주세요.", "Enter the executed quantity.")}>{fractional && !mobileLayout ? t("체결수량", "Executed quantity") : t("체결 수량", "Executed quantity")}<span className={showUnits ? styles.tradeNumber : undefined}><CairnInput inputMode="decimal" name="quantity" aria-label={quantityUnit === "g" ? t("체결 수량 · g", "Executed quantity · g") : t("체결 수량", "Executed quantity")} aria-invalid={missing("quantity") || undefined} aria-describedby={missing("quantity") ? `${errorId}-quantity` : oversold || pastSale ? quantityHint : undefined} value={fields.quantity ?? ""} onChange={event => edit("quantity", event.target.value)} onFocus={mobileLayout ? event => event.currentTarget.select() : undefined} autoComplete={mobileLayout ? "off" : undefined} placeholder="0" required />{showUnits && <small aria-hidden="true">{quantityUnit}</small>}</span></CairnField>
      {executionTotalMode ? <CairnField error={requiredMessage("executionTotal", "총 체결금액을 입력해 주세요.", "Enter the total consideration.")}>{t("총 체결금액", "Total consideration")} · {unit}<CairnInput inputMode="decimal" name="executionTotal" aria-label={`${t("총 체결금액", "Total consideration")} · ${unit}`} aria-invalid={missing("executionTotal") || undefined} aria-describedby={missing("executionTotal") ? `${errorId}-executionTotal` : undefined} value={fields.executionTotal ?? ""} onChange={event => edit("executionTotal", event.target.value)} placeholder="0" required /></CairnField> : <CairnField error={requiredMessage("price", "체결 단가를 입력해 주세요.", "Enter the execution price.")}>{priceLabel}{!showUnits && <> · {unit}{recordedGross ? t(" · 선택", " · optional") : ""}</>}<span className={showUnits ? styles.tradeNumber : undefined}><CairnInput inputMode="decimal" name="price" onFocus={mobileLayout ? event => event.currentTarget.select() : undefined} autoComplete={mobileLayout ? "off" : undefined} aria-label={`${priceLabel} · ${unit}${recordedGross && !fractional ? t(" · 선택", " · optional") : ""}`} aria-invalid={missing("price") || undefined} aria-describedby={missing("price") ? `${errorId}-price` : undefined} value={fields.price ?? ""} onChange={event => edit("price", event.target.value)} placeholder="0" required={fractional || !recordedGross} />{showUnits && <small aria-hidden="true">{mobileLayout ? unit : unit === "USD" ? t("달러", "USD") : t("원", "KRW")}</small>}</span></CairnField>}
    </div>
    {mobileLayout?.date}
    {paired && <CairnField>{t("사진에서 확인한 체결 총액", "Execution total from photo")} · {unit}<CairnInput name="executionTotal" inputMode="decimal" value={fields.executionTotal ?? ""} onChange={event => edit("executionTotal", event.target.value)} /></CairnField>}
    {executionTotalMode && fields.replaces && (fractional || fields.price) && <CairnField error={requiredMessage("price", "체결 단가를 입력해 주세요.", "Enter the execution price.")}>{t("원거래에 기록된 체결 단가", "Reported execution price")} · {unit}<CairnInput name="price" inputMode="decimal" value={fields.price ?? ""} required={fractional} aria-invalid={missing("price") || undefined} onChange={event => edit("price", event.target.value)} /></CairnField>}
    {problem === "execution_evidence_conflict" && <CairnStatus as="p" role="status" tone="warning">{t("체결 수량·단가·환율과 금액이 맞지 않아요. 비용이 포함된 금액인지 확인해 주세요.", "Execution details disagree. Check quantity, price, FX and whether costs are included.")}</CairnStatus>}
    {oversold && <CairnStatus as="p" id={quantityHint} tone="neutral" role="status">{t(`현재 수량은 ${quantity}${quantityUnit}예요. 입력한 매도일의 수량과 이후 거래를 저장할 때 확인해요.`, `You currently hold ${quantity} ${quantityUnit}. Saving checks holdings on the sale date and all later trades.`)}</CairnStatus>}
    {recordedGross && <CairnField error={requiredMessage("total", "원거래의 비용 제외 금액을 입력해 주세요.", "Enter the original amount before fees and taxes.")}>
      {t("원거래 정산 기준금액 · 비용 제외", "Original settlement before costs")} · {grossCurrency}
      <MoneyInput name="total" aria-invalid={missing("total") || undefined} aria-describedby={missing("total") ? `${errorId}-total` : undefined}
        value={fields.total ?? ""} allowDecimals={grossCurrency === "USD"} onValueChange={value => edit("total", value)} required />
    </CairnField>}
    {!mobileLayout && (fractional || consideration) ? <div className={styles.executionTotal} data-fractional-total={fractional || undefined} aria-live="polite">
      <span>{fractional ? t("계산한 체결금액", "Calculated consideration") : t("총 체결금액", "Total consideration")}</span>
      {consideration ? renderTradeAmount(consideration, t, fractional && consideration.currency === "USD" ? 2 : 0) : <strong>—</strong>}
      <span>{executionTotalMode || (paired && fields.executionTotal) ? t("입력한 체결금액 · 수수료·세금 제외", "Entered consideration · before fees and tax") : t("수량 × 단가 · 수수료·세금 제외", "Quantity × price · before fees and tax")}</span>
    </div> : null}
    <details className={styles.options} onToggle={v40 ? event => {
      const details = event.currentTarget;
      if (!details.open || !details.closest("[data-trade-scroll]")) return;
      // Keep keyboard focus on the disclosure. Reveal the first optional field
      // when expanding just above the review button.
      details.querySelector("input")?.scrollIntoView({block:"nearest", behavior:"instant"});
    } : undefined}>
      <summary>{detailsTitle}<span>{t("선택", "Optional")}</span></summary>
      {(unit === "USD" || fields.executionGrossKrw) && <>
        <CairnField>{t("원화 체결대금 · 비용 제외", "Gross execution in KRW")}
          <MoneyInput name="executionGrossKrw" allowDecimals value={fields.executionGrossKrw ?? ""}
            onValueChange={value => edit("executionGrossKrw", value)} placeholder={t("원", "KRW")} />
        </CairnField>
        {unit === "USD" && <CairnField>{t("실제 적용환율 · 선택", "Reported exchange rate · optional")}
          <MoneyInput name="reportedFxRate" allowDecimals value={fields.reportedFxRate ?? ""}
            onValueChange={value => edit("reportedFxRate", value)} placeholder={t("원 / 달러", "KRW / USD")} />
        </CairnField>}
        <p className={styles.note}>{t("증권사에서 확인한 체결대금이나 환율만 입력하세요. 주문금액은 참고용이에요.", "Enter only broker-confirmed gross or FX. The order amount is for reference.")}</p>
      </>}
      <CairnField>{kind === "buy" ? t("실제 낸 금액 · 비용 포함", "Net debit including costs") : t("실제 받은 금액 · 비용 차감 후", "Net credit after costs")} · KRW
        <MoneyInput name="netSettlementKrw" value={fields.netSettlementKrw ?? ""} onValueChange={value => edit("netSettlementKrw", value)}
          placeholder={t("확인 전에는 비워 두세요", "Leave blank until confirmed")} />
      </CairnField>
      <div className={styles.grid}>{(["fee", "tax"] as const).map(key => {
        const costCurrency = fields[`${key}Currency`] || grossCurrency;
        const label = key === "fee" ? t("수수료", "Fee") : t("세금", "Tax");
        return <div key={key}>
          <CairnField>{label} · {costCurrency}
            <MoneyInput name={key} value={fields[key] ?? ""} allowDecimals={costCurrency === "USD"} onValueChange={value => edit(key, value)}
              placeholder={t("모르면 비워두세요", "Leave blank if unknown")} />
          </CairnField>
          <CairnSelect name={key + "Currency"} aria-label={label + t(" 통화", " currency")} value={costCurrency} onChange={e => edit(key + "Currency", e.target.value)}>
            <option value="KRW">KRW</option><option value="USD">USD</option>
          </CairnSelect>
        </div>;
      })}</div>
      <p className={styles.note}>{t("수수료와 세금은 체결금액과 별도로 한 번만 기록해 주세요. 모르면 비워 두세요.", "Enter fees and taxes separately from the execution amount, once only. Leave unknown costs blank.")}</p>
      <CairnField>{t("메모 · 선택", "Memo · optional")}<CairnInput maxLength={300} value={fields.memo ?? ""} onChange={event => edit("memo", event.target.value)} /></CairnField>
      {(!fractional || fields.replaces && fields.orderPrice) && <CairnField>{t("주문 참고 단가 · 선택", "Order reference price · optional")} · {unit}<CairnInput inputMode="decimal" value={fields.orderPrice ?? ""} onChange={event => edit("orderPrice", event.target.value)} /></CairnField>}
    </details>
    {problem === "invalid_minor_unit" && <CairnStatus as="p" tone="neutral" className={styles.error} role="status">{t("비용과 주문금액은 원화는 정수, 달러는 소수 둘째 자리까지 입력해 주세요. 체결 단가는 그대로 유지하세요.", "Use whole KRW or USD cents for costs and order amounts. Keep the exact execution price.")}</CairnStatus>}
  </>;
}
