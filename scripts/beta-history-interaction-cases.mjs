import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";

// Resolve composited CSS colors in the browser, including translucent panel layers.
function luminancePair(element) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  const luminance = () => {
    const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => {
      const c = channel / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  };
  const chain = [];
  for (let node = element; node; node = node.parentElement) chain.push(node);
  paint("white");
  for (const node of chain.reverse()) paint(getComputedStyle(node).backgroundColor);
  const background = luminance();
  paint(getComputedStyle(element).color);
  const ink = luminance();
  return { background, contrast: (Math.max(ink, background) + .05) / (Math.min(ink, background) + .05) };
}

export async function runHistoryInteractionCases({ page, check, url, output }) {
  for (const [width, height] of [[1440, 900], [390, 844], [360, 800]]) {
    await check(`beta-history-interaction-${width}`, async () => {
      await page.setViewportSize({ width, height });
      await page.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW");
      await expect(page.locator("[data-beta-root]")).toHaveAttribute("data-beta-ready", "true");
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const history = page.locator("[data-beta-card=history]");
      const structureTrigger = width === 1440
        ? page.getByRole("button", {name:"포트 구조 확대",exact:true})
        : page.locator('[data-mobile-structure]');
      const followingSection = page.locator(width === 1440 ? '[data-beta-card=heatmap]' : '[data-mobile-assets]');
      await expect(followingSection).toBeVisible();
      const plot = history.locator("[data-history-plot] svg");
      // Measure layout without the card group's entrance transform or viewport scrolling.
      const docY = () => followingSection.evaluate(el => {
        let top = 0;
        for (let node = el; node; node = node.offsetParent) top += node.offsetTop;
        return top;
      });
      const modes = history.getByRole("group", {name:"추이 지표",exact:true});
      const value = modes.getByRole("button", {name:"평가액",exact:true});
      const returns = modes.getByRole("button", {name:"수익률",exact:true});
      await expect(value).toHaveAttribute("aria-pressed","true");
      await expect(returns).toHaveAttribute("aria-pressed","false");
      await expect(history.locator("button[data-impact]")).toHaveCount(0);
      const firstTrace = plot.locator("[data-history-series=value] [data-history-trace]").first();
      const beforeTrace = await firstTrace.getAttribute("d");
      const before = await docY();
      await returns.click();
      await expect(returns).toHaveAttribute("aria-pressed","true");
      await expect(value).toHaveAttribute("aria-pressed","true");
      await expect(firstTrace).toHaveAttribute("d",beforeTrace);
      assert.equal(await docY(), before, `${width}px: enabling returns keeps the next card in place`);
      await value.click();
      await expect(plot.locator("[data-history-series=value]")).toHaveCount(0);
      await returns.click();
      await expect(returns).toHaveAttribute("aria-pressed","true");
      await value.click();
      await returns.click();
      await plot.scrollIntoViewIfNeeded();
      const box = await plot.boundingBox();
      let lastDate;
      for (const fraction of [.04, .55, .94]) {
        await plot.hover({ position: { x: box.width * fraction, y: box.height / 2 } });
        if (lastDate) await expect(plot).not.toHaveAttribute("aria-label", lastDate);
        lastDate = await plot.getAttribute("aria-label");
        await expect(plot).toHaveAttribute("aria-valuetext",new RegExp(lastDate));
      }
      await plot.focus();
      await plot.press("Home");
      await expect(plot).toHaveAttribute("aria-valuenow","0");
      await history.screenshot({ path: path.join(output, `history-reading-${width}.png`) });
      const dashboard = page.locator("[data-home-dashboard]");
      await page.getByRole("button", { name: "다크 모드로 전환" }).click();
      await expect(dashboard).toHaveAttribute("data-home-theme", "dark");
      if (width === 1440) {
        const calculate = page.locator('[data-beta-card=contribution]').getByRole('button', {name:'계산',exact:true});
        const flowTrigger = followingSection.getByRole('button', {name:'종목 흐름 확대',exact:true});
        for (const control of [structureTrigger, calculate, flowTrigger]) {
          await control.hover();
          await expect(control).toBeEnabled();
          await page.keyboard.press('Tab');
          await control.focus();
          await expect(control).toBeFocused();
          await expect(control).toHaveCSS('outline-style','solid');
        }
      }
      await structureTrigger.click();
      const facts = page.getByRole("dialog").locator("aside dl dt");
      await expect(facts.first()).toBeVisible();
      for (const label of await facts.all()) {
        const { contrast } = await label.evaluate(luminancePair);
        assert.ok(contrast >= 4.5, `${await label.textContent()} contrast ${contrast.toFixed(2)}`);
      }
      if (width === 1440) {
        const picker = page.getByRole("dialog").locator("aside [aria-haspopup=listbox]");
        assert.ok((await picker.evaluate(luminancePair)).contrast >= 4.5);
        await picker.click();
        const choice = page.getByRole("option").first();
        await expect(choice).toBeVisible();
        assert.ok((await choice.evaluate(luminancePair)).contrast >= 4.5);
        await choice.click();
      }
      await page.keyboard.press("Escape");
      await expect(structureTrigger).toBeFocused();
      if (width === 1440) {
        await page.locator("[data-beta-card=today] [data-expand]").click();
        const loss = page.getByRole("dialog").locator("[data-tone=negative]").first();
        assert.ok((await loss.evaluate(luminancePair)).contrast >= 4.5);
        await page.keyboard.press("Escape");
        await page.locator("[data-beta-card=contribution] [data-expand]").click();
        const submit = page.getByRole("dialog").locator("button[type=submit]").first();
        assert.ok((await submit.evaluate(luminancePair)).contrast >= 4.5);
        await page.keyboard.press("Escape");
      }
      await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
    });
  }
  await check("beta-history-touch-360", async () => {
    const phone = await page.context().browser().newPage({
      viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", locale: "ko-KR",
    });
    try {
      await phone.route("**/*", route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
      await phone.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW", { waitUntil: "domcontentloaded" });
      await expect(phone.locator("[data-beta-root]")).toHaveAttribute("data-beta-ready", "true");
      const card = phone.locator("[data-beta-card=history]");
      const svg = card.locator("[data-history-plot] svg");
      await svg.scrollIntoViewIfNeeded();
      const box = await svg.boundingBox();
      await svg.tap({ position: { x: box.width * .25, y: box.height / 2 } });
      const first = await svg.getAttribute("aria-label");
      await svg.tap({ position: { x: box.width * .75, y: box.height / 2 } });
      await expect(svg).not.toHaveAttribute("aria-label", first);
      const nav = phone.getByRole("complementary", { name: "목적별 내비게이션" });
      const menu = await nav.boundingBox();
      const selected = await svg.getAttribute("aria-label");
      const touch = await phone.context().newCDPSession(phone);
      await svg.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      const gestureBox = await svg.boundingBox();
      const start = {x:Math.round(gestureBox.x+gestureBox.width*.2),y:Math.round(gestureBox.y+gestureBox.height*.65)};
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[start]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{...start,y:start.y-75}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(svg).toHaveAttribute("aria-label",selected);
      await touch.detach();
      const current = await svg.boundingBox();
      // Leave the bottom 40px of the chart behind the floating mobile navigation.
      await phone.evaluate(delta => window.scrollBy({top:delta,behavior:"instant"}), current.y + current.height - menu.y - 40);
      await expect(svg).toHaveAttribute("aria-label",selected);
      await expect(card.getByRole("group",{name:"추이 지표"})).toBeVisible();
      await phone.screenshot({ path: path.join(output, "history-touch-360.png") });
    } finally {
      await phone.close();
    }
  });
  await check("beta-workspace-display-settings", async () => {
    const tablet = await page.context().browser().newPage({ viewport: { width: 768, height: 800 } });
    try {
      await tablet.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW&workspace=history");
      const root = tablet.locator("[data-beta-root]");
      await expect(root).toHaveAttribute("data-beta-ready", "true");
      const accountButton = tablet.locator("main > header > button[aria-haspopup=dialog]");
      const fits = () => accountButton.evaluate(el => el.clientHeight >= el.scrollHeight && el.offsetWidth >= 110);
      await expect.poll(fits).toBe(true);
      await tablet.getByRole("button", { name: "다크 모드로 전환" }).click();
      await tablet.getByRole("button", { name: "화면 설정" }).click();
      const reduced = tablet.getByRole("checkbox", { name: /모션·투명 효과 줄이기/ });
      await reduced.check();
      await tablet.reload();
      await expect(root).toHaveAttribute("data-home-theme", "dark");
      await tablet.setViewportSize({ width: 360, height: 800 });
      await tablet.getByRole("button", { name: "화면 설정" }).click();
      await expect(reduced).toBeChecked();
      await tablet.getByRole("checkbox", { name: "다크 모드" }).uncheck();
      await expect(root).toHaveAttribute("data-home-theme", "light");
    } finally {
      await tablet.close();
    }
  });
}
