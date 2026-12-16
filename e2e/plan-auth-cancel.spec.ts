import { expect as baseExpect, test, type Page } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 30000 });
test.setTimeout(120000);
// Run against local VERCEL_ENV=production with EMPTY provider URL/hash/secret.
// Existing auth assessment is misconfigured: the real auth page renders its
// unavailable notice without creating an auth client or sending provider requests.
test.skip(process.env.PLAYWRIGHT_AUTH_NOTICE_UNAVAILABLE !== "1", "Requires isolated misconfigured-auth server, never a production provider");
test.beforeEach(async ({ context, baseURL }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  await context.route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  // Model a signed-out visitor at the activation gate. Without this port the
  // disabled provider returns 503, an outage covered by quick-portfolio.spec.
  await context.route("**/api/portfolio-activation", route => route.fulfill({ status: 401, json: { error: "unauthenticated" } }));
  await context.route("**/api/portfolio-drafts", route => route.fulfill({ status: 401, json: { error: "unauthenticated" } }));
  await context.route("**/api/investment-plans", route => route.fulfill({ status: 401, json: { error: "unauthenticated" } }));
});
for (const flow of ["quick", "allocation", "back", "parallel"] as const) test(`real signup page cancellation restores ${flow} input with explicit source`, async ({ page, context }) => {
  await page.goto("/try/analyze");
  await page.getByLabel("자산 1 이름", { exact: true }).fill("내 자산 A");
  await page.getByLabel("자산 1 금액", { exact: true }).fill("600000");
  await page.getByRole("button", { name: "＋ 자산 추가", exact: true }).click();
  await page.getByLabel("자산 2 이름", { exact: true }).fill("내 자산 B");
  await page.getByLabel("자산 2 금액", { exact: true }).fill("400000");
  await page.getByRole("button", { name: "구성 확인하기", exact: true }).click();
  await page.getByRole("button", { name: "가입하고 이 자산으로 시작", exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/sign-up$/);
  await expect(page.getByText("지금은 로그인에 연결할 수 없습니다. 잠시 후 다시 방문해 주세요.", { exact: true })).toBeVisible();
  const cancel = page.getByRole("link", { name: "내 결과로 돌아가기", exact: true });
  await expect(cancel).toHaveAttribute("href", "/try/analyze");
  const other = flow === "parallel" ? await context.newPage() : null;
  if (other) {
    await beginAllocation(other);
    await expect(other.getByRole("link", { name: "내 결과로 돌아가기", exact: true })).toHaveAttribute("href", "/try?mode=personal");
  }
  if (flow === "allocation") {
    // Deliberately leave old quick draft + source cookie, then start a normal plan.
    await beginAllocation(page);
    await expect(cancel).toHaveAttribute("href", "/try?mode=personal");
  }
  if (flow === "back" || other) await page.goBack(); else await cancel.click();
  await expect(page).toHaveURL(flow !== "allocation" ? /\/try\/analyze$/ : /\/try\?mode=personal$/);
  await expect(page.getByRole("region", { name: flow !== "allocation" ? "내 입력 자산 분석" : "내 계산 결과", exact: true })).toBeVisible();
  await expect(page.getByLabel("자산 1 이름", { exact: true })).toHaveValue(flow !== "allocation" ? "내 자산 A" : "별도 계획 A");
  expect(await page.evaluate(() => sessionStorage.getItem("cairn:guest-save"))).toBeNull();
  if (other) {
    expect((await context.cookies()).find(cookie => cookie.name === "varda_plan_source")?.value).toBe("allocation");
    expect((await context.cookies()).find(cookie => cookie.name === "varda_plan_return")?.value).toBe("1");
    expect(await other.evaluate(() => sessionStorage.getItem("cairn:guest-save"))).toMatch(/^allocation:/);
    await other.getByRole("link", { name: "내 결과로 돌아가기", exact: true }).click();
    await expect(other.getByLabel("자산 1 이름", {exact:true})).toHaveValue("별도 계획 A");
  }
  expect((await context.cookies()).some(cookie => ["varda_plan_return", "varda_plan_source"].includes(cookie.name))).toBe(false);
  expect(await page.evaluate(() => Boolean(localStorage.getItem("cairn:draft:guest:varda.quick-portfolio.v1")))).toBe(true);
});

async function beginAllocation(page: Page) {
  await page.goto("/try?mode=personal");
  await page.getByLabel("자산 1 이름", { exact: true }).fill("별도 계획 A");
  await page.getByLabel("자산 1 평가금액", { exact: true }).fill("800000");
  await page.getByLabel("자산 1 목표 비중", { exact: true }).fill("50");
  await page.getByLabel("자산 2 이름", { exact: true }).fill("별도 계획 B");
  await page.getByLabel("자산 2 평가금액", { exact: true }).fill("200000");
  await page.getByLabel("자산 2 목표 비중", { exact: true }).fill("50");
  await page.getByLabel("이번 추가 투자금", { exact: false }).fill("100000");
  await page.getByRole("button", { name: "내 배분 결과 보기" }).click();
  await page.getByRole("button", { name: "저장하고 다음 투자 때 이어서 사용하기", exact: true }).click();
  await page.getByRole("link", { name: "가입하고 저장 이어가기", exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/sign-up$/);
}
