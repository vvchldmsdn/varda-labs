import { writeFile } from 'node:fs/promises';
import path from 'node:path';

// Only run inside the synthetic, loopback-only full-app rehearsal.
export async function benchmarkBetaNavigation({page, url, output, bridge, enforce = true, scopeOutage}) {
  if (!['localhost','127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Local rehearsal only');
  const rows = [];
  const checks = {};
  let queries = 0;
  const record = () => { queries++; };
  bridge.on('request',record);
  const root = page.locator('[data-beta-root][data-beta-ready]:visible').first();
  const nav = page.locator('nav[aria-label="주요 화면"]:visible,nav[aria-label="Main screens"]:visible').first();
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  await page.setViewportSize({width:390,height:844});
  const result = async () => writeFile(path.join(output,'navigation.json'),JSON.stringify({rows,errors,checks},null,2));
  try {
    await page.goto(url+'/beta?mode=domain&scope=all&currency=KRW&cashAmountKrw=1000000');
    await root.waitFor();
    await nav.waitFor();
    const go = async (route, round) => {
      const target = '/beta'+route;
      const inLab = route==='/investment-lab'||route==='/simulation';
      if (inLab) await root.locator('[data-research-title]').click();
      const link = (inLab ? root : nav)
        .locator('a[href^="'+target+'?"]:visible').first();
      await link.waitFor();
      const before = queries;
      await link.evaluate(element => element.addEventListener('click', () => {
        window.navProbe = {begin:performance.now(),gap:0};
        const sample = () => {
          const probe = window.navProbe;
          if(probe.done) return;
          const now = performance.now();
          const visible = selector => Array.from(document.querySelectorAll(selector)).some(x=>x.getClientRects().length);
          if(!visible('nav[aria-label="주요 화면"],nav[aria-label="Main screens"]')) probe.gap += now-(probe.last??probe.begin);
          if(!probe.feedback && visible('a:has([data-beta-pending]),[data-beta-loading]')) probe.feedback = now-probe.begin;
          if(visible('[data-beta-loading]:not([data-checking-access])')) probe.skeleton=true;
          probe.last=now;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, { once: true }));
      await link.click();
      await page.waitForFunction(pathname=> location.pathname===pathname && Array.from(document.querySelectorAll('[data-beta-root][data-beta-ready]')).some(x=>x.getClientRects().length),target);
      const metrics = await page.evaluate(()=>{
        const p=window.navProbe;
        p.done=true;
        const ms=Math.round(performance.now()-p.begin);
        return {ms,feedback:Math.round(p.feedback??ms),skeleton:!!p.skeleton,gap:Math.round(p.gap),overflow:document.documentElement.scrollWidth>innerWidth+1};
      });
      const entry = {target,round,bridgeRequests:queries-before,...metrics};
      rows.push(entry);
      // A mounted shell, a missing-data notice and a painted result are distinct.
      const settled = await page.waitForFunction(route => {
        const visible = selector => [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
        if (!route) {
          const value=visible('[data-beta-card="value"] strong');
          if(value) return /\d/.test(value.textContent) ? 'value' : 'no-value';
        } else if (route==='/portfolio/ledger') {
          const list=visible('#native-records[aria-busy="false"]');
          if(list) {
            if(list.querySelector('li summary')) return 'rows';
            return list.querySelector('[data-tx-empty]') ? 'settled-no-row' : 'error';
          }
        } else if (route==='/portfolio/structure') {
          if(visible('[data-tx-assets] [data-tx-head]')) return 'holdings';
        } else if (route==='/investment-lab/portfolio') {
          const state=visible('[data-analysis-state]')?.dataset.analysisState;
          if(state && state!=='loading') return 'analysis-'+state;
        } else if (route==='/simulation') {
          if(visible('[data-fan-plot] svg [data-path-lines] path')) return 'chart';
          const state=visible('[data-simulation-state]')?.dataset.simulationState;
          if(state && !['loading','ready','partial'].includes(state)) return state;
        } else {
          if(visible('[data-lab-state] svg[data-research-plot] path[fill="none"]')) return 'comparison';
          if(visible('[data-lab-state] [role="region"] svg :is(polyline,circle)')) return 'observations';
          const state=visible('[data-lab-state]')?.dataset.labState;
          if(state && !['idle','loading'].includes(state)) return 'lab-'+state;
        }
        return performance.now()-window.navProbe.begin>6000 ? 'unobserved' : false;
      },route);
      entry.result = await settled.jsonValue();
      await settled.dispose();
      entry.resultMs = await page.evaluate(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return Math.round(performance.now()-window.navProbe.begin);
      });
      entry.resultRequests = queries-before;
      await result();
      if(round===0) await page.screenshot({path:path.join(output,(route.split('/').pop()||'home')+'.png')});
      await page.waitForTimeout(300);
    };
    for(let round=0;round<3;round++) {
      for(const route of ['/investment-lab/portfolio','/investment-lab','/simulation','','/portfolio/ledger','/portfolio/structure','']) await go(route,round);
    }
    if(enforce){
      const previous=queries;
      await nav.locator('a[href^="/beta?"]').first().click();
      await page.waitForTimeout(450);
      checks.reselect = queries-previous;
      await verifyHomeSummary(page, output, checks);
      await verifyWorkspace(page, nav, root, output, checks);
      if(scopeOutage) {
        await page.setViewportSize({width:390,height:844});
        scopeOutage(true);
        try {
          await nav.locator('a[href^="/beta/portfolio/ledger?"]').click();
          const failure=page.locator('[data-remaining-state="unavailable"]:visible');
          await failure.waitFor({timeout:8000});
          await page.screenshot({path:path.join(output,'scope-outage.png')});
        } finally { scopeOutage(false); }
        const retryUrl=page.url();
        const delayRetry = async route => {
          await new Promise(resolve => setTimeout(resolve, 600));
          await route.continue();
        };
        await page.route('**/beta/portfolio/ledger?*', delayRetry);
        try {
          await page.getByRole('button',{name:/조회 다시 시도|Retry loading/}).first().click();
          const busy = page.getByRole('button',{name:/다시 불러오는 중|Retrying/});
          await busy.waitFor({timeout:3000});
          checks.retryDisabled = await busy.isDisabled();
          if (!checks.retryDisabled) throw new Error('Duplicate retry possible');
          await page.locator('#native-records[aria-busy="false"]:visible').waitFor();
        } finally { await page.unroute('**/beta/portfolio/ledger?*', delayRetry); }
        checks.retrySameUrl=page.url()===retryUrl;
        if(!checks.retrySameUrl) throw new Error('Retry changed the ledger URL');
      }
      // Keep the draft in an independent tab. Never submit a transaction.
      const formPage = await page.context().newPage();
      formPage.on('pageerror', error => errors.push(error.name));
      try {
        await verifyDeferredActions(formPage, url, output, checks);
      } finally {
        await formPage.screenshot({path:path.join(output,'actions-last.png')});
        await formPage.close();
      }
      if(checks.reselect!==0) throw new Error('Active home issued new queries');
      if(rows.some(m=>m.target==='/beta' && m.skeleton)) throw new Error('A home tab switch mounted a second loading screen');
      if(rows.some(m=>m.overflow||m.gap>100)||errors.length) throw new Error('Navigation or viewport regression');
    }
  } finally {
    bridge.off('request',record);
    await result();
    await page.screenshot({path:path.join(output,'navigation-last.png')});
  }
}

async function verifyHomeSummary(page, output, checks) {
  const home=page.locator('[data-v38-mobile-home]:visible');
  const plot=home.locator('[data-v28-history=home]');
  const calculate=home.locator('[data-mobile-calculate]');
  await calculate.waitFor();
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  checks.homePlanReachable=await calculate.evaluate(button=>{
    const rect=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
  });
  if (!checks.homePlanReachable) throw new Error('Navigation obscured the mobile calculation button');
  if (await plot.count()) throw new Error('Hidden mobile plot mounted before use');
  await home.getByRole('button',{name:/^(자산 흐름 그래프|Value history graph)$/}).click();
  await plot.locator('[data-expand]').waitFor();
  await page.waitForTimeout(450);
  await page.screenshot({path:path.join(output,'home-graph.png')});
  await home.getByRole('button',{name:/^(평가액 요약|Portfolio value)$/}).click();
  await page.waitForTimeout(400);
  checks.homeGraphRetained=await plot.count()===1;
  if(!checks.homeGraphRetained) throw new Error('History lost its selection on return to summary');
}

async function verifyWorkspace(page, nav, root, output, checks) {
  const shot = name=>page.screenshot({path:path.join(output,name+'.png')});
  const ready = async path=> {
    await page.waitForFunction(p=>location.pathname===p,path);
    await root.waitFor();
  };
  const tab = route=>nav.locator('a[href^="/beta'+route+'?"]').first();
  const title = root.locator('[data-research-title]');
  const research = root.locator('.labPick45 nav:visible');
  const lab='/beta/investment-lab/portfolio';
  await page.setViewportSize({width:390,height:480});
  await tab('/investment-lab/portfolio').click();
  await ready(lab);
  await page.waitForTimeout(600);
  const y=await page.evaluate(()=>{window.scrollTo(0,210);return scrollY;});
  if (y<20) throw new Error('Short viewport was not scrollable');
  // Playwright auto-scrolls sticky locators before a click. Hit their visible
  // centers directly so the measured scroll offset is the user's position.
  const clickPinned = async target => {
    await target.waitFor({state:'visible'});
    const box=await target.boundingBox();
    if(!box) throw new Error('Research menu item is missing');
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  };
  await clickPinned(title);
  await clickPinned(research.locator('a').nth(1));
  await ready('/beta/investment-lab');
  await page.goBack();
  await ready(lab);
  await page.waitForTimeout(1300);
  checks.scroll={expected:y,actual:await page.evaluate(()=>scrollY)};
  await shot('restored');
  // Hold only the lab page request. Another tab must still be reachable
  // through the real navigation UI while the first request is outstanding.
  const hold = async route=>{
    checks.delayedRequest=true;
    await new Promise(resolve=>setTimeout(resolve,1300));
    await route.continue().catch(()=>{});
  };
  await page.route('**/beta/simulation?*',hold);
  try {
    await title.click();
    await research.locator('a').nth(2).click();
    await page.waitForTimeout(350);
    checks.pendingNav=await nav.isVisible();
    await shot('pending');
    await tab('/portfolio/structure').click({timeout:700});
    await ready('/beta/portfolio/structure');
    await page.waitForTimeout(1100);
    checks.superseded=new URL(page.url()).pathname;
  } finally { await page.unroute('**/beta/simulation?*',hold); }
  await page.setViewportSize({width:320,height:640});
  await tab('/portfolio/ledger').click();
  await ready('/beta/portfolio/ledger');
  await page.waitForTimeout(800);
  checks.narrowOverflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  await shot('narrow-ledger');
  await page.setViewportSize({width:390,height:480});
  const journal=page.locator('#native-records[aria-busy="false"]:visible');
  await journal.waitFor();
  const ledgerY=await page.evaluate(()=>{window.scrollTo(0,130);return scrollY;});
  await tab('/portfolio/structure').click();
  await ready('/beta/portfolio/structure');
  await tab('/portfolio/ledger').click();
  await journal.waitFor();
  await page.waitForTimeout(600);
  checks.ledgerScroll={expected:ledgerY,actual:await page.evaluate(()=>scrollY)};
  await shot('restored-ledger');
  await tab('/investment-lab/portfolio').click();
  await ready(lab);
  await title.press('ArrowDown');
  await page.waitForSelector('.labPick45 a[aria-current="page"]:focus');
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('.labPick45 a[href^="/beta/investment-lab?"]:focus');
  await page.keyboard.press('Enter');
  await ready('/beta/investment-lab');
  await page.waitForTimeout(450);
  checks.keyboardTab=await title.evaluate(node=>node===document.activeElement && node.getAttribute('aria-expanded')==='false');
  await tab('/portfolio/ledger').click();
  await journal.waitFor();
  // A slow Home response must leave an explicit pending signal and an
  // interruptible navigation bar. No previous numbers can stand in for Home.
  const isHome = url => url.pathname==='/beta';
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const holdHome = async route=>{
    checks.homeRequested=true;
    await gate;
    await route.continue().catch(()=>{});
  };
  await page.route(isHome,holdHome);
  try {
    await tab('').click();
    await tab('').locator('[data-beta-pending]').waitFor({state:'attached',timeout:3000});
    await page.waitForTimeout(350);
    checks.homePending=await nav.isVisible() && new URL(page.url()).pathname==='/beta/portfolio/ledger'
      && !await page.locator('[data-beta-card="value"]:visible,[data-desktop-home]:visible').count();
    await shot('home-pending');
    await tab('/portfolio/structure').click();
    await ready('/beta/portfolio/structure');
  } finally {
    release();
    await page.unroute(isHome,holdHome);
  }
  await page.waitForTimeout(650);
  if(!checks.homeRequested || !checks.homePending || new URL(page.url()).pathname!=='/beta/portfolio/structure')
    throw new Error('A delayed home read hid navigation or replaced a later selection');
  await tab('/portfolio/ledger').click();
  await journal.waitFor();
  await page.setViewportSize({width:1440,height:900});
  await page.waitForTimeout(350);
  await shot('desktop-ledger');
  await page.goto(new URL('/beta?mode=domain&scope=all&currency=KRW&cashAmountKrw=1000000',page.url()).href);
  await root.waitFor();
  await shot('desktop-home');
  const desk=page.locator('nav[aria-label="주요 메뉴"]:visible a[href^="/beta/investment-lab/portfolio?"]').first();
  await desk.click();
  await ready(lab);
  await shot('desktop-lab');
  if (!checks.keyboardTab || ledgerY<20 || Math.abs(checks.ledgerScroll.actual-ledgerY)>2 ||
      !checks.delayedRequest || !checks.pendingNav || checks.narrowOverflow || checks.superseded!=='/beta/portfolio/structure' ||
      Math.abs(checks.scroll.actual-y)>2) throw new Error('Navigation state regression');
}

async function verifyDeferredActions(page, url, output, checks) {
  page.setDefaultTimeout(6000);
  const home = url+'/beta?mode=domain&scope=all&currency=KRW&cashAmountKrw=1000000';
  await page.setViewportSize({width:390,height:844});
  await page.goto(home);
  const open = page.getByRole('button',{name:'매수 또는 매도 기록 입력'});
  const dialog = page.getByRole('dialog',{name:'매수/매도 기록'});
  const manual = dialog.getByRole('button',{name:'직접 입력',exact:true});
  await open.click();
  const asset = dialog.locator('select[name=assetId]');
  const quantity = dialog.locator('input[name=quantity]');
  await asset.waitFor();
  if (await manual.isVisible()) throw new Error('The direct trade form should open before entry methods');
  await asset.selectOption({index:1});
  await quantity.fill('3');
  const original = await asset.inputValue();
  await asset.selectOption('new');
  if (await quantity.inputValue()) throw new Error('Quantity leaked to another instrument');
  await asset.selectOption(original);
  checks.draftRestored = await quantity.inputValue() === '3';
  await page.screenshot({path:path.join(output,'draft.png')});
  // A direct launch dismisses to Home. The active draft must survive a full
  // close. Other instruments stay in memory only while the sheet is mounted.
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(() => !history.state?.cairnLayer && document.activeElement?.getAttribute('aria-label')==='매수 또는 매도 기록 입력');
  await open.click();
  await quantity.waitFor();
  checks.draftReopened = await quantity.inputValue() === '3' && await asset.inputValue() === original;
  await dialog.getByRole('button',{name:'입력 방식',exact:true}).click();
  await manual.waitFor();
  await dialog.getByRole('link',{name:'사진 · CSV 가져오기'}).waitFor();
  await manual.click();
  await quantity.waitFor();
  if (await quantity.inputValue() !== '3') throw new Error('Draft lost on entry method switch');
  checks.parkedAfterBack = [];
  for(const back of ['escape','button']) {
    await asset.selectOption('new');
    if(await quantity.inputValue()) throw new Error('New instrument inherited a parked quantity');
    if(back==='escape') await page.keyboard.press('Escape');
    else await dialog.getByRole('button',{name:'이전 화면',exact:true}).click();
    await manual.click();
    await asset.selectOption(original);
    checks.parkedAfterBack.push(await quantity.inputValue()==='3');
  }
  if(!checks.parkedAfterBack.every(Boolean)) throw new Error('Parked instrument lost on back');
  const side = name => dialog.getByRole('group',{name:'매매 종류'}).getByRole('button',{name,exact:true});
  await side('매도').click();
  if(await quantity.inputValue()) throw new Error('Buy quantity inherited by sale');
  await quantity.fill('2');
  await page.goBack();
  await manual.waitFor();
  await manual.click();
  await quantity.waitFor();
  if(await side('매도').getAttribute('aria-pressed')!=='true' || await quantity.inputValue()!=='2')
    throw new Error('Sell draft lost on browser back');
  await side('매수').click();
  checks.sidesAfterBack=await quantity.inputValue()==='3' && await asset.inputValue()===original;
  if(!checks.sidesAfterBack) throw new Error('Buy draft lost after switching sides and going back');
  await dialog.getByRole('button',{name:'이전 화면',exact:true}).click();
  await manual.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')==='매수 또는 매도 기록 입력');
  checks.tradeFocusRestored = page.url() === home;
  if (!checks.draftRestored || !checks.draftReopened || !checks.tradeFocusRestored)
    throw new Error('Trade draft or return target changed');
  await page.setViewportSize({width:1440,height:900});
  await page.goto(home);
  await page.locator('[data-beta-ready]:visible').first().waitFor();
  await page.getByRole('button',{name:'계산',exact:true}).first().click();
  await page.waitForURL(href => href.searchParams.get('previewOrders')==='1');
  checks.contributionRequested = new URL(page.url()).searchParams.get('cashAmountKrw') === '1000000';
  if (!checks.contributionRequested) throw new Error('Default order preview amount changed');
}
