export type SnapshotProgress = "failed" | "blocked" | "running" | "pending" | "completed" | "unknown";
export function summarizeSnapshotProgress(rows: readonly {status: string | null}[]): SnapshotProgress {
  if (!rows.length) return "unknown";
  for (const state of ["failed", "blocked", "running", "pending"] as const) {
    if (rows.some(row => row.status === state)) return state;
  }
  return rows.every(row => row.status === "completed") ? "completed" : "unknown";
}
export function snapshotProgressMessage(state: SnapshotProgress) {
  const messages = {
    failed: {ko: "평가 반영 실패 · 재시도 또는 운영 확인 필요", en: "The daily baseline could not be saved. Today's change will be available after recovery."},
    blocked: {ko: "평가 반영 보류 · 가격·환율·거래 근거 확인 필요", en: "The daily baseline is on hold because prices, FX or holdings could not be verified."},
    running: {ko: "과거 평가 반영 중", en: "The daily baseline is being saved."},
    pending: {ko: "과거 평가 반영 대기", en: "The daily baseline is queued."},
    completed: {ko: "평가 반영 완료", en: "Closing records updated."},
    unknown: {ko: "일부 계좌의 마감 기록 미확인", en: "Today's change needs a daily baseline."},
  };
  return messages[state];
}