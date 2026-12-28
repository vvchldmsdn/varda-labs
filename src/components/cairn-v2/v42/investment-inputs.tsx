"use client";
import { Field, Button, Input } from "@/components/cairn-ui";
import { Pencil } from "lucide-react";
import type { CSSProperties } from "react";
import { useI18n } from "@/components/i18n/locale-provider";

type InputProps = {
  id: string;
  text: string;
  floor: string;
  savedFloor?: number | null;
  invalid: boolean;
  invalidFloor: boolean;
  onAmount: (text: string) => void;
  onFloor: (value: string) => void;
};
export function InvestmentInputs({
  id,
  text,
  floor,
  savedFloor,
  invalid,
  invalidFloor,
  onAmount,
  onFloor,
}: InputProps) {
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
          onChange={(e) => onAmount(e.target.value)}
        />
        <span>{t("만원", "× ₩10k")}</span>
      </Field>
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
