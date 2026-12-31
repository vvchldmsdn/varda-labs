"use client";
import { Field, Button, Input } from "@/components/cairn-ui";
import { Pencil } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { projectContributionOrderPlan, type ContributionOrderSettings } from "@/lib/cairn-v2/contribution-order-plan";
import { buildContributionOrderResult } from "@/lib/cairn-v2/contribution-order-result";
import { parseMinimumBuyPct, wonFromManwon, type BetaContributionRead } from "@/lib/cairn-v2/planning-contract";
import s from "../v38-investment-sheet.module.css";

type InputProps = {
  id: string;
  text: string;
  floor: string;
  savedFloor?: number | null;
  read?: BetaContributionRead;
  orders: ContributionOrderSettings;
  excludedSales: readonly string[];
  invalid: boolean;
  invalidFloor: boolean;
  onAmount: (text: string) => void;
  onFloor: (value: string) => void;
};

function AmountRuler({read, orders, excludedSales, text, floor, savedFloor, onAmount}: InputProps) {
  const {t} = useI18n();
  const won = wonFromManwon(text);
  const amount = won == null ? 0 : Number(won) / 10000;
  const request = useMemo(() => {
    const basis = read?.orderBasis;
    const policy = basis?.executionPolicy;
    const minimum = parseMinimumBuyPct(floor || undefined);
    if (!read?.result || !basis || basis.unavailable.length || !policy || won == null || !minimum.ok) return null;
    const minimumExecutionRatioPct = minimum.value ?? savedFloor;
    if (minimumExecutionRatioPct == null) return null;
    return {strategy:read.result, orders, basis:{...basis, executionPolicy:{
      ...policy, cashAmountKrw:Number(won), minimumExecutionRatioPct, excludedSellKeys:excludedSales, pnlSigns:undefined,
    }}};
  }, [read, orders, excludedSales, won, floor, savedFloor]);
  const [preview, setPreview] = useState<{request:typeof request; buys:number; left:number} | null>(null);
  useEffect(() => {
    if (!request) return;
    // Re-run the existing engine only with an admitted execution policy.
    // Moving the ruler never submits or saves a changed calculation.
    const timer = setTimeout(() => {
      const projection = projectContributionOrderPlan(request.basis, request.orders);
      if (projection.status !== "ready" || projection.constraints.includes("missing_order_data")) return;
      const plan = buildContributionOrderResult(request.strategy, request.basis, projection, request.orders.useCashLimits);
      if (plan.plannedPrincipalKrw !== null && plan.unusedAmountKrw !== null) {
        setPreview({request, buys:plan.plannedPrincipalKrw, left:plan.unusedAmountKrw});
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [request]);
  const money = (n: number) => Math.round(n).toLocaleString("ko-KR");
  return <div className={s.ruler}>
    <Input presentation="bare" type="range" min={0} max={500} step={5} value={Math.min(amount,500)}
      aria-label={t("추가 금액 조절","Adjust investment")}
      aria-valuetext={won == null ? t("금액 미입력","No amount") : t(amount+"만원", "₩"+money(Number(won)))}
      onChange={e => onAmount(e.target.value)}/>
    <small aria-live="polite">{preview && preview.request === request
      ? t("예상 매수 "+money(preview.buys)+"원 · 잔액 "+money(preview.left)+"원", "Estimated buys ₩"+money(preview.buys)+" · Left ₩"+money(preview.left))
      : t("0 ~ 500만원 · 5만원 단위","₩0–5M · ₩50k steps")}</small>
  </div>;
}

export function InvestmentInputs(props: InputProps) {
  const {id, text, floor, savedFloor, invalid, invalidFloor, onAmount, onFloor} = props;
  const { t } = useI18n();
  return (
    <section className="tiGlass tiInputs">
      <Field presentation="bare" className="tiAmount">
        <span>
          {t("추가 금액", "Add")} <Pencil size={12} strokeWidth={1.65} aria-hidden="true" />
        </span>
        <Input presentation="bare"
          aria-label={t("신규 투자금 (만원)", "New investment (₩10,000)")}
          id={id}
          type="text"
          name="cashAmountManwon"
          inputMode="decimal"
          enterKeyHint="go"
          autoComplete="off"
          placeholder="0"
          data-v16-initial-focus
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? id + "-error" : undefined}
          value={text}
          style={{ "--len": Math.max(1, text.length) } as CSSProperties}
          onChange={(e) => onAmount(e.target.value.replaceAll(",", ""))}
        />
        <span>{t("만원", "× ₩10k")}</span>
      </Field>
      <AmountRuler {...props}/>
      <div className="tiQuick" role="group" aria-label={t("투입 금액 빠른 선택", "Investment presets")}>
        {[50, 100, 200, 500].map((n) => (
          <Button variant="bare" key={n} type="button" aria-pressed={Number(text) === n} onClick={() => onAmount(String(n))}>
            {t(n + "만", "₩" + n / 100 + "M")}
          </Button>
        ))}
      </div>
      <Field presentation="bare" className="tiFloor">
        <span>
          {t("최소 매수 비율", "Minimum buy")} <Pencil size={12} strokeWidth={1.65} aria-hidden="true" />
        </span>
        <Input presentation="bare"
          aria-label={t("최소 매수 비율 (%)", "Minimum buy ratio (%)")}
          id={id + "-floor"}
          value={floor}
          inputMode="decimal"
          placeholder={savedFloor != null ? String(savedFloor) : t("저장값", "Saved")}
          autoComplete="off"
          aria-invalid={invalidFloor || undefined}
          aria-describedby={invalidFloor ? id + "-floor-help" : undefined}
          onChange={(e) => onFloor(e.target.value)}
        />
        <span>{floor || savedFloor != null ? "%" : null}</span>
      </Field>
      {invalid && (
        <p role="alert" id={id + "-error"}>
          {t("0원부터 1,000억 원까지 원 단위로 입력해 주세요.", "Enter a whole amount from ₩0 to ₩100 billion.")}
        </p>
      )}
      {invalidFloor && (
        <p role="alert" id={id + "-floor-help"}>
          {t("0~100 사이의 비율을 소수 둘째 자리까지 입력해 주세요.", "Enter 0–100 with up to two decimal places.")}
        </p>
      )}
    </section>
  );
}
