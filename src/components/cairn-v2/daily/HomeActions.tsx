"use client";
import { useI18n } from "@/components/i18n/locale-provider";
import { Button } from "@/components/cairn-ui";
import s from "./actions.module.css";

export type HomeAction = "today" | "brief" | "trend" | "contribution";
export type HomeActionsProps = {
  historyVisible: boolean;
  onAction: (action: HomeAction, trigger: HTMLButtonElement) => void;
};

// Keep the React owner's existing navigation and focus stack. No extra network calls.
const paths = {
  today:"M2 12h5l3-8 4 16 3-8h5",
  brief:"M6 3.5h12a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1M8.5 8h7m-7 4h7m-7 4h4",
  trend:"M3.25 3.5v16.7h17.7 M6.6 14.9l4.5-5.2 3.8 2.8 5.55-7.2",
  summary:"M4 6h16M4 12h10M4 18h15",
  contribution:"M6.75 2.1h10.5a2.55 2.55 0 0 1 2.55 2.55v14.7a2.55 2.55 0 0 1-2.55 2.55H6.75a2.55 2.55 0 0 1-2.55-2.55V4.65A2.55 2.55 0 0 1 6.75 2.1Z M8 6.8h8 M8 11h.13m3.8 0h.13m3.8 0H16 M8 14.4h.13m3.8 0h.13m3.94 0v3.5 M8 17.9h.13m3.8 0h.13",
} as const;
export function BriefingIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d={paths.brief}/></svg>;
}
export function HomeActions({historyVisible,onAction}:HomeActionsProps) {
  const {t}=useI18n();
  const items:readonly [HomeAction,string][]=[
    ["today",t("오늘 변동","Today")],["brief",t("브리핑","Brief")],
    ["trend",historyVisible?t("자산 요약","Summary"):t("자산 추이","Trend")],
    ["contribution",t("추가 투자","Invest")],
  ];
  return <div role="group" aria-label={t("홈 바로가기","Home actions")} className={s.row}>
    {items.map(([id,text])=><Button variant="bare" key={id} type="button"
      data-home-action={id} aria-haspopup={id==="trend"?undefined:"dialog"}
      onClick={event=>onAction(id,event.currentTarget)}>
      <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" stroke="currentColor"
        strokeWidth="1.43" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[id==="trend"&&historyVisible?"summary":id]}/>
      </svg>
      <span>{text}</span>
    </Button>)}
  </div>;
}
