import { Button } from "@/components/cairn-ui";
import { useState } from "react";
import { useI18n } from "@/components/i18n/locale-provider";
import { percent, type HoldingSummary, HoldingReadStatus } from "./v16-holding-read";
import type { ReadState } from "@/lib/cairn-v2/read-contract";
import s from "./v38-mobile-home.module.css";

const colors = ["#677fa5","#9baacc","#b4a8c7","#c8b6ae","#8c9bb8","#91a8ba","#7b8ba3","#aebed0","#d1bcb4","#9ca7b9"];
const turn = Math.PI * 2;
function pebble(start: number, end: number) {
  const outer = 74, inner = 52, span = end - start;
  const sine = Math.sin(Math.min(Math.PI, span) / 2);
  const corner = .999 * Math.min(10, outer * sine / (1 + sine), sine < 1 ? inner * sine / (1 - sine) : Infinity);
  const outerInset = Math.asin(corner / (outer - corner)), innerInset = Math.asin(corner / (inner + corner));
  const outerWall = Math.sqrt(outer * outer - 2 * outer * corner), innerWall = Math.sqrt(inner * inner + 2 * inner * corner);
  const point = (r: number, angle: number) => (80 + r * Math.cos(angle)).toFixed(3) + " " + (80 + r * Math.sin(angle)).toFixed(3);
  const cap = "A " + corner + " " + corner + " 0 0 1 ";
  return [
    "M " + point(outer,start + outerInset), "A 74 74 0 " + Number(span - 2 * outerInset > Math.PI) + " 1 " + point(outer,end - outerInset),
    cap + point(outerWall,end), "L " + point(innerWall,end), cap + point(inner,end - innerInset),
    "A 52 52 0 " + Number(span - 2 * innerInset > Math.PI) + " 0 " + point(inner,start + innerInset),
    cap + point(innerWall,start), "L " + point(outerWall,start), cap + point(outer,start + outerInset), "Z",
  ].join(" ");
}

export function MobileAllocationRing({ rows, count, selected }: { rows: HoldingSummary[]; count: number | null; selected?: HoldingSummary }) {
  const { t } = useI18n();
  const parts = ringShapes(rows);
  return <span className={s.ring}><svg viewBox="0 0 160 160" aria-hidden>
    {!parts.length && <circle cx="80" cy="80" r="63" fill="none" stroke="currentColor" opacity=".12" strokeWidth="18"/>}
    {parts.map(({ row, d }, i) => <path key={row.key} d={d} fill={colors[i % colors.length]} opacity={!selected || selected.key === row.key ? 1 : .32}/>)}
  </svg><span className={s.ringLabel}><span>{selected?.name ?? t("포트 구성", "Allocation")}</span>
    <strong>{selected ? percent(selected.weight) : count ?? "—"}{!selected && <small>{t("종목", "assets")}</small>}</strong>
  </span></span>;
}

function ringShapes(rows: HoldingSummary[]) {
  const parts = rows.filter(row => row.weight !== null && row.weight > 0);
  const sum = parts.reduce((total, row) => total + row.weight!, 0);
  const gap = Math.min(.05, Math.PI / Math.max(parts.length,1));
  const angle = turn - parts.length * gap;
  let cursor = -Math.PI / 2 + gap / 2;
  return parts.map(row => {
    const end = cursor + angle * row.weight! / sum;
    const d = pebble(cursor, end);
    cursor = end + gap;
    return { row, d };
  });
}

export function MobileAllocationDetail({ rows, state, count, balance, onDrift, onHoldings }: {
  rows: HoldingSummary[]; count: number | null; state: ReadState; balance: string | null;
  onDrift: () => void; onHoldings: () => void;
}) {
  const { t } = useI18n();
  const [key, select] = useState<string | null>(null);
  const selected = rows.find(row => row.key === key);
  return <div className={s.detail}>
    <div className={s.detailRing}><MobileAllocationRing rows={rows} count={count} selected={selected}/></div>
    <div className={s.total}><span>{state === "partial" ? t("확인된 평가 소계","Confirmed subtotal") : t("전체 평가액","Total value")}</span><strong>{balance ?? "—"}</strong></div>
    <div className={s.labels}><span>{t("종목 · 평가액","Holding · Value")}</span><span>{t("현재","Current")}</span><span>{t("목표","Target")}</span></div>
    {!rows.length && <HoldingReadStatus state={state} className={s.empty}/>}
    {rows.map((row,i) => <Button variant="bare" key={row.key} type="button" className={s.weightRow} aria-pressed={row.key === key} onClick={() => select(row.key === key ? null : row.key)}>
      <span><i aria-hidden style={{background:colors[i % colors.length]}}/><span><b>{row.name}</b><small>{row.amount}</small></span></span><b>{percent(row.weight)}</b><span>{percent(row.target)}</span>
    </Button>)}
    {state === "partial" && <small>{t("비중은 확인된 소계 기준이에요.","Weights use the confirmed subtotal.")}</small>}
    <div className={s.detailActions}><Button variant="bare" type="button" onClick={onDrift}>{t("목표 비중 편차","Target drift")}</Button><Button variant="bare" type="button" onClick={onHoldings}>{t("보유 종목 상세","Holding details")}</Button></div>
  </div>;
}
