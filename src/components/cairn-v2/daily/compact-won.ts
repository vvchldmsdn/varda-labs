/** Short Korean labels only. Keep the original formatted amount for details and assistive text. */
export function compactHomeWon(amount: string, unit: string): string | null {
  if (unit !== "원" || !/^[+-]?\d[\d,]*$/.test(amount)) return null;
  const won = Number(amount.replaceAll(",", ""));
  if (!Number.isSafeInteger(won) || Math.abs(won) < 10_000) return null;
  const value = Math.abs(won);
  const scale = value >= 1e12 ? 1e12 : value >= 1e8 ? 1e8 : 1e4;
  return (won / scale).toLocaleString("ko-KR", {
    signDisplay: amount.startsWith("+") ? "exceptZero" : "auto",
    maximumFractionDigits: scale > 1e4 ? 2 : value < 1e5 ? 1 : 0,
  }) + (scale === 1e12 ? "조" : scale === 1e8 ? "억" : "만");
}
