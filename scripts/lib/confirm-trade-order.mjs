import assert from 'node:assert/strict';

// The disposable broker fixture places this fill after its earlier same-day trades.
export async function confirmOrder(page, container, submit, readQuantity) {
  const quantity = await readQuantity();
  const first = page.waitForResponse(response => new URL(response.url()).pathname === '/api/portfolio/ledger'
    && response.request().method() === 'POST' && !!response.request().postDataJSON()?.mutation);
  await submit.click();
  const response = await first;
  assert.equal(response.status(), 400);
  const result = await response.json();
  assert.equal(result.error, 'historical_order_required');
  assert.equal(await readQuantity(), quantity);
  const predecessor = result.issue.preceding.at(-1).id;
  const order = container.locator('select').filter({has: page.locator('option', {hasText:/순서를 선택하세요|Choose the order/})});
  await order.selectOption(predecessor);
}
