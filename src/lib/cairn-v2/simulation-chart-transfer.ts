import type { SimulationRead } from "./simulation-contract";

// The chart contains up to 127,000 already-rounded indices. Flight can send a
// typed array as one binary chunk. Never quantize a point to make it fit.
const scale = 1_000_000;
function withValues(read: SimulationRead, values: number[]): SimulationRead {
  const model = read.model;
  if (model?.execution.displayPaths) {
    const execution = model.execution;
    return { ...read, model: { ...model, execution: {
      ...execution, displayPaths: { ...model.execution.displayPaths, values },
    } } };
  }
  const economic = read.economic;
  if (economic?.result.displayPaths) {
    const result = economic.result;
    return { ...read, economic: { ...economic, result: {
      ...result, displayPaths: { ...economic.result.displayPaths, values },
    } } };
  }
  return read;
}

export function packSimulationChart(read: SimulationRead): { read: SimulationRead; chart?: Uint32Array } {
  const values = (read.model?.execution.displayPaths ?? read.economic?.result.displayPaths)?.values;
  if (!values?.length) return { read };
  const chart = new Uint32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    chart[i] = Math.round(values[i] * scale);
    if (!Object.is(chart[i] / scale, values[i])) return { read };
  }
  return { read: withValues(read, []), chart };
}

export function unpackSimulationChart(read: SimulationRead, chart?: Uint32Array): SimulationRead {
  if (!chart) return read;
  const values = new Array<number>(chart.length);
  for (let i = 0; i < chart.length; i++) values[i] = chart[i] / scale;
  return withValues(read, values);
}
