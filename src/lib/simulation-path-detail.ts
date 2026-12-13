/** Public, bounded DTOs only. Never add full execution buffers to this module. */
export type SimulationPathDetailNotice = "disabled" | "limit" | "storage" | "selection_unavailable";
export type SimulationRunEvidence = Readonly<{
  revision: string | null; recordFrom: string | null; recordTo: string;
  marketSteps: number; horizon: number;
}>;
export const SIMULATION_PATH_BINDING_HEADER = "X-Cairn-Execution-Binding";

// Only a selected line travels back to the browser. The bound inputs stay private.
export type InspectSimulationPath = (path: number, line: number[]) => Promise<
  { detail: SimulationPathDetail } | { error: string }
>;

export type SimulationPathHandle = Readonly<{
  executionId: string;
  binding: string;
  currency: "KRW" | "USD";
  model: "economic" | "bootstrap";
  preview: boolean;
  expiresAt: number;
}>;

export type SimulationPathDetail = {
  marketPeriod?: { from: string; to: string; steps: number };
  runEvidence?: SimulationRunEvidence;
  executionId: string;
  pathIndex: number;
  model: "economic" | "bootstrap";
  modelVersion: string;
  currency: "KRW" | "USD";
  seed: number;
  horizon: number;
  coveragePct: number;
  portfolio: number[];
  finalReturnPct: number;
  maxDrawdownPct: number;
  assets: { key: string; label: string; weightBps: number; values: number[]; returns: (number | null)[] }[];
  factors: { key: string; label: string; unit: string; observationDate: string; source: string; values: number[] }[];
  draws: { step: number; from: string; to: string; blockStart: boolean }[];
};
