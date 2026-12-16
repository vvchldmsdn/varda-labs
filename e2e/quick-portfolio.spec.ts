import { expect, test, type Page } from "@playwright/test";
const key = "cairn:draft:guest:varda.quick-portfolio.v1";
test.beforeEach(async ({ baseURL, page }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
});
async function input(page: Page) {
  await page.goto("/try/analyze");
  await page.getByLabel("자산 1 이름", { exact: true }).fill("VOO");
  await page.getByRole("button", { name: "VOO · VOO", exact: true }).click();
  await page.getByLabel("자산 1 금액", { exact: true }).fill("600000");
  await page.getByRole("button", { name: "＋ 자산 추가", exact:true }).click();
  await page.getByLabel("자산 2 이름", { exact: true }).fill("나만의 자산");
  await page.getByLabel("자산 2 금액", { exact: true }).fill("400000");
  await page.getByRole("button", { name: "구성 확인하기", exact: true }).click();
  await expect(page.getByRole("region", { name: "내 입력 자산 분석", exact: true })).toBeVisible();
}
for (const width of [1440, 390, 320]) test(`anonymous amount composition, restoration and catalogue at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  await input(page);
  await expect(page.getByLabel("자산 1 금액", { exact: true })).toHaveValue("600,000");
  await expect(page.getByText("VOO · 60.0%", { exact: true })).toBeVisible();
  await page.getByText("자산 종류 · 거래통화",{exact:true}).click();
  await expect(page.getByText("미확인", { exact: true })).toHaveCount(2);
  await page.screenshot({ path: `output/quick-result-${width}.png`, fullPage: true });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const raw = await page.evaluate(storage => localStorage.getItem(storage), key);
  expect(raw).toBeTruthy(); expect(JSON.parse(raw!).input.rows[1].instrumentId).toBeNull();
  expect(page.url()).not.toContain("600000");
  await page.reload(); await expect(page.getByRole("region", { name: "내 입력 자산 분석", exact: true })).toBeVisible();
  await page.getByLabel("자산 2 금액", { exact: true }).fill("-1");
  await page.getByRole("button", { name: "구성 확인하기", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "금액과 소수 자릿수를 확인해 주세요." })).toBeVisible();
  await page.getByRole("button", { name: "입력 지우기", exact: true }).click();
  expect(await page.evaluate(storage => localStorage.getItem(storage), key)).toBeNull();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
test("quick save requires explicit activation, retries, reuses and removes with isolated API doubles", async ({ page }) => {
  const sessionKey = "a".repeat(64);
  let saved: {id:string; input:unknown; createdAt:string}[] = [];
  let postCount = 0;
  await page.route("**/api/investment-plans", route => route.fulfill({ json: { plans: [], sessionKey } }));
  await page.route("**/api/portfolio-drafts", route => {
    if (route.request().method() === "DELETE") {
      expect(route.request().headers()["x-cairn-plan-session"]).toBe(sessionKey);
      saved = [];
      return route.fulfill({ json: { deleted:true } });
    }
    return route.fulfill({ json: { drafts:saved, sessionKey } });
  });
  await page.route("**/api/portfolio-activation", async route => {
    if (route.request().method() === "GET") return route.fulfill({json:{sessionKey}});
    const body=route.request().postDataJSON();
    expect(body.sessionKey).toBe(sessionKey);
    if (++postCount === 1) return route.fulfill({status:503,json:{error:"service_unavailable"}});
    saved = [{...body.draft,createdAt:new Date().toISOString()}];
    return route.fulfill({status:201,json:{id:body.draft.id}});
  });
  await input(page);
  expect(postCount).toBe(0);
  await page.getByRole("button",{name:"가입하고 이 자산으로 시작"}).click();
  await expect(page.getByRole("alert").filter({ hasText: "저장하지 못했어요" })).toBeVisible();
  expect(await page.evaluate(storage => localStorage.getItem(storage),key)).not.toBeNull();
  await page.getByRole("button",{name:"다시 시도",exact:true}).click();
  await page.waitForURL(/\/\?welcome=1/, { waitUntil: "domcontentloaded" });
  expect(postCount).toBe(2);
  expect(await page.evaluate(storage => localStorage.getItem(storage),key)).toBeNull();
  await page.goto("/plans");
  const region=page.getByRole("region",{name:"간편 포트폴리오 저장",exact:true});
  await region.getByRole("button",{name:"구성 보기",exact:true}).click();
  await region.getByRole("button",{name:"금액을 바꿔 다시 확인",exact:true}).click();
  await expect(page.getByLabel("자산 1 금액",{exact:true})).toHaveValue("600,000");
  await page.goto("/plans");
  await region.getByText("삭제",{exact:true}).click();
  await region.getByRole("button",{name:"간편 포트폴리오 삭제 확인",exact:true}).click();
  await expect(region.getByRole("status")).toContainText("삭제했습니다");
  expect(saved).toHaveLength(0);
});

test("guest signup interrupted before sign-in keeps the quick result and clears intent", async ({page}) => {
  await page.route("**/api/portfolio-activation", route=>route.fulfill({status:503,json:{error:"unavailable"}}));
  await input(page);
  await page.getByRole("button",{name:"가입하고 이 자산으로 시작"}).click();
  await expect(page.getByRole("alert").filter({ hasText: "지금은 연결할 수 없어요" })).toBeVisible();
  await page.getByRole("link",{name:"내 입력 확인"}).click();
  await expect(page.getByRole("region",{name:"내 입력 자산 분석",exact:true})).toBeVisible();
  expect(page.url()).not.toContain("VOO");
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem("cairn:guest-save"))).toBeNull();
});

test("save service outage remains recoverable and duplicate submission is locked", async ({page}) => {
  let reads=0, posts=0;
  let release: (() => void) | undefined;
  await page.route("**/api/portfolio-activation", async route => {
    if (route.request().method() === "GET") return route.fulfill(++reads===1 ? {status:503,json:{error:"unavailable"}} : {json:{sessionKey:"a".repeat(64)}});
    posts++;
    await new Promise<void>(resolve=>{release=resolve;});
    return route.fulfill({status:201,json:{id:route.request().postDataJSON().draft.id}});
  });
  await input(page);
  await page.getByRole("button",{name:"가입하고 이 자산으로 시작"}).click();
  const retry=page.getByRole("button",{name:"다시 시도",exact:true});
  await expect(retry).toBeVisible();
  await retry.evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
  await expect.poll(()=>posts).toBe(1);
  await expect(retry).not.toBeVisible();
  release!();
  await expect(page).toHaveURL(/\/\?welcome=1/);
  expect(posts).toBe(1);
});
test("quick assets continue to allocation with no invented targets or topup and restore after calculation", async ({ page }) => {
  await input(page);
  await page.getByRole("link", { name: "투자금을 추가하면 어떻게 달라질까요? →", exact: true }).click();
  await expect(page.getByLabel("자산 1 이름", { exact: true })).toHaveValue("VOO");
  await expect(page.getByLabel("자산 1 평가금액", { exact: true })).toHaveValue("600,000");
  await expect(page.getByLabel("자산 1 목표 비중", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("이번 추가 투자금", { exact: false })).toHaveValue("");
  await page.getByLabel("자산 1 목표 비중", { exact: true }).fill("50");
  await page.getByLabel("자산 2 목표 비중", { exact: true }).fill("50");
  await page.getByLabel("이번 추가 투자금", { exact: false }).fill("200000");
  await page.getByRole("button", { name: "내 배분 결과 보기" }).click();
  await expect(page).toHaveURL(/\/try\?mode=personal$/);
  await page.reload(); await expect(page.getByRole("region", { name: "내 계산 결과", exact: true })).toBeVisible();
  await expect(page.getByLabel("자산 1 목표 비중", { exact: true })).toHaveValue("50");
});
