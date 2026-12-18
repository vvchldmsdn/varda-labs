/** Completeness belongs to a single metric. In particular, a known partial
 * value can have no computable return. Never treat zero as missing. */
export function metricStatus(value: number | string | null | undefined,
  options: { partial?: boolean; estimated?: boolean } = {}) {
  const available = value != null && String(value).trim() !== "" && Number.isFinite(Number(value));
  const state = !available ? "unknown" : options.partial ? "partial" : options.estimated ? "estimated" : "confirmed";
  const labels = {
    unknown: ["확인 필요", "Needs verification"],
    partial: ["일부 산출", "Partial"],
    estimated: ["추정", "Estimated"],
    confirmed: ["확정", "Confirmed"],
  } as const;
  const label: readonly [string,string] = labels[state];
  return {state, label, estimated:available && !!options.estimated};
}
