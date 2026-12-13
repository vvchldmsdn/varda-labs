import { deflateRawSync, inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { bootstrapPathInputs } from "../simulation-path-snapshot.ts";
import { PATH_DETAIL_LIMITS, projectPath } from "../simulation-path-detail-store.ts";
import type { SimulationRunEvidence } from "../simulation-path-detail.ts";

type Inputs = NonNullable<ReturnType<typeof bootstrapPathInputs>>;
type Packet = { input: Inputs; blocks: number[][]; lines: string[] };
const digest = (line: number[]) => createHash("sha256").update(JSON.stringify(line)).digest("base64");
const maxBytes = 2 * 1024 * 1024;

// Used only in an encrypted server closure, never in the public read or JSON endpoint.
// Retain the actual restarts, including a restart that happens to draw the next row.
// At most 504 source intervals and 126 steps fit in a 16-bit block descriptor.
export function packBootstrapSelection(
  execution: Parameters<typeof bootstrapPathInputs>[0],
  prepared: Parameters<typeof bootstrapPathInputs>[1],
  evidence: SimulationRunEvidence,
) {
  const input = bootstrapPathInputs(execution, prepared, evidence);
  if (!input || prepared?.status !== "ready" || !input.history.length || input.history.length > 504 ||
      prepared.drawPlan.paths.length !== input.pathCount || input.horizon > 126 ||
      input.assets.some(a => a.key.length > 160 || a.label.length > 240)) return null;
  const blocks: number[][] = [];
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
  if (!chart || chart.pathCount !== input.pathCount || chart.horizon !== input.horizon ||
      chart.values.length !== input.pathCount * (input.horizon + 1)) return null;
  const lines = blocks.map((_, path) => digest(chart.values.slice(path * (input.horizon + 1), (path + 1) * (input.horizon + 1))));
  const raw = Buffer.from(JSON.stringify({ input, blocks, lines } satisfies Packet));
  if (raw.length > maxBytes) return null;
  const packed = deflateRawSync(raw, {level: 1}).toString("base64");
  // Leave room for Flight, encryption, and the selected line under the 1 MiB action limit.
  return packed.length <= 600_000 ? packed : null;
}

// Replay only the selected line, without a new seed, market query or full path buffer.
// The submitted chart is used solely as a consistency check by the existing projector.
export function projectBootstrapSelection(packed: string, receipt: string, path: number, line: number[]) {
  if (!Number.isInteger(path) || path < 0 || path >= PATH_DETAIL_LIMITS.paths ||
      !Array.isArray(line) || line.length > PATH_DETAIL_LIMITS.horizon + 1 ||
      line.some(v => !Number.isFinite(v) || v < 0)) return null;
  const {input, blocks, lines}: Packet = JSON.parse(inflateRawSync(Buffer.from(packed, "base64"), {maxOutputLength: maxBytes}).toString());
  const {history, assets, horizon} = input;
  const starts = blocks[path];
  if (!starts?.length || starts[0] >= 512 || line.length !== horizon + 1 || lines[path] !== digest(line)) return null;
  const growth = new Float64Array(line.length * assets.length);
  growth.fill(1, 0, assets.length);
  const drawRows = new Int32Array(line.length).fill(-1);
  const blockStarts = new Uint8Array(line.length);
  let cursor = 0;
  for (let step = 1; step <= horizon; step++) {
    const restart = cursor < starts.length && (starts[cursor] >> 9) === step - 1;
    const row = restart ? starts[cursor++] % 512 : (drawRows[step-1] + 1) % history.length;
    if (!history[row]) return null;
    blockStarts[step] = Number(restart);
    drawRows[step] = row;
    for (let i = 0; i < assets.length; i++) {
      const offset = step * assets.length + i;
      growth[offset] = growth[offset - assets.length] * (1 + history[row].returns[i]);
      if (!Number.isFinite(growth[offset])) return null;
    }
  }
  const detail = projectPath({
    ...input, pathCount: 1, provenance: receipt, chart: Float64Array.from(line), growth, drawRows,
    blockStarts, factors: [], states: new Float64Array(),
  }, receipt, 0);
  if (!detail || Buffer.byteLength(JSON.stringify(detail)) > PATH_DETAIL_LIMITS.responseBytes) return null;
  return {...detail, pathIndex: path};
}
