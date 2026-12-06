"use client";
import { Button, Field, Form, Input } from "@/components/cairn-ui";

import { useId, useRef, useState } from "react";
import { ArrowUpRight, Leaf, SlidersHorizontal } from "lucide-react";
import { useI18n } from "@/components/i18n/locale-provider";
import { parseMinimumBuyPct } from "@/lib/cairn-v2/planning-contract";
import type { BetaContext } from "@/lib/cairn-v2/navigation";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import { useV16InvestmentDraft } from "./v16-investment-draft";
import css from "./v16-investment.module.css";

export function V16InvestmentCard({
  view,
  context,
  onView,
  className,
}: {
  view: BetaView;
  context: BetaContext;
  className?: string;
  onView: (trigger: HTMLElement, amount?: string, entry?: "settings") => void;
}) {
  const { t } = useI18n();
  const draft = useV16InvestmentDraft();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const [validate, setValidate] = useState(false);
  const isKrw = context.currency === "KRW";
  const invalid = validate && draft?.won == null;
  const configuredFloor = parseMinimumBuyPct(context.minBuyPct);
  const ratio = configuredFloor.ok
    ? configuredFloor.value ?? view.domain?.planning?.contribution?.result?.calculationParameters?.minimumExecutionRatioPct
    : undefined;
  return (
    <article id="beta-contribution" tabIndex={-1} aria-label={t("추가 투자", "Additional investment")} data-beta-card="contribution" className={`${css.feature} ${className ?? ""}`}>
      <div className={css.top}>
        <span className={css.icon}>
          <Leaf size={17} aria-hidden />
        </span>
        <div>
          <h3>{t("추가 투자", "Additional investment")}</h3>
          <span>{view.scopeLabel}</span>
        </div>
        <Button
          variant="bare"
          type="button"
          data-expand
          className={css.settings}
          aria-label={t("추가 투자 설정", "Investment settings")}
          aria-haspopup="dialog"
          onClick={(e) => onView(e.currentTarget, undefined, "settings")}
        >
          <SlidersHorizontal size={15} aria-hidden />
        </Button>
      </div>
      <Form
        className={css.cardForm}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!isKrw || !draft || !submit.current) return;
          if (draft.won === null) {
            setValidate(true);
            input.current?.focus();
            return;
          }
          setValidate(false);
          onView(
            input.current && document.activeElement === input.current ? input.current : submit.current,
            draft.won,
          );
        }}
      >
        <Field htmlFor={errorId + "-amount"}>{t("이번에 얼마를 더할까요?", "How much will you add?")}</Field>
        <div className={css.amount}>
          <Input
            presentation="amount"
            id={errorId + "-amount"}
            ref={input}
            type="text"
            inputMode="decimal"
            enterKeyHint="go"
            aria-label={t("추가 투자 금액 (만원)", "Investment amount (₩10,000)")}
            autoComplete="off"
            placeholder="0"
            disabled={!isKrw}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : errorId + "-converted"}
            value={draft?.text ?? ""}
            onChange={(e) => draft?.setText(e.target.value)}
          />
          <span>{t("만원", "× ₩10k")}</span>
        </div>
        <small id={errorId + "-converted"} className={css.converted}>
          {draft?.won == null ? "—" : Number(draft.won).toLocaleString("ko-KR") + t("원", " KRW")}
        </small>
        {invalid && (
          <p id={errorId} role="alert">
            {t(
              "0원부터 1,000억 원까지 원 단위로 입력해 주세요.",
              "Enter an amount from ₩0 to ₩100 billion in whole won.",
            )}
          </p>
        )}
        <div className={css.presets} role="group" aria-label={t("투자금 바로가기", "Investment presets")}>
          {[50, 100, 200, 500].map((value) => (
            <Button
              variant="bare"
              type="button"
              key={value}
              disabled={!isKrw}
              aria-label={value + t("만원", " × ₩10k")}
              aria-pressed={draft?.won === String(value * 10000)}
              onClick={() => {
                draft?.setText(String(value));
                setValidate(false);
              }}
            >
              {value}
            </Button>
          ))}
        </div>
        <div className={css.foot}>
          <span>
            {t("최소 매수", "Minimum buy")} <b>{ratio == null ? "—" : ratio + "%"}</b>
          </span>
          <Button variant="bare" ref={submit} className={css.calculate} aria-haspopup="dialog" type="submit" disabled={!isKrw}>
            {t("계산", "Calculate")} <ArrowUpRight size={14} aria-hidden />
          </Button>
        </div>
        {!isKrw && <small className={css.notice}>{t("원화 보기에서 계산할 수 있어요.", "Switch to KRW to calculate.")}</small>}
      </Form>
    </article>
  );
}
