import { hasPartialValuation } from "./history-observations.ts";
import type { BetaHeatmapRead } from "./heatmap-contract";
import type { BetaView } from "./read-contract";

export type Mark = { date: string; value: number | null; segment?: string };

export function holdingMarks(heatmap: BetaHeatmapRead | undefined, assetId: string | null, currentKrw: number | null): Mark[] {
  if (!assetId || !heatmap?.history || heatmap.state === "unavailable") return [];
  // Historical values belong to a position, not to every account holding the same symbol.
  const rows = heatmap.history.rows.filter(row => row.holdingId === assetId);
  return rows.length === 1 ? rows[0].cells.map(cell => ({date: cell.date, value: cell.date === heatmap.currentDate ? currentKrw : cell.marketValueKrw})) : [];
}

export function portfolioMarks(view: BetaView): Mark[] {
  if (view.domain && (view.domain.historyDisplayCurrency !== "KRW" ||
      !["ready","partial"].includes(view.domain.historyState))) return [];
  return view.history.slice(-24).map(row => ({
    date: row.date, segment: row.valueSegment ?? row.segment,
    value: hasPartialValuation(row) ? null : row.valueKrw,
  }));
}

// Keep time on the x-axis, including missing days. Never join incompatible segments.
export function valuationTrace(marks: readonly Mark[]) {
  const byDate = new Map<string, Mark | null>();
  for (const mark of marks) byDate.set(mark.date, byDate.has(mark.date) ? null : mark);
  const points = [...byDate.values()].flatMap(mark => {
    if (!mark || mark.value == null || !Number.isFinite(mark.value)) return [];
    const time = Date.parse(mark.date + "T00:00:00Z");
    return Number.isFinite(time) ? [{...mark, value: mark.value, time}] : [];
  }).sort((a,b) => a.time - b.time);
  if (points.length < 2) return [];
  const values = points.map(p => p.value);
  const min = Math.min(...values), range = Math.max(...values) - min;
  const start = points[0].time, duration = points[points.length - 1].time - start;
  if (!duration) return [];
  return points.map((p,i) => ({
    date: p.date, value: p.value,
    x: 12 + (p.time - start) / duration * 296, y: range ? 100 - (p.value - min) / range * 88 : 56,
    move: !i || p.time - points[i-1].time !== 86400000 || points[i-1].segment !== p.segment,
  }));
}
