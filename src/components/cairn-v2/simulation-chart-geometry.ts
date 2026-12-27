import { useMemo } from "react";
import { buildMonotoneCurvePath } from "./reused/svg-monotone-curve";
import {
  type ResearchFanChartData,
  type ResearchFanChartValueDomain,
} from "./reused/simulation-presentation";

export function useSimulationChartGeometry(
  execution: ResearchFanChartData,
  ownDomain: ResearchFanChartValueDomain,
  valueDomain: ResearchFanChartValueDomain | undefined,
  { left, right, top, bottom, mobileReading }: {
    left: number; right: number; top: number; bottom: number; mobileReading: boolean;
  },
) {
  // Resizing and opening landscape change the viewport, never the bounds of
  // the 1,000 paths. Scan them only when the execution changes.
  return useMemo(() => {
    const domain = valueDomain ? {
      min: Math.min(ownDomain.min, valueDomain.min), max: Math.max(ownDomain.max, valueDomain.max),
    } : ownDomain;
    const spread = Math.max(domain.max - domain.min, 1);
    const min = domain.min - spread * 0.09;
    const max = domain.max + spread * 0.09;
    const x = (step: number) => left +
      (step / Math.max(execution.assumptions.horizon, 1)) * (right - left);
    const y = (value: number) => bottom - ((value - min) / (max - min)) * (bottom - top);
    const line = (key: "p10" | "p50" | "p90") => {
      const points = execution.bands.map(band => ({ x: x(band.stepIndex), y: y(band[key]) }));
      return mobileReading ? points.map((p, i) => (i ? "L" : "M") + p.x + "," + p.y).join(" ") : buildMonotoneCurvePath(points);
    };
    // Straight band edges preserve percentile ordering between observed steps.
    const halfArea = (upper: "p90" | "p50", lower: "p50" | "p10") => {
      const coordinates = [
        ...execution.bands.map(band => [x(band.stepIndex), y(band[upper])]),
        ...execution.bands.toReversed().map(band => [x(band.stepIndex), y(band[lower])]),
      ];
      return coordinates.map(([px, py], index) => `${index ? "L" : "M"}${px},${py}`).join(" ") + " Z";
    };
    return {
      x, y, min, max, upperArea: halfArea("p90", "p50"), lowerArea: halfArea("p50", "p10"),
      median: line("p50"), lower: line("p10"), upper: line("p90"),
    };
  }, [execution, valueDomain, ownDomain, left, right, top, bottom, mobileReading]);
}
