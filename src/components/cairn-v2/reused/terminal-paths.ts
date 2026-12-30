import type { SimulationFanPathSource } from "./simulation-presentation";

export type EndTone = "gain" | "loss" | "flat" | "missing";
export type EndSummary = Readonly<{
  counts: Readonly<Record<EndTone, number>>;
  ends: readonly (number | null)[];
}>;

export function endTone(value: number | null | undefined): EndTone {
  if (value == null || !Number.isFinite(value) || value < 0) return "missing";
  return value > 100 ? "gain" : value < 100 ? "loss" : "flat";
}

/** Path indices are local to the displayed set, not the original draw IDs. */
export function summarizeEnds(source: SimulationFanPathSource, horizon: number): EndSummary {
  const counts = { gain: 0, loss: 0, flat: 0, missing: 0 };
  const ends: (number | null)[] = [];
  const count = source.kind === "all" ? source.paths.pathCount : source.paths.length;
  for (let i = 0; i < count; i++) {
    let value: number | undefined;
    if (Number.isSafeInteger(horizon) && horizon > 0) {
      if (source.kind === "all") {
        if (source.paths.horizon === horizon) value = source.paths.values[i * (horizon + 1) + horizon];
      } else {
        const point = source.paths[i]?.points.at(-1);
        if (point?.stepIndex === horizon) value = point.indexValue;
      }
    }
    const tone = endTone(value);
    counts[tone]++;
    ends.push(tone === "missing" ? null : value ?? null);
  }
  return { counts, ends };
}
