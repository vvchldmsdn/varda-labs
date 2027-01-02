import assert from "node:assert/strict";
import path from "node:path";
import { expect } from "@playwright/test";

export async function fulfillHistoryReturns(route) {
  const params = new URL(route.request().url()).searchParams;
  await route.fulfill({ headers: { "X-Cairn-Display-Binding": "b".repeat(64) }, json: {
    status: "complete", currency: "KRW", basis: "invested_assets_excluding_cash",
    range: { start: params.get("start"), end: params.get("end") },
    points: [
      { date: "2026-09-12", segment: "2026-04-02", returnPct: -1, dailyReturnPct: 0 },
      { date: "2026-09-23", segment: "2026-04-02", returnPct: 2.35, dailyReturnPct: 0 },
      { date: "2026-10-02", segment: "2026-04-02", returnPct: 3.1, dailyReturnPct: 0 },
    ], gaps: [],
  } });
}

async function contrastOf(label, { gradient = false } = {}) {
  let pixel = null;
  if (gradient) {
    // Sample the painted mobile holding detail behind its labels.
    await label.evaluate(el => el.setAttribute("data-contrast-sample", ""));
    try {
      const image = await label.screenshot({animations:"disabled", scale:"css", caret:"initial", style:"[data-contrast-sample], [data-contrast-sample] * {color:transparent!important;text-shadow:none!important}"});
      pixel = image.toString("base64");
    } finally {
      await label.evaluate(el => el.removeAttribute("data-contrast-sample"));
    }
  }
  return label.evaluate(async (element, png) => {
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
    if (png) {
      const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
      ctx.drawImage(bitmap, Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1, 0, 0, 1, 1);
      bitmap.close();
    } else {
      // For solid controls, use their own painted surface, independent of an
      // overlapping sticky element or the drawer's animated screen coordinates.
      const layers = [];
      for (let node = element; node; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
      paint("white");
      for (const color of layers.reverse()) paint(color);
    }
    const background = luminance();
    paint(getComputedStyle(element).color);
    const ink = luminance();
    return (Math.max(ink, background) + .05) / (Math.min(ink, background) + .05);
  }, pixel);
}

export async function runHistoryInteractionCases({ page, check, url, output }) {
  const endpoint = "**/beta/api/history/period-attribution?*";
  await page.route(endpoint, fulfillHistoryReturns);
  try {
    // Desktop requests the return series on load. Keep the fixture inside the six-month window.
    await page.clock.setSystemTime(new Date("2026-10-03T02:00:00Z"));
    await runHistoryCharts({ page, check, url, output });
  } finally {
    await page.unroute(endpoint, fulfillHistoryReturns);
    await page.clock.setSystemTime(new Date());
  }
  await runTouchAndSettings({ page, check, url, output });
}

async function runHistoryCharts({ page, check, url, output }) {
  for (const [width, height] of [[1440, 900], [390, 844], [360, 800]]) {
    await check(`beta-history-interaction-${width}`, async () => {
      await page.setViewportSize({ width, height });
      await page.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW");
      await expect(page.locator("[data-beta-root]")).toHaveAttribute("data-beta-ready", "true");
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const mobile = width !== 1440;
      const actions = page.getByRole("group", {name:"홈 바로가기"});
      if (mobile) await actions.getByRole("button", { name: "자산 추이", exact: true }).click();
      const history = page.locator("[data-beta-card=history]:visible");
      const structureTrigger = width === 1440
        ? page.getByRole("button", {name:"포트 구조 확대",exact:true})
        : page.getByRole("region",{name:"보유 종목",exact:true}).getByRole("button",{name:/^VOO · A ·/});
      const followingSection = mobile ? actions : page.getByRole("region",{name:"오늘 변동",exact:true});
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
      await expect(returns).toHaveAttribute("aria-pressed", String(!mobile));
      await expect(history.locator("button[data-impact]")).toHaveCount(0);
      const firstTrace = plot.locator("[data-history-series=value] [data-history-trace]").first();
      // The compact reading can wrap onto a second line. Compare the trace in
      // axis coordinates so the responsive plot height can change without changing its data.
      const traceReading = () => firstTrace.evaluate(trace => {
        const series = trace.closest("[data-history-series]");
        const labels = Array.from(series.querySelectorAll("text"));
        const top = Number(series.getAttribute("data-plot-top")), bottom = Number(series.getAttribute("data-plot-bottom"));
        if (!Number.isFinite(top) || !(bottom > top)) throw Error("invalid plot bounds");
        const curve = trace.getAttribute("d").replace(/([-\d.]+),([-\d.]+)/g, (_, x, y) =>
          x + "," + ((Number(y) - top) / (bottom - top)).toFixed(6));
        return { curve, ticks: labels.map(label => label.textContent) };
      });
      const returnTrace = plot.locator("[data-history-series=return] [data-history-trace]").first();
      if (!mobile) {
        await expect(returnTrace).toBeVisible();
        await expect(history.getByText("각 선은 독립 눈금")).toBeVisible();
        await returns.click();
      }
      await expect(returns).toHaveAttribute("aria-pressed", "false");
      await expect(plot.locator("[data-history-series=return]")).toHaveCount(0);
      await expect(value).toBeDisabled();
      await expect(firstTrace).toBeVisible();
      const beforeTrace = await traceReading();
      const before = await docY();
      const dashboard = page.locator("[data-home-dashboard]");
      await returns.click();
      await expect(returns).toHaveAttribute("aria-pressed","true");
      await expect(value).toHaveAttribute("aria-pressed","true");
      await expect(returnTrace).toBeVisible();
      await expect.poll(traceReading).toEqual(beforeTrace);
      assert.equal(await docY(), before, `${width}px: enabling returns keeps the next card in place`);
      await value.click();
      await expect(value).toHaveAttribute("aria-pressed","false");
      await expect(plot.locator("[data-history-series=value]")).toHaveCount(0);
      await expect(returns).toBeDisabled();
      await returns.press("Enter");
      await expect(returns).toHaveAttribute("aria-pressed","true");
      await expect(returnTrace).toBeVisible();
      assert.equal(await docY(), before, `${width}px: selecting returns keeps the next card in place`);
      await value.click();
      await returns.click();
      await expect(value).toHaveAttribute("aria-pressed","true");
      await expect(returns).toHaveAttribute("aria-pressed","false");
      await expect(plot.locator("[data-history-series=return]")).toHaveCount(0);
      await expect.poll(traceReading).toEqual(beforeTrace);
      assert.equal(await docY(), before, `${width}px: restoring value keeps the next card in place`);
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
      await page.getByRole("button", { name: "다크 모드로 전환" }).click();
      await expect(dashboard).toHaveAttribute("data-home-theme", "dark");
      if (width === 1440) {
        const calculate = page.locator('[data-beta-card=contribution]').getByRole('button', {name:'계산',exact:true});
        const flowTrigger = page.getByRole('button', {name:'종목 흐름 확대',exact:true});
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
      const dialog = page.getByRole("dialog");
      const facts = mobile
        ? dialog.getByText(/^(현재 평가액|현재 비중|목표 비중)$/)
        : dialog.locator("aside dl dt");
      if (mobile) {
        await expect(facts).toHaveCount(3);
        await expect(dialog).toContainText("8,102,864원");
        await expect(dialog).toContainText("24.2%");
      }
      await expect(facts.first()).toBeVisible();
      for (const label of await facts.all()) {
        const contrast = await contrastOf(label, { gradient: mobile });
        assert.ok(contrast >= 4.5, `${await label.textContent()} contrast ${contrast.toFixed(2)}`);
      }
      if (width === 1440) {
        const picker = page.getByRole("dialog").locator("aside [aria-haspopup=listbox]");
        assert.ok((await contrastOf(picker)) >= 4.5);
        await picker.click();
        const choice = dialog.getByRole("listbox").getByRole("option").first();
        await expect(choice).toBeVisible();
        assert.ok((await contrastOf(choice)) >= 4.5);
        await choice.click();
        await expect(picker).toHaveAttribute("aria-expanded","false");
      }
      await page.keyboard.press("Escape");
      await expect(structureTrigger).toBeFocused();
      if (width === 1440) {
        await page.locator("[data-beta-card=today] [data-expand]").click();
        const loss = page.getByRole("dialog").locator("[data-tone=negative]").first();
        assert.ok((await contrastOf(loss)) >= 4.5);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await page.locator("[data-beta-card=contribution] [data-expand]").click();
        await expect(dialog).toHaveAttribute("data-drawer-kind", "contribution");
        const submit = dialog.getByRole("button", { name:"배분 계산", exact:true });
        await expect(submit).toBeEnabled();
        const contrast = await contrastOf(submit);
        assert.ok(contrast >= 4.5, `contribution submit contrast ${contrast.toFixed(2)}`);
        await page.keyboard.press("Escape");
      }
      await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
    });
  }
}

async function runTouchAndSettings({ page, check, url, output }) {
  await check("beta-history-touch-360", async () => {
    const phone = await page.context().browser().newPage({
      viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", locale: "ko-KR",
    });
    try {
      await phone.route("**/*", route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
      await phone.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW", { waitUntil: "domcontentloaded" });
      await expect(phone.locator("[data-beta-root]")).toHaveAttribute("data-beta-ready", "true", {timeout:30000});
      const pages = phone.getByRole("group", { name:"홈 바로가기" });
      const graphPage = pages.getByRole("button", { name:"자산 추이" });
      const summaryPage = pages.getByRole("button", { name:"자산 요약" });
      await graphPage.tap();
      const card = phone.locator("[data-beta-card=history]:visible");
      await expect(summaryPage).toBeVisible();
      await expect(card).toHaveAttribute("aria-hidden", "false");
      const svg = card.locator("[data-history-plot] svg");
      await svg.scrollIntoViewIfNeeded();
      const box = await svg.boundingBox();
      await svg.tap({ position: { x: box.width * .25, y: box.height / 2 } });
      const first = await svg.getAttribute("aria-label");
      await svg.tap({ position: { x: box.width * .75, y: box.height / 2 } });
      await expect(svg).not.toHaveAttribute("aria-label", first);
      const nav = phone.getByRole("navigation", { name: "주요 화면" });
      const selected = await svg.getAttribute("aria-label");
      const touch = await phone.context().newCDPSession(phone);
      await svg.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      const gestureBox = await svg.boundingBox();
      const start = {x:Math.round(gestureBox.x+gestureBox.width*.2),y:Math.round(gestureBox.y+gestureBox.height*.65)};

      // A held horizontal touch inspects a date; a quick swipe returns to the summary.
      const end = { ...start, x:Math.round(gestureBox.x + gestureBox.width * .9) };
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[start]});
      await new Promise(resolve => setTimeout(resolve, 250));
      await expect(svg).not.toHaveAttribute("aria-label",selected);
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[end]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(svg).not.toHaveAttribute("aria-label",selected);
      await expect(card).toHaveAttribute("aria-hidden", "false");
      const inspectedDate = await svg.getAttribute("aria-label");
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[start]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[end]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(card).toHaveAttribute("aria-hidden", "true");
      await expect(graphPage).toBeVisible();
      await expect(phone.getByRole("button", {name:"평가액 상세 33,482,910 원",exact:true})).toBeVisible();
      // Chromium suppresses a tap immediately after a native pan; start the next interaction by keyboard.
      await graphPage.press("Enter");
      await expect(card).toHaveAttribute("aria-hidden", "false");
      await expect(svg).toHaveAttribute("aria-label", inspectedDate);
      await svg.scrollIntoViewIfNeeded();
      const [chartBox, menuBox] = await Promise.all([svg.boundingBox(), nav.boundingBox()]);
      assert.ok(chartBox && menuBox && chartBox.y + chartBox.height <= menuBox.y, "floating navigation leaves the V38 chart unobstructed");
      const verticalStart = {x:Math.round(chartBox.x + chartBox.width * .5),y:Math.round(chartBox.y + chartBox.height * .65)};
      const heldDate = await svg.getAttribute("aria-label");
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[verticalStart]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{...verticalStart,y:verticalStart.y-75}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await touch.detach();
      await expect(svg).toHaveAttribute("aria-label",heldDate);
      await expect(card).toHaveAttribute("aria-hidden", "false");
      await expect(summaryPage).toBeVisible();
      await expect(card.getByRole("group",{name:"추이 지표"})).toBeVisible();
      await phone.screenshot({ path: path.join(output, "history-touch-360.png") });
    } finally {
      await phone.close();
    }
  });
  await check("beta-workspace-display-settings", async () => {
    const tablet = await page.context().browser().newPage({ viewport: { width: 768, height: 800 } });
    try {
      await tablet.route("**/*", route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
      await tablet.goto(url + "/qa-beta-visual?mode=domain&scope=all&currency=KRW&workspace=history");
      const root = tablet.locator("[data-beta-root]");
      await expect(root).toHaveAttribute("data-beta-ready", "true");
      const accountButton = tablet.getByRole("button", { name:"QA portfolio", exact:true });
      const fits = () => accountButton.evaluate(el => el.clientHeight >= el.scrollHeight && el.offsetWidth >= 110);
      await expect.poll(fits).toBe(true);
      await tablet.getByRole("button", { name: "다크 모드로 전환" }).click();
      await tablet.getByRole("button", { name: "화면 설정" }).click();
      const reduced = tablet.getByRole("checkbox", { name: /모션·투명 효과 줄이기/ });
      await reduced.check();
      await tablet.reload();
      await expect(root).toHaveAttribute("data-home-theme", "dark");
      await tablet.setViewportSize({ width: 360, height: 800 });
      await tablet.getByRole("button", { name: "조회 범위와 메뉴" }).click();
      await tablet.getByRole("dialog").getByRole("button", { name: "화면 설정" }).click();
      await expect(reduced).toBeChecked();
      await tablet.getByRole("checkbox", { name: "다크 모드" }).uncheck();
      await expect(root).toHaveAttribute("data-home-theme", "light");
    } finally {
      await tablet.close();
    }
  });
}
