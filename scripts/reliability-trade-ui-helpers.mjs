/** Enter the broker's executed total without creating a cash movement. */
export async function fillExecutedTrade(scope, quantity, grossTotal) {
  await scope.getByLabel('체결 수량', { exact: true }).fill(quantity);
  const total = scope.getByLabel(/^총 체결금액 · (?:KRW|USD)$/);
  if (!await total.isVisible()) {
    await scope.getByRole('button', { name: /^(?:총 체결금액|금액 기준)$/ }).click();
  }
  await total.fill(grossTotal);
}
