/** Short Korean labels only. Keep the original formatted amount for details and assistive text. */
export function compactHomeWon(amount: string, unit: string): string | null {
  if (unit !== "원" || !/^[+-]?\d[\d,]*$/.test(amount)) return null;
  const won = Number(amount.replaceAll(",", ""));
  if (!Number.isSafeInteger(won) || Math.abs(won) < 100_000) return null;
  return (won / 10_000).toLocaleString("ko-KR", {
    signDisplay: amount.startsWith("+") ? "exceptZero" : "auto",
    maximumFractionDigits: 0,
  }) + "만";
}
