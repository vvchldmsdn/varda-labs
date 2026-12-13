import type { SimulationReturnMatrixResult } from "../simulation-return-matrix-types.ts";

export const PORTFOLIO_ADJUSTMENT = Object.freeze({
  meanRetention: 0.5,
  ewmaDecay: 0.94,
} as const);

function mean(values: readonly number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function variance(values: readonly number[]) {
  const center = mean(values);
  return mean(values.map((value) => (value - center) ** 2));
}

// Filter each column with lagged EWMA scale. Recenter and normalize the
// innovations before applying the cutoff scale, preserving the fitted log
// drift in the volatility-only arm. Draw indices stay joint across assets.
export function candidateGrowth(matrix: SimulationReturnMatrixResult) {
  const { ewmaDecay, meanRetention } = PORTFOLIO_ADJUSTMENT;
  const columns = matrix.instruments.map((_, asset) => {
    const logs = matrix.matrix.map((row) => Math.log1p(row.cells[asset].value!));
    const drift = mean(logs);
    let scale2 = variance(logs);
    const shocks = logs.map((value) => {
      const residual = value - drift;
      const z = scale2 > 0 ? residual / Math.sqrt(scale2) : 0;
      scale2 = ewmaDecay * scale2 + (1 - ewmaDecay) * residual ** 2;
      return z;
    });
    const center = mean(shocks);
    const shockVariance = variance(shocks);
    const scale = shockVariance > 0 ? Math.sqrt(scale2 / shockVariance) : 0;
    return { drift, innovations: shocks.map((z) => (z - center) * scale) };
  });
  return {
    bootstrap: matrix.matrix.map((row) => row.cells.map((cell) => 1 + cell.value!)),
    mean_shrink: matrix.matrix.map((row) =>
      row.cells.map((cell, i) => (1 + cell.value!) * Math.exp((meanRetention - 1) * columns[i].drift)),
    ),
    filtered: matrix.matrix.map((_, t) => columns.map((c) => Math.exp(c.drift + c.innovations[t]))),
    combined: matrix.matrix.map((_, t) =>
      columns.map((c) => Math.exp(meanRetention * c.drift + c.innovations[t])),
    ),
  };
}
