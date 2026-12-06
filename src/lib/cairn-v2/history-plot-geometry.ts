type PlotPoint = { x: number; y: number };

// PCHIP interpolation from the V28 reference. It preserves data knots and
// does not overshoot each interval's range.
function endpoint(h0: number, h1: number, d0: number, d1: number) {
  const slope = d0 + h0 / (h0 + h1) * (d0 - d1);
  if (!d0 || Math.sign(slope) !== Math.sign(d0)) return 0;
  return Math.sign(d0) !== Math.sign(d1) && Math.abs(slope) > 3 * Math.abs(d0) ? 3 * d0 : slope;
}

export function historyCurve(points: readonly PlotPoint[]) {
  const [first] = points;
  if (!first) return "";
  const h = points.slice(1).map((point, index) => point.x - points[index].x);
  const d = h.map((gap, index) => (points[index + 1].y - points[index].y) / gap);
  const smooth = h.length >= 2 && h.every(gap => gap > 0) && d.every(Number.isFinite);
  const slopes = smooth ? points.map((_, index) => {
    if (index === 0) return endpoint(h[0], h[1], d[0], d[1]);
    if (index === h.length) return endpoint(h[index - 1], h[index - 2], d[index - 1], d[index - 2]);
    const before = d[index - 1], after = d[index];
    if (!before || !after || Math.sign(before) !== Math.sign(after)) return 0;
    const w1 = 2 * h[index] + h[index - 1], w2 = h[index] + 2 * h[index - 1];
    return (w1 + w2) / (w1 / before + w2 / after);
  }) : null;
  return [`M${first.x},${first.y}`, ...h.map((gap, index) => {
    const from = points[index], to = points[index + 1], third = gap / 3;
    const controls = slopes && [from.x + third, from.y + slopes[index] * third, to.x - third, to.y - slopes[index + 1] * third];
    return controls?.every(Number.isFinite) ? `C${controls.join(",")},${to.x},${to.y}` : `L${to.x},${to.y}`;
  })].join(" ");
}

export type PlotReading = { date: string; value: number | null; segment?: string | null; live?: boolean; estimated?: boolean; basisDate?: string | null; partial?: boolean };

export function historyPlotRuns(rows: readonly PlotReading[]) {
  const runs: PlotReading[][] = [];
  let run: PlotReading[] | undefined;
  for (const row of rows) {
    if (row.value === null || !Number.isFinite(row.value) || row.live || row.partial) {
      run = undefined;
      continue;
    }
    const last = run?.at(-1);
    if (!run || !last || last.segment !== row.segment || last.date >= row.date) {
      run = [];
      runs.push(run);
    }
    run.push(row);
  }
  return runs;
}

export type HistorySeries = Readonly<{ value: boolean; return: boolean }>;
export const initialHistorySeries: HistorySeries = { value: true, return: false };

export function toggleHistorySeries(series: HistorySeries, metric: keyof HistorySeries): HistorySeries {
  const other = metric === "value" ? "return" : "value";
  return series[metric] && !series[other] ? series : { ...series, [metric]: !series[metric] };
}
