const exclusionLabels: Readonly<Record<string, string>> = {
  missing_comparison_evidence: "비교 근거 확인 필요",
  missing_quoted_instrument: "비교할 종목 티커 없음",
  unsupported_asset_type: "가격 비교 대상이 아닌 자산",
  incomplete_trade_attribution: "체결 내역과 보유 기록 대조 필요",
  missing_trade_fx: "체결 환율 확인 필요",
  missing_trade_amount: "체결 금액 확인 필요",
  ambiguous_trade_identity: "거래한 계좌·종목 확인 필요",
  ambiguous_baseline_identity: "시작 보유 기록 확인 필요",
  missing_baseline_price: "시작 가격 확인 필요",
  missing_fresh_live_prices: "비교 시점 시세 부족",
  missing_baseline_snapshot: "기준 기록 없음",
  missing_previous_close_fallback: "비교 기준 확인 필요",
  stale_baseline_snapshot: "최신 마감 기록 확인 필요",
  coverage_below_threshold: "비교 범위 부족",
  manual_valuation_not_updated_in_cycle: "수동 평가 갱신 필요",
  unsupported_currency: "지원 통화 밖",
  missing_current_fx: "현재 환율 없음",
  missing_baseline_fx: "기준 환율 없음",
};

export function movementExclusionLabel(reason: string) {
  return exclusionLabels[reason] ?? "근거 확인 필요";
}

// A missing or outdated close does not establish that a job is running.
const comparisonReasons = [
  ["missing_baseline_snapshot", "비교 기준 기록 부족", "Closing record unavailable"],
  ["stale_baseline_snapshot", exclusionLabels.stale_baseline_snapshot, "Check the latest close"],
  ["missing_baseline_price", exclusionLabels.missing_baseline_price, "Baseline price needed"],
  ["missing_baseline_fx", exclusionLabels.missing_baseline_fx, "Baseline exchange rate needed"],
  ["missing_current_fx", exclusionLabels.missing_current_fx, "Current exchange rate needed"],
  ["missing_trade_fx", exclusionLabels.missing_trade_fx, "Trade exchange rate needed"],
  ["missing_trade_amount", exclusionLabels.missing_trade_amount, "Trade amount needed"],
  ["incomplete_trade_attribution", exclusionLabels.incomplete_trade_attribution, "Check trades and holdings"],
  ["missing_fresh_live_prices", exclusionLabels.missing_fresh_live_prices, "Recent prices needed"],
] as const;

export function comparisonReason(reasons: readonly string[] | undefined, t: (ko: string, en: string) => string) {
  const match = comparisonReasons.find(([code]) => reasons?.includes(code));
  return match && t(match[1], match[2]);
}
