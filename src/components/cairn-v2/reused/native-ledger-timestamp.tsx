"use client";
import { Field as CairnField, Input as CairnInput } from "@/components/cairn-ui";

import { useI18n } from "./native-locale";

/** Editing the date/minute never truncates the retained event seconds/milliseconds. */
export function NativeLedgerTimestamp({ label, name, value, onMinuteChange, onChange }: { label:string; name:string; value:string; onMinuteChange:(minute:string)=>void; onChange:(value:string)=>void }) {
  const { t } = useI18n();
  const [date, time = ""] = value.split("T");
  const minute = time.slice(0, 5);
  return <div className="cairn-timestamp"><span>{label}</span><div>
    <CairnField><span>{t("기록 날짜", "Record date")}</span><CairnInput type="date" value={date} required onChange={event=>onMinuteChange(`${event.target.value}T${minute}`)} /></CairnField>
    <CairnField><span>{t("기록 시간", "Record time")}</span><CairnInput type="time" value={minute} step="60" required onChange={event=>onMinuteChange(`${date}T${event.target.value}`)} /></CairnField>
  </div><details className="cairn-details"><summary>{t("초 단위 시각 확인·수정", "Review or edit exact time")}</summary><CairnField>{t("정확한 기록 시각", "Exact recorded time")}<CairnInput name={name} type="datetime-local" step="0.001" value={date && minute ? value : ""} required onChange={event=>onChange(event.target.value)} /></CairnField></details></div>;
}
