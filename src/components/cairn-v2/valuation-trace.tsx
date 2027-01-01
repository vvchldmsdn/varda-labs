import { useState } from "react";
import { Button, Input } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { holdingMarks, portfolioMarks, valuationTrace } from "@/lib/cairn-v2/valuation-trace";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { historyWithCurrentValue } from "@/lib/cairn-v2/history-current";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import s from "./valuation-trace.module.css";

type Points = ReturnType<typeof valuationTrace>;
const won = (n: number) => n.toLocaleString("ko-KR", {maximumFractionDigits:0});

function Trace({points, index}: {points: Points; index: number}) {
  const focus = points[index];
  return <svg aria-hidden="true" viewBox="0 0 320 138" className={s.trace}>
    <path fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round"
      d={points.map(p => (p.move ? "M" : "L") + p.x + " " + p.y).join(" ")}/>
    {points.map((p,i) => p.move && points[i+1]?.move !== false && <circle key={p.date} cx={p.x} cy={p.y} r="1.8" fill="currentColor"/>)}
    {Array.from({length:19}, (_,i) => <circle key={i} cx={12+i*296/18} cy={117} r=".85" opacity=".33" fill="currentColor"/>)}
    <circle cx={focus.x} cy={focus.y} r="3.2" fill="var(--mobile-up,var(--v16-rise))"/>
    <text x={focus.x} y={132} textAnchor="middle" fontSize="10" fill="var(--mobile-muted,var(--v16-muted))">{focus.date.slice(-2)}</text>
  </svg>;
}

export function HomeTrace({view, open}: {view: BetaView; open: () => void}) {
  const {t} = useI18n();
  const points = valuationTrace(portfolioMarks(historyWithCurrentValue(view)));
  if (!points.length) return null;
  const last = points[points.length - 1];
  return <Button variant="bare" type="button" className={s.preview} onClick={open}
    aria-label={t("평가액 추이 보기", "View value history") + " · " + points[0].date + " – " + last.date}>
    <Trace points={points} index={points.length - 1}/>
  </Button>;
}

export function HoldingTrace({view, assetId, positionKey}: {view: BetaView; assetId: string | null; positionKey: string}) {
  const {t} = useI18n();
  const [date,setDate] = useState<string>();
  if (!view.domain) return null;
  const source = view.domain.currentValuePresentation;
  const current = source && originalCurrentComposition(source, "KRW")?.positions.find(row => row.key === positionKey);
  const points = valuationTrace(holdingMarks(view.domain.heatmap, assetId, current?.value == null ? null : Number(current.value)));
  if (!points.length) return <p role="status">{t("평가액 추이에 필요한 기록이 부족해요.", "Not enough valuation history.")}</p>;
  const selected = points.findIndex(p => p.date === date);
  const index = selected < 0 ? points.length - 1 : selected;
  const focus = points[index];
  function inspect(x: number, rect: DOMRect) {
    const target = (x - rect.left) / rect.width * 320;
    const nearest = points.reduce((best, p) => Math.abs(target - p.x) < Math.abs(target - best.x) ? p : best);
    setDate(nearest.date);
  }
  const text = focus.date.replaceAll("-", ".") + " · " + won(focus.value) + t("원", " KRW");
  return <figure className={s.detail}>
    <figcaption><span>{t("평가액 추이 · 수량 변동 포함","Value incl. trades")}</span><b>{text}</b></figcaption>
    <div className={s.scrub}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.querySelector("input")?.focus({preventScroll:true});
        e.currentTarget.setPointerCapture(e.pointerId);
        inspect(e.clientX, e.currentTarget.getBoundingClientRect());
      }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) inspect(e.clientX, e.currentTarget.getBoundingClientRect());
      }}>
      <Trace points={points} index={index}/>
      <Input presentation="bare" type="range" min={0} max={points.length - 1} value={index}
        aria-label={t("종목 평가일","Holding valuation date")} aria-valuetext={text}
        onChange={e => setDate(points[e.currentTarget.valueAsNumber].date)}/>
    </div>
    <footer><span>{points[0].date}</span><span>{points[points.length - 1].date}</span></footer>
  </figure>;
}
