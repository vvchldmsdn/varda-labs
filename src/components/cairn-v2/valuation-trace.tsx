import { useMemo, useRef, useState } from "react";
import { Button, ChoiceGroup, Input } from "@/components/cairn-ui";
import { useI18n } from "@/components/i18n/locale-provider";
import { holdingMarks, portfolioMarks, valuationTrace } from "@/lib/cairn-v2/valuation-trace";
import { originalCurrentComposition } from "@/lib/cairn-v2/current-value-presentation";
import { historyWithCurrentValue } from "@/lib/cairn-v2/history-current";
import type { BetaView } from "@/lib/cairn-v2/read-contract";
import s from "./valuation-trace.module.css";

type Points = ReturnType<typeof valuationTrace>;
const won = (n: number) => n.toLocaleString("ko-KR", {maximumFractionDigits:0});

function Trace({points, index, detail = false, guides = false}: {points: Points; index: number; detail?: boolean; guides?: boolean}) {
  const focus = points[index];
  return <svg aria-hidden="true" viewBox="0 0 320 138" className={s.trace}>
    {guides && <line x1="12" x2="308" y1={points[0].y} y2={points[0].y} stroke="currentColor" opacity=".24" strokeDasharray="2 5"/>}
    <path fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round"
      d={points.map(p => (p.move ? "M" : "L") + p.x + " " + p.y).join(" ")}/>
    {points.map((p,i) => p.move && points[i+1]?.move !== false && <circle key={p.date} cx={p.x} cy={p.y} r="1.8" fill="currentColor"/>)}
    {guides ? <line x1={focus.x} x2={focus.x} y1="5" y2="114" stroke="currentColor" opacity=".4" strokeDasharray="3 4"/> :
      Array.from({length:19}, (_,i) => <circle key={i} cx={12+i*296/18} cy={117} r=".85" opacity=".33" fill="currentColor"/>)}
    <circle cx={focus.x} cy={focus.y} r="3.2" fill="var(--mobile-up,var(--v16-rise))"/>
    {!detail && <text x={focus.x} y={132} textAnchor="middle" fontSize="10" fill="var(--mobile-muted,var(--v16-muted))">{focus.date.slice(-2)}</text>}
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

export function HoldingTrace({view, assetId, positionKey, mobile}: {view: BetaView; assetId: string | null; positionKey: string; mobile?: boolean}) {
  const {t} = useI18n();
  const [date,setDate] = useState<string>();
  const [days,setDays] = useState(0);
  const gesture = useRef<{id:number; x:number; y:number; dragging:boolean} | null>(null);
  const source = view.domain?.currentValuePresentation;
  const heatmap = view.domain?.heatmap;
  const {all, ranges, current} = useMemo(() => {
    const current = source && originalCurrentComposition(source, "KRW")?.positions.find(row => row.key === positionKey);
    const marks = holdingMarks(heatmap, assetId, current?.value == null ? null : Number(current.value));
    const all = valuationTrace(marks);
    const ranges = mobile && all.length ? [7,14].flatMap(length => {
      const start = Date.parse(all[all.length - 1].date) - (length - 1) * 86400000;
      if (start <= Date.parse(all[0].date)) return [];
      const points = valuationTrace(marks.filter(mark => Date.parse(mark.date) >= start));
      return points.length ? [{length, points}] : [];
    }) : [];
    return {all, ranges, current};
  }, [assetId, heatmap, mobile, positionKey, source]);
  if (!view.domain) return null;
  if (!all.length) return <p role="status">{t("평가액 추이에 필요한 기록이 부족해요.", "Not enough valuation history.")}</p>;
  const range = ranges.find(option => option.length === days);
  const points = range?.points ?? all;
  const selected = points.findIndex(p => p.date === date);
  const index = selected < 0 ? points.length - 1 : selected;
  const focus = points[index];
  function inspect(x: number, rect: DOMRect) {
    const target = (x - rect.left) / rect.width * 320;
    const nearest = points.reduce((best, p) => Math.abs(target - p.x) < Math.abs(target - best.x) ? p : best);
    setDate(nearest.date);
  }
  const isCurrent = focus.date === view.domain.heatmap?.currentDate && current?.value != null && Number(current.value) === focus.value;
  const text = focus.date.replaceAll("-", ".") + " · " + won(focus.value) + t("원", " KRW");
  return <figure className={s.detail} data-holding-trace={mobile || undefined}>
    <figcaption><span>{t("평가액 추이 · 수량 변동 포함","Value incl. trades")}</span><b>{mobile || date || !isCurrent ? text : t("원화 기준", "KRW")}</b></figcaption>
    <div className={s.scrub}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        const dragging = e.pointerType === "mouse";
        gesture.current = {id:e.pointerId, x:e.clientX, y:e.clientY, dragging};
        e.currentTarget.setPointerCapture(e.pointerId);
        if (dragging) {
          e.currentTarget.querySelector("input")?.focus({preventScroll:true});
          inspect(e.clientX, e.currentTarget.getBoundingClientRect());
        }
      }}
      onPointerMove={e => {
        const start = gesture.current;
        if (!start || start.id !== e.pointerId) return;
        if (!start.dragging) {
          const dx = Math.abs(e.clientX - start.x), dy = Math.abs(e.clientY - start.y);
          if (Math.max(dx, dy) < 7) return;
          if (dy >= dx) { gesture.current = null; return; }
          start.dragging = true;
        }
        inspect(e.clientX, e.currentTarget.getBoundingClientRect());
      }}
      onPointerUp={e => {
        if (gesture.current?.id !== e.pointerId) return;
        gesture.current = null;
        inspect(e.clientX, e.currentTarget.getBoundingClientRect());
      }}
      onLostPointerCapture={e => { if (gesture.current?.id === e.pointerId) gesture.current = null; }}>
      <Trace points={points} index={index} detail guides={mobile}/>
      <Input presentation="bare" type="range" min={0} max={points.length - 1} value={index}
        aria-label={t("종목 평가일","Holding valuation date")} aria-valuetext={text}
        onChange={e => setDate(points[e.currentTarget.valueAsNumber].date)}/>
    </div>
    <footer><span>{points[0].date.replaceAll("-", ".")}</span><span>{points[points.length - 1].date.replaceAll("-", ".")}</span></footer>
    {ranges.length > 0 && <ChoiceGroup className={s.window} appearance="underline" label={t("평가액 추이 기간", "Valuation period")}>
      {[...ranges.map(option => option.length), 0].map(length =>
        <Button key={length} type="button" variant="bare" aria-pressed={(range?.length ?? 0) === length}
          onClick={() => {setDays(length);setDate(undefined);}}>
          {length ? t(length + "일", length + "D") : t("조회 구간", "Available")}
        </Button>)}
    </ChoiceGroup>}
  </figure>;
}
