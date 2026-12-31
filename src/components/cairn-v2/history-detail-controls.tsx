"use client";
import { Button as CairnButton, ChoiceGroup } from "@/components/cairn-ui";

import { useBetaPreferences } from "./beta-provider";
import { historyPeriods } from "@/lib/cairn-v2/read-presentation";
import { useV38Mobile } from "./use-v38-mobile";
import { useI18n } from "@/components/i18n/locale-provider";

export function HistoryDate({ date }: { date: string }) {
  return <time dateTime={date}>{date.replaceAll("-", ".")}</time>;
}

/** Existing home/detail controls; state ownership and button semantics are unchanged. */
export function MetricControls({ compact = false, impactActive = false, onImpactChange }: {
  compact?: boolean; impactActive?: boolean; onImpactChange?: (active: boolean) => void;
}) {
  const { metric, setMetric } = useBetaPreferences();
  const { t } = useI18n();
  function select(metric: "value" | "return") {
    onImpactChange?.(false);
    setMetric(metric);
  }
  return <ChoiceGroup appearance={compact ? "segmented" : "underline"} label={t("히스토리 보기", "History view")}>
    <CairnButton variant="bare" type="button" aria-pressed={!impactActive && metric === "value"} onClick={() => select("value")}>{t("평가액", "Value")}</CairnButton>
    <CairnButton variant="bare" type="button" aria-pressed={!impactActive && metric === "return"} onClick={() => select("return")}>{t("수익률", "Return")}</CairnButton>
    {onImpactChange && <CairnButton variant="bare" type="button" aria-pressed={impactActive} onClick={() => onImpactChange(true)}>{t("가격·환율 영향", "Price & FX impact")}</CairnButton>}
  </ChoiceGroup>;
}

export function PeriodControls({ detail = false, allPeriods = false, summary = false }: { detail?: boolean; allPeriods?: boolean; summary?: boolean } = {}) {
  const { period, setPeriod, metric } = useBetaPreferences();
  const { t } = useI18n();
  const mobile = useV38Mobile();
  // Preserve the active selection when rotating or restoring a historical date.
  const options = summary ? historyPeriods.filter(option => option === period || (option !== "ALL" && option !== "1Y"))
    : allPeriods || (detail && metric === "return") ? historyPeriods
    : historyPeriods.filter(option => option === period || option !== (mobile ? "ALL" : "1Y"));
  const labels = { "1M": t("1개월", "1M"), "3M": t("3개월", "3M"), "6M": t("6개월", "6M"), "1Y": t("1년", "1Y"), "ALL": t("전체", "All") };
  return <ChoiceGroup appearance="segmented" label={detail ? t("히스토리 기간", "History period") : t("조회 기간", "Date range")}>
    {options.map(option => <CairnButton variant={detail ? "selection" : "bare"} key={option} type="button" aria-label={labels[option]} aria-pressed={option === period} onClick={() => setPeriod(option)}>
      {labels[option]}
    </CairnButton>)}
  </ChoiceGroup>;
}
