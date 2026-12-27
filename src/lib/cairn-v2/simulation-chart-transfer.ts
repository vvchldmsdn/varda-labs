import type { OwnerSimulationModel, SimulationRead } from "./simulation-contract";

// The chart contains up to 127,000 already-rounded indices. Flight can send a
// typed array as one binary chunk. Never quantize a point to make it fit.
const scale = 1_000_000;
type Samples = OwnerSimulationModel["execution"]["samplePaths"];

function withValues(read: SimulationRead, values: number[], samplePaths?: Samples): SimulationRead {
  const model = read.model;
  if (model?.execution.displayPaths) {
    const execution = model.execution;
    return { ...read, model: { ...model, execution: {
      ...execution, ...(samplePaths && { samplePaths }), displayPaths: { ...model.execution.displayPaths, values },
    } } };
  }
  const economic = read.economic;
  if (economic?.result.displayPaths) {
    const result = economic.result;
    return { ...read, economic: { ...economic, result: {
      ...result, ...(samplePaths && { samplePaths }), displayPaths: { ...economic.result.displayPaths, values },
    } } };
  }
  return read;
}

// Samples retain unrounded NAV, even when the complete paths use seven
// significant digits. Send their dense points as doubles, preserving the
// original path indices. Sparse/irregular samples keep the original shape.
function packSamples(paths: Samples, horizon: number) {
  if (!paths?.length || !Number.isInteger(horizon) || horizon < 1 ||
      paths.some(path => path.points.length !== horizon + 1)) return;
  const samples = new Float64Array(paths.length * (horizon + 1));
  let cursor = 0;
  for (const path of paths) {
    for (let step = 0; step <= horizon; step++) {
      const point = path.points[step];
      if (point?.stepIndex !== step || !Number.isFinite(point.indexValue)) return;
      samples[cursor++] = point.indexValue;
    }
  }
  return samples;
}

export type SimulationChartTransfer = { read: SimulationRead; chart?: Uint32Array; samples?: Float64Array };

export function packSimulationChart(read: SimulationRead): SimulationChartTransfer {
  const execution = read.model?.execution ?? read.economic?.result;
  const values = execution?.displayPaths?.values;
  if (!execution?.displayPaths || !values?.length) return { read };
  const chart = new Uint32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    chart[i] = Math.round(values[i] * scale);
    if (!Object.is(chart[i] / scale, values[i])) return { read };
  }
  const samples = packSamples(execution.samplePaths, execution.displayPaths.horizon);
  if (!samples) return { read: withValues(read, []), chart };
  const paths = execution.samplePaths.map(path => ({ ...path, points: [] }));
  return { read: withValues(read, [], paths), chart, samples };
}

export function unpackSimulationChart(read: SimulationRead, chart?: Uint32Array, samples?: Float64Array): SimulationRead {
  if (!chart) return read;
  const values = new Array<number>(chart.length);
  for (let i = 0; i < chart.length; i++) values[i] = chart[i] / scale;
  if (!samples) return withValues(read, values);
  const execution = read.model?.execution ?? read.economic?.result;
  const stride = (execution?.displayPaths?.horizon ?? 0) + 1;
  if (!execution || samples.length !== stride * execution.samplePaths.length) throw new Error("invalid_sample_count");
  const paths = execution.samplePaths.map((path, i) => ({
    ...path,
    points: Array.from({ length: stride }, (_, stepIndex) => ({ stepIndex, indexValue: samples[i * stride + stepIndex] })),
  }));
  return withValues(read, values, paths);
}
