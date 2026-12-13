import { createHash } from "node:crypto";
import { replayEconomicPath, SIMULATION_ECONOMIC_STATE_MODEL_POLICY, type EconomicPathReplay } from "../simulation-economic-state-model.ts";
import { economicPathInputs } from "../simulation-path-snapshot.ts";
import { PATH_DETAIL_LIMITS, projectPath } from "../simulation-path-detail-store.ts";
import { packSelectionPacket, unpackSelectionPacket } from "./selection-packet.ts";

type Packet = {
  input: NonNullable<ReturnType<typeof economicPathInputs>>;
  replay: EconomicPathReplay;
  fingerprints: string[];
};

// Verify the original unrounded holdings AND factors. Two different draws
// can have the same seven-digit portfolio line.
function fingerprint(growth: Float64Array, states: Float64Array) {
  return createHash("sha256").update(growth).update(states).digest("base64");
}

export function packEconomicSelection(...args: Parameters<typeof economicPathInputs>) {
  const [result] = args;
  const input = economicPathInputs(...args);
  if (!input || result.status !== "ready" || !result.displayPaths || !result.prepared.replay) return null;
  const { assetGrowth, factorStates, replay } = result.prepared;
  const { pathCount, horizon, assets, factors } = input;
  const assetStride = (horizon + 1) * assets.length;
  const factorStride = (horizon + 1) * factors.length;
  if (pathCount > PATH_DETAIL_LIMITS.paths || horizon > PATH_DETAIL_LIMITS.horizon ||
      assets.length > PATH_DETAIL_LIMITS.assets || factors.length !== 3 ||
      assets.some(a => !a.key || a.key.length > 160 || a.label.length > 240) ||
      assets.reduce((sum,a) => sum + a.weightBps, 0) !== 10000 ||
      result.displayPaths.horizon !== horizon || result.displayPaths.pathCount !== pathCount ||
      result.displayPaths.values.length !== pathCount * (horizon + 1) ||
      replay.checkpoints.length !== pathCount || assetGrowth.length !== pathCount * assetStride ||
      factorStates.length !== pathCount * factorStride) return null;
  const fingerprints = replay.checkpoints.map((_, p) => fingerprint(
    assetGrowth.subarray(p * assetStride, (p + 1) * assetStride),
    factorStates.subarray(p * factorStride, (p + 1) * factorStride),
  ));
  return packSelectionPacket({ input, replay, fingerprints } satisfies Packet);
}

export function projectEconomicSelection(packed: string, receipt: string, path: number, line: number[]) {
  const { input, replay, fingerprints } = unpackSelectionPacket<Packet>(packed);
  if (input.model !== "economic" || input.modelVersion !== SIMULATION_ECONOMIC_STATE_MODEL_POLICY.version ||
      !Number.isInteger(path) || path < 0 || path >= input.pathCount || line.length !== input.horizon + 1 ||
      !line.every(v => Number.isFinite(v) && v >= 0)) return null;
  const buffers = replayEconomicPath(replay, path, input.horizon);
  if (!buffers || fingerprint(buffers.growth, buffers.states) !== fingerprints[path]) return null;
  const detail = projectPath({
    ...input, ...buffers, pathCount: 1, provenance: receipt, chart: Float64Array.from(line),
    drawRows: new Int32Array(), blockStarts: new Uint8Array(), history: [],
  }, receipt, 0);
  if (!detail || detail.factors.length !== input.factors.length ||
      detail.portfolio.some((v,i) => Number(v.toPrecision(7)) !== line[i]) ||
      Buffer.byteLength(JSON.stringify(detail)) > PATH_DETAIL_LIMITS.responseBytes) return null;
  return { ...detail, pathIndex: path };
}
