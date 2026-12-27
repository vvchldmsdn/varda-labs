"use client";

import { useRef } from "react";
import { Button } from "@/components/cairn-ui";
import { DateRange } from "@/components/cairn-ui/date-range";
import { useI18n } from "@/components/i18n/locale-provider";
import type { LabPeriodDraft } from "@/lib/lab-period-draft";
import { isRiskDate } from "@/lib/portfolio-risk-calendar";
import { labPeriodPresets } from "./lab-presentation";
import styles from "./lab-period-bar.module.css";

type Props = {
  dates: readonly string[];
  observedDates: readonly string[];
  initial: LabPeriodDraft;
  draft: LabPeriodDraft;
  dirty: boolean;
  ready: boolean;
  immediate?: boolean;
  pending: boolean;
  setDraft: (draft: LabPeriodDraft) => void;
  apply: () => void;
  reset: () => void;
};

export function LabPeriodBar({ dates, observedDates, initial, draft, dirty, ready, immediate, pending, setDraft, apply, reset }: Props) {
  const { t, locale } = useI18n();
  const bar = useRef<HTMLDivElement>(null);
  const presets = labPeriodPresets(dates).map(({ days, start, end }) => ({
    start, end, label: days ? t(days + "일", days + "D") : t("최대", "Max"),
    title: days ? undefined : t("불러온 기간 전체", "Full loaded range"),
  }));
  const explicit = !!initial.start || !!initial.end;
  const current = { start: observedDates[0], end: observedDates[observedDates.length - 1] };
  const blank = !draft.start && !draft.end;
  const valid = !blank && isRiskDate(draft.start) && isRiskDate(draft.end) && draft.start < draft.end;
  const outside = !blank && (!valid || !dates.includes(draft.start) || !dates.includes(draft.end));
  const discard = () => {
    setDraft(initial);
    requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>("input:enabled,button:enabled")?.focus({ preventScroll: true }));
  };
  return <div ref={bar} className={styles.bar} data-period-bar="" data-immediate={immediate || undefined} aria-busy={pending} onKeyDown={event => {
    if (event.key === "Escape" && dirty && !pending && !event.defaultPrevented) {
      event.preventDefault();
      discard();
    }
  }}>
    {outside && <div role="status" className={styles.notice}>
      {valid ? t("직접 입력한 기간", "Custom dates") : t("시작일과 종료일을 확인해 주세요", "Check both dates")}
      <span>{draft.start || "—"} ~ {draft.end || "—"}</span>
    </div>}
    <DateRange compact locale={locale} dates={dates} value={blank && !dirty ? current : draft}
      presets={presets} disabled={pending} onChange={next => {
        const original = ready && !explicit && next.start === current.start && next.end === current.end;
        setDraft(original ? initial : { ...draft, ...next });
      }}
      actions={immediate ? null : dirty ? <div className={styles.actions}>
        <Button variant="bare" type="button" disabled={pending} onClick={discard}>{t("취소", "Undo")}</Button>
        <Button variant="primary" type="button" disabled={pending || (!blank && !valid)}
          onClick={blank ? reset : apply}>{blank ? t("기본 적용", "Default") : t("적용", "Apply")}</Button>
      </div> : explicit ? <div className={styles.actions}>
        <Button type="button" variant="bare" disabled={pending} onClick={reset}>{t("기본 기간", "Default")}</Button>
      </div> : null} />
  </div>;
}
