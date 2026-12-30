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
  trend:"M3 3v18h18M7 15l4-5 4 2 6-8",
  summary:"M4 6h16M4 12h10M4 18h15",
  contribution:"M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2M8 7h8M8 11h.2m3.8 0h.2m3.8 0h.2M8 15h.2m3.8 0h.2m3.8 0v3M8 18h.2m3.8 0h.2",
} as const;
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
