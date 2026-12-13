import { packSelectionPacket, unpackSelectionPacket } from "./selection-packet.ts";
import { createHash } from "node:crypto";
import { bootstrapPathInputs } from "../simulation-path-snapshot.ts";
import { PATH_DETAIL_LIMITS, projectPath } from "../simulation-path-detail-store.ts";
import type { SimulationRunEvidence } from "../simulation-path-detail.ts";

import { advancePortfolioState, type buildPortfolioPaths } from "../forecast/portfolio-paths.ts";
import type { StateInput } from "../forecast/state-input.ts";
import { portfolioVersions, type PortfolioMode } from "./portfolio-scenarios.ts";

type StateReceipt = Pick<StateInput, "states" | "current" | "currentDates">;
type Variant = { mode: PortfolioMode; draw: ReturnType<typeof buildPortfolioPaths>; features?: StateInput };
type Inputs = NonNullable<ReturnType<typeof bootstrapPathInputs>>;
type Packet = { input: Inputs; blocks: number[][]; lines: string[]; factors?: StateReceipt };
const digest = (line: number[]) => createHash("sha256").update(JSON.stringify(line)).digest("base64");

// Used only in an encrypted server closure, never in the public read or JSON endpoint.
// Retain the actual restarts, including a restart that happens to draw the next row.
// At most 504 source intervals and 126 steps fit in a 16-bit block descriptor.
export function packBootstrapSelection(
  execution: Parameters<typeof bootstrapPathInputs>[0],
  prepared: Parameters<typeof bootstrapPathInputs>[1],
  evidence: SimulationRunEvidence,
  variant?: Variant,
) {
  const input = bootstrapPathInputs(execution, prepared, evidence);
  if (
    !input ||
    prepared?.status !== "ready" ||
    !input.history.length ||
    input.history.length > 504 ||
    prepared.drawPlan.paths.length !== input.pathCount ||
    input.horizon > 126 ||
    input.assets.some((a) => a.key.length > 160 || a.label.length > 240)
  )
    return null;
  const blocks: number[][] = [];
  let factors: StateReceipt | undefined;
  if (variant) {
    const { draw, mode, features } = variant;
    if (
      draw.indices.length !== input.horizon * input.pathCount ||
      draw.blockStarts.length !== draw.indices.length ||
      draw.growthTable.length !== input.history.length
    )
      return null;
    if (mode === "policy") {
      if (!features?.current || features.currentDates.length !== 5) return null;
      factors = { current: features.current, states: features.states, currentDates: features.currentDates };
    }
    for (let p = 0; p < input.pathCount; p++) {
      const starts: number[] = [];
      for (let s = 0; s < input.horizon; s++) {
        const i = p * input.horizon + s,
          index = draw.indices[i];
        if (index >= input.history.length) return null;
        if (draw.blockStarts[i]) starts.push(s * 512 + index);
        else if (!s || index !== (draw.indices[i - 1] + 1) % input.history.length) return null;
      }
      blocks.push(starts);
    }
    Object.assign(input, { modelVersion: portfolioVersions[mode] });
    for (const [i, row] of input.history.entries()) row.returns = draw.growthTable[i].map((g) => g - 1);
  } else
    for (const path of prepared.drawPlan.paths) {
      if (path.pathIndex !== blocks.length || path.draws.length !== input.horizon) return null;
      const starts: number[] = [];
      let previous = -1;
      for (const draw of path.draws) {
        if (draw.sourceRowIndex < 0 || draw.sourceRowIndex >= input.history.length) return null;
        if (draw.blockStart) starts.push(draw.stepIndex * 512 + draw.sourceRowIndex);
        else if (previous < 0 || draw.sourceRowIndex !== (previous + 1) % input.history.length) return null;
        previous = draw.sourceRowIndex;
      }
      blocks.push(starts);
    }
  const chart = execution.displayPaths;
  if (
    !chart ||
    chart.pathCount !== input.pathCount ||
    chart.horizon !== input.horizon ||
    chart.values.length !== input.pathCount * (input.horizon + 1)
  )
    return null;
  const lines = blocks.map((_, path) =>
    digest(chart.values.slice(path * (input.horizon + 1), (path + 1) * (input.horizon + 1))),
  );
  return packSelectionPacket({ input, blocks, lines, factors } satisfies Packet);
}

// Replay only the selected line, without a new seed, market query or full path buffer.
// The submitted chart is used solely as a consistency check by the existing projector.
export function projectBootstrapSelection(packed: string, receipt: string, path: number, line: number[]) {
  if (
    !Number.isInteger(path) ||
    path < 0 ||
    path >= PATH_DETAIL_LIMITS.paths ||
    !Array.isArray(line) ||
    line.length > PATH_DETAIL_LIMITS.horizon + 1 ||
    line.some((v) => !Number.isFinite(v) || v < 0)
  )
    return null;
  const { input, blocks, lines, factors } = unpackSelectionPacket<Packet>(packed);
  const { history, assets, horizon } = input;
  const starts = blocks[path];
  if (!starts?.length || starts[0] >= 512 || line.length !== horizon + 1 || lines[path] !== digest(line))
    return null;
  const growth = new Float64Array(line.length * assets.length);
  growth.fill(1, 0, assets.length);
  const drawRows = new Int32Array(line.length).fill(-1);
  const blockStarts = new Uint8Array(line.length);
  let cursor = 0;
  for (let step = 1; step <= horizon; step++) {
    const restart = cursor < starts.length && starts[cursor] >> 9 === step - 1;
    const row = restart ? starts[cursor++] % 512 : (drawRows[step - 1] + 1) % history.length;
    if (!history[row]) return null;
    blockStarts[step] = Number(restart);
    drawRows[step] = row;
    for (let i = 0; i < assets.length; i++) {
      const offset = step * assets.length + i;
      growth[offset] = growth[offset - assets.length] * (1 + history[row].returns[i]);
      if (!Number.isFinite(growth[offset])) return null;
    }
  }
  const detail = projectPath(
    {
      ...input,
      pathCount: 1,
      provenance: receipt,
      chart: Float64Array.from(line),
      growth,
      drawRows,
      blockStarts,
      factors: [],
      states: new Float64Array(),
    },
    receipt,
    0,
  );
  if (!detail || Buffer.byteLength(JSON.stringify(detail)) > PATH_DETAIL_LIMITS.responseBytes) return null;
  if (factors?.current) {
    const sequence = [factors.current];
    for (let step = 1; step <= horizon; step++) {
      sequence.push(advancePortfolioState(sequence[step - 1], factors, drawRows[step]));
    }
    const indicators = [
      ["usRate", "미국 목표금리 중간값", "%", "FRED"],
      ["krRate", "한국 기준금리", "%", "한국은행"],
      ["fx", "참고 원·달러 환율", "KRW / USD", "FRED"],
      ["inflation", "미국 소비자물가 전년비", "%", "FRED"],
      ["production", "미국 산업생산 전년비", "%", "FRED"],
    ] as const;
    detail.factors = indicators.map(([key, label, unit, source], i) => ({
      key,
      label,
      unit,
      source,
      observationDate: factors.currentDates[i],
      values: sequence.map((state) => state[key]),
    }));
    if (Buffer.byteLength(JSON.stringify(detail)) > PATH_DETAIL_LIMITS.responseBytes) return null;
  }
  return { ...detail, pathIndex: path };
}
