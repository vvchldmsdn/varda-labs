import assert from 'node:assert/strict';
import path from 'node:path';
import {expect} from '@playwright/test';
import {runPeriodAttributionCases} from './beta-period-attribution-cases.mjs';
import {fulfillHistoryReturns,runHistoryInteractionCases} from './beta-history-interaction-cases.mjs';

// Actual presentation components/CSS in the disposable Next build. No account writes.
export async function runBetaVisualCases({page,check,url,output}) {
  await runPeriodAttributionCases({page,check,url,output});
  await runHistoryInteractionCases({page,check,url,output});
  await check('beta-session-check-uses-neutral-loading-screen',async()=>{
    await page.setViewportSize({width:390,height:844});
    const api='**/api/portfolio/read-session';
    let finishSession;
    const sessionGate=new Promise(resolve=>{finishSession=resolve;});
    const delaySession=async route=>{
      await sessionGate;
      await route.fulfill({json:{binding:'b'.repeat(64)}});
    };
    await page.route(api,delaySession);
    try {
      await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
      const home=page.locator('[data-beta-root]');
      const loading=page.locator('[data-beta-loading][data-checking-access]');
      await expect(home).toHaveAttribute('data-beta-ready','true');
      await expect(loading).toBeHidden();
      const sessionRequest=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/portfolio/read-session');
      await page.evaluate(()=>{
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
      await sessionRequest;
      await expect(home).toBeHidden();
      await expect(loading.getByRole('status')).toHaveText('접속을 확인하고 있어요');
      await expect(loading.getByRole('navigation')).toHaveCount(0);
      finishSession();
      await expect(loading).toBeHidden();
      await expect(home).toBeVisible();
    } finally {
      finishSession();
      await page.unroute(api,delaySession);
    }
  });
  await check('beta-asset-structure-domain-mobile', async () => {
    await page.setViewportSize({width:382,height:841});
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW&workspace=structure');
    const home=page.locator('[data-beta-root]');
    await expect(home).toHaveAttribute('data-beta-ready','true');
    // The real-account branch retains source evidence, but only one set of chart controls.
    const summary=home.getByText('포트 구조 상세',{exact:true});
    await expect(summary).toHaveCount(1);
    await summary.click();
    const ring=home.getByRole('button',{name:'원형',exact:true});
    const map=home.getByRole('button',{name:'비중 지도',exact:true});
    await map.click();
    await expect(map).toHaveAttribute('aria-pressed','true');
    if(await home.getAttribute('data-cairn-v42')!==null) {
      const picker=home.getByRole('combobox',{name:'상세 종목 선택',exact:true});
      await expect(picker.getByRole('option')).toHaveCount(8);
      const [key]=await picker.selectOption({label:'KODEX 200 · B'});
      const structure=home.locator('details').filter({has:page.getByRole('group',{name:'비중 차트',exact:true})});
      const selected=structure.getByRole('button',{name:'KODEX 200 · B · 14.0%',exact:true,pressed:true});
      await expect(selected).toBeVisible();
      await ring.click();
      await expect(ring).toHaveAttribute('aria-pressed','true');
      await expect(selected).toBeVisible();
      await expect(picker).toHaveValue(key);
      await home.getByText('가격 근거와 목표 편차',{exact:true}).click();
      await expect(map).toHaveCount(1);
      await expect(ring).toHaveCount(1);
      await expect(home.getByText('종목 통화',{exact:true}).filter({visible:true})).toBeVisible();
    }
    await expect(home.getByRole('link',{name:/목표와 얼마나 달라졌을까요/})).toHaveAttribute('href',/#beta-target-drift$/);
  });
  await check('beta-movement-chart-stays-visible-on-short-mobile', async () => {
    await page.setViewportSize({width:360,height:640});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
    const home=page.locator('[data-home-dashboard]');
    await expect(home).toHaveAttribute('data-beta-ready','true');
    const nav=home.getByRole('navigation',{name:'주요 화면'});
    const startUrl=page.url();
    for(const [start,end,side] of [[175,40,'left'],[75,280,'right']]){
      const bar=await nav.boundingBox();
      const slide=async(x,y,to)=>{
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(to,y,{steps:10});
        await page.mouse.up();
      };
      await slide(start,bar.y+bar.height/2,end);
      const handle=home.getByRole('button',{name:'메뉴 펼치기'});
      await expect(handle).toHaveAttribute('data-edge',side);
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      assert.equal(page.url(),startUrl);
      const grip=await handle.boundingBox();
      await slide(grip.x+grip.width/2,grip.y+grip.height/2,175);
      await expect(nav).toBeInViewport();
    }
    const daily=await home.getAttribute('data-cairn-v42')!==null;
    const movement=daily
      ? home.getByRole('group',{name:'홈 바로가기'}).getByRole('button',{name:'오늘 변동',exact:true})
      : home.locator('[data-v38-mobile-home] [data-mobile-movement]');
    await movement.click();
    const title=daily?'오늘 변동':'종목별 변동';
    const detail=page.getByRole('dialog',{name:title,exact:true});
    await expect(detail).toBeVisible();
    const surface=daily ? detail.locator('[data-flight-card]') : detail;
    await expect.poll(() => surface.evaluate((el,fullWidth) => {
      const r=el.getBoundingClientRect();
      if(el.querySelector('header').offsetHeight<56) return false;
      if(fullWidth) return r.left===0 && r.right===innerWidth && r.top===20 && r.bottom===innerHeight;
      return r.left>=4 && r.left<=14 && Math.abs(r.left-(innerWidth-r.right))<1 &&
        r.top>=10 && r.top<=40 && innerHeight-r.bottom>=4 && innerHeight-r.bottom<=14;
    },daily)).toBe(true);
    await expect(page.getByRole('navigation',{name:'주요 화면',exact:true})).toHaveCount(0);
    const overview=detail.getByRole('tabpanel',{name:'종목별',exact:true});
    const sort=overview.getByRole('combobox',{name:'종목 정렬 기준'});
    const holdings=daily ? overview.locator('details:has(summary b)')
      : overview.getByRole('list',{name:'종목별 평가액과 오늘의 변동'}).getByRole('listitem');
    await expect(holdings).toHaveCount(8);
    if(daily) {
      await expect(sort).toHaveValue('impact');
      await expect(holdings.first()).toBeInViewport({ratio:1});
      await expect(overview.getByText('현재 수량 기준 변동 소계',{exact:true})).toBeVisible();
      await expect(overview.getByRole('status')).toHaveText('비교 8종목 · 제외 1종목');
    } else {
      await expect(overview).toContainText('비교 8종목 소계 · 제외 1종목');
      const chart=detail.getByRole('img',{name:'종목별 오늘의 평가액 기여'});
      await expect(chart).toBeInViewport();
      await expect(chart.locator('rect[data-tone=up]').first()).toBeVisible();
      await expect(chart.locator('rect[data-tone=down]').first()).toBeVisible();
      const barsFit=await chart.evaluate(svg=>{
        const view=svg.viewBox.baseVal;
        return [...svg.querySelectorAll('rect')].every(bar=>{
          const bounds=bar.getBBox();
          return bounds.x>=view.x&&bounds.y>=view.y&&bounds.x+bounds.width<=view.x+view.width&&bounds.y+bounds.height<=view.y+view.height;
        });
      });
      assert.ok(barsFit,'rising and falling bars fit within the visible chart');
    }
    await page.screenshot({path:path.join(output,'beta-movement-chart-short-360.png')});
    const scroller=detail.locator('[data-beta-panel-scroll]');
    await expect(scroller).toHaveAccessibleName(title);
    const tabs=detail.getByRole('tablist');
    const tabTargets=await tabs.getByRole('tab').evaluateAll(items=>items.map(item=>[item.offsetWidth,item.offsetHeight]));
    assert.equal(tabTargets.length,3);
    assert.ok(tabTargets.every(([width,height])=>width>=44 && height>=44 && height<=48),'compact single-line tabs keep touch targets');
    await expect(overview).toContainText('+32,000원');
    await overview.getByText(daily?'제외된 종목과 사유':'제외 사유',{exact:true}).click();
    await expect(overview.getByText('QA 제외 종목 · 시작 가격 확인 필요')).toBeVisible();
    const checkKodex=async row=>{
      if(daily) {
        await expect(row.getByText('KODEX 200 · QA account',{exact:true})).toBeVisible();
        const value=row.getByText('현재 평가액',{exact:true}).locator('+ dd');
        await expect(value).toBeVisible();
        await expect(value).toHaveText('4,687,607원');
      } else {
        await expect(row).toContainText('KODEX 200');
        await expect(row).toContainText('4,687,607 원');
      }
    };
    await sort.selectOption('value');
    if(daily) await holdings.nth(2).locator('summary').click();
    await checkKodex(holdings.nth(2));
    const byChange=daily?'impact':'change';
    await sort.selectOption(byChange);
    const amounts=['+8,000','+7,250','+5,750','+5,000','-4,500','+4,250','+3,500','+2,750'];
    await expect(holdings.locator(daily?'summary span:has(em) b:visible':'strong')).toHaveText(amounts.map(n=>n+(daily?'원':' 원')));
    await checkKodex(holdings.nth(4));
    // Impact is the daily view's default. Leave a non-default sort across the tab change.
    if(daily) await sort.selectOption('value');
    const trades=overview.getByRole('link',{name:daily?'거래 기록 보기':'내 거래 기록 보기',exact:true});
    await trades.scrollIntoViewIfNeeded();
    await expect(trades).toBeInViewport({ratio:1});
    const top=await scroller.evaluate(el=>el.scrollTop);
    assert.ok(top>0,'the movement body can scroll to the final link');
    await tabs.getByRole('tab',{name:'종목별',exact:true}).press('End');
    await expect(tabs.getByRole('tab',{name:'변동 기여'})).toBeFocused();
    await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBe(0);
    if(daily) {
      const drivers=detail.getByRole('tabpanel',{name:'변동 기여'});
      await expect(drivers).toContainText('비교 8종목 소계 · 제외 1종목');
      await expect(drivers.locator('[aria-hidden=true] > i[data-tone=up]')).toBeInViewport({ratio:1});
      await expect(drivers.locator('[aria-hidden=true] > i[data-tone=down]')).toBeInViewport({ratio:1});
      const contributions=drivers.getByRole('list',{name:'종목별 변동 기여 목록'});
      await expect(contributions.locator('strong')).toHaveText(amounts.map(n=>n+'원'));
      await expect(contributions.getByRole('listitem').first()).toBeInViewport({ratio:1});
    }
    await page.keyboard.press('Home');
    await expect(sort).toHaveValue(daily?'value':byChange);
    await checkKodex(holdings.nth(daily?2:4));
    await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBe(top);
    await page.keyboard.press('Escape');
    await expect(movement).toBeFocused();
    await expect(page.getByRole('navigation',{name:'주요 화면',exact:true})).toBeVisible();
  });
  const profitApi = '**/beta/api/realized-profit?*';
  const profitFixture = async route => {
    const scope = new URL(route.request().url()).searchParams.get('scope');
    const binding = route.request().headers()['x-cairn-display-binding'];
    assert.ok(binding);
    const ledger = {total:null,verifiedSubtotal:null,through:'2026-09-30',sales:1,valued:0,missingCostSales:1,scopeComplete:false,fees:'separate'};
    const month = {month:'2026-09',domesticKrw:'10000',overseasUsd:null,overseasBrokerKrw:null};
    await route.fulfill({headers:{'X-Cairn-Display-Binding':binding},json:{scope,ledger:{KRW:ledger,USD:ledger},
      broker:[{accountLabel:'Synthetic broker',startDate:'2026-09-01',endDate:'2026-09-30',domesticKrw:'10000',
        overseasUsd:null,overseasBrokerKrw:null,subtotalKrw:'10000',months:[month]}]}});
  };
  await page.route(profitApi,profitFixture);
  const chartGeometry=async svg=>{
    await expect.poll(async()=>svg.evaluate(el=>Math.abs(el.viewBox.baseVal.width-el.getBoundingClientRect().width))).toBeLessThan(1);
    await expect.poll(async()=>svg.evaluate(el=>Math.abs(el.viewBox.baseVal.height-el.getBoundingClientRect().height))).toBeLessThan(1);
    const dot=svg.locator('circle').last(), bounds=await dot.boundingBox();
    assert.ok(bounds&&bounds.width>0&&Math.abs(bounds.width-bounds.height)<0.5,'selected marker must remain circular');
  };
  for(const [width,height] of [[1440,900],[1366,768],[390,844],[360,800]]) {
    await check(`beta-visual-${width}`,async()=>{
      await page.setViewportSize({width,height});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
      const home=page.locator('[data-beta-root]');await expect(home).toHaveAttribute('data-beta-ready','true');
      const mobile=width<=760;
      const v42=mobile && await home.getAttribute('data-cairn-v42')!==null;
      const mobileHome=home.locator('[data-v38-mobile-home]');
      const today=mobile ? mobileHome.locator('[data-mobile-daily]').first() : home.locator('[data-beta-card=today]');
      const actions=mobileHome.getByRole('group',{name:'홈 바로가기'});
      const valueTrigger=mobile ? mobileHome.getByRole('button',{name:/^보유손익/}) : home.getByRole('button',{name:'현재 평가액',exact:true});
      const showChart=async()=>{if(mobile)await actions.getByRole('button',{name:'자산 추이',exact:true}).click();};
      const showBalance=async()=>{if(mobile)await actions.getByRole('button',{name:'자산 요약',exact:true}).click();};
      const movement=actions.getByRole('button',{name:'오늘 변동'});
      const panels=page.getByRole('dialog');
      const structureTrigger=page.getByRole('button',{name:'포트 구조 확대',exact:true});
      const headline=mobile ? today.getByRole('button') : today.getByRole('button',{name:'현재 수량 기준 변동 소계',exact:true});
      await expect(headline).toBeVisible();
      // One holding has no baseline. Preserve the eight comparable amounts
      // without presenting their percentage as the whole portfolio return.
      await expect(today.getByLabel('오늘 변동률 · KRW 기준',{exact:true})).toHaveCount(0);
      const amount=mobile ? headline.locator('b').first() : today.getByLabel('현재 수량 기준 변동 소계 · KRW',{exact:true});
      await expect(amount).toContainText('+32,000');
      if (mobile) await expect(amount).toHaveCSS('font-size','13.5px');
      else assert.ok(await amount.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))>=22);
      const contribution=home.locator('[data-beta-card=contribution]');
      const settings=mobile ? actions.getByRole('button',{name:'추가 투자'}) : contribution.getByRole('button',{name:'추가 투자 설정',exact:true});
      if(mobile){
        await expect(headline).toHaveAccessibleName('현재 수량 기준 소계 +32,000원 +0.10%');
        await headline.click();
        await expect(panels.getByText('비교 8종목 · 제외 1종목',{exact:true})).toBeVisible();
        await expect(panels).toContainText('비교 소계 기준');
        await expect(panels).toContainText('현재 수량 기준 변동 소계');
        await expect(panels).toContainText('가격 +39,000원');
        await expect(panels).toContainText('환율 -7,000원');
        await page.keyboard.press('Escape');
        await expect(headline).toBeFocused();
        const realized = mobileHome.getByRole('button',{name:/^실현/});
        await realized.click();
        const realizedDialog = page.getByRole('dialog',{name:'누적 실현손익',exact:true});
        await expect(realizedDialog).toContainText('취득원가 미확인 1건');
        await expect(realizedDialog.locator('[data-value-detail]')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(realized).toBeFocused();
        const valuation = mobileHome.getByRole('button',{name:/^평가액 상세/});
        const compactValue = await valuation.innerText();
        await mobileHome.getByRole('button',{name:'원 단위로 보기'}).click();
        await expect(valuation).not.toHaveText(compactValue);
        await expect(panels).toHaveCount(0);
        await mobileHome.getByRole('button',{name:'단위 줄이기'}).click();
        await valuation.click();
        await expect(panels.locator('[data-value-detail]')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(valuation).toBeFocused();
      }else{
        await expect(today.getByLabel('소계 수익률 · KRW 기준',{exact:true})).toContainText('+0.10%');
        await expect(today.locator('[data-impact="price"]')).toHaveText('가격 +39,000원');
        await expect(today.locator('[data-impact="fx"]')).toHaveText('환율 -7,000원');
        const exclusions=today.locator('details');
        await expect(exclusions.locator('summary')).toHaveText('1종목 제외');
        await exclusions.locator('summary').click();
        await expect(exclusions.getByText('QA 제외 종목 · 시작 가격 확인 필요',{exact:true})).toBeVisible();
        await exclusions.locator('summary').click();
        await expect(contribution.getByRole('textbox',{name:'추가 투자 금액 (만원)'})).toBeEditable();
        await expect(contribution.getByRole('group',{name:'투자금 바로가기'}).getByRole('button')).toHaveCount(4);
      }
      if(!mobile)await expect(contribution.getByRole('button',{name:'계산',exact:true})).toBeEnabled();
      await expect(page.getByRole('button',{name:mobile?'시세 갱신 · 시세 갱신 미연결':'실시간 시세 갱신',exact:true})).toBeDisabled();
      if (mobile) {
        await expect(home.getByText('시세 갱신 미연결',{exact:true})).toHaveCount(0);
        await page.getByRole('button',{name:'조회 범위와 메뉴',exact:true}).click();
      }
      const quoteStatus=page.getByRole('button',{name:'시세 갱신 미연결',exact:true});
      await quoteStatus.click();
      const quoteDetails=page.getByRole('dialog',{name:'시세 갱신',exact:true});
      await expect(quoteDetails.getByRole('status')).toHaveText('시세 갱신 미연결');
      await expect(quoteDetails.getByText('최근 가격 기준',{exact:true})).toBeVisible();
      await expect(quoteDetails.locator('dd')).toHaveText('—');
      if (width === 360) await page.goBack();
      else await page.keyboard.press('Escape');
      await expect(quoteDetails).toHaveCount(0);
      await expect(quoteStatus).toBeFocused();
      if (mobile) {
        const menu=page.getByRole('dialog',{name:'조회 범위와 메뉴',exact:true});
        await expect(menu).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(page.getByRole('button',{name:'조회 범위와 메뉴',exact:true})).toBeFocused();
      }
      await showChart();
      await chartGeometry(page.locator('[data-beta-card="history"] [data-history-plot] svg'));
      await showBalance();
      if(width===1440){
        await page.evaluate(()=>{ location.hash='beta-target-drift'; });
        await expect(page.locator('dialog [data-detail-kind=drift]')).toBeVisible();
        await expect(page.locator('dialog [data-dialog-close]')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('[data-beta-card=structure] [data-expand]')).toBeFocused();
        await page.evaluate(()=>history.replaceState(null,'',location.pathname+location.search));
        await page.setViewportSize({width:900,height});
        await chartGeometry(page.locator('[data-beta-card="history"] [data-history-plot] svg'));
        await page.setViewportSize({width,height});
        await chartGeometry(page.locator('[data-beta-card="history"] [data-history-plot] svg'));
      }
      const ring=page.locator('[data-beta-card="structure"] [data-allocation-ring] svg');
      const nav=home.getByRole('navigation',{name:mobile?'주요 화면':'투자 도구',exact:true});
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      const navBox=await nav.boundingBox();
      if(!mobile){
        const todayBox=await today.boundingBox();
        assert.ok(navBox&&todayBox&&navBox.y===0&&navBox.height<todayBox.y&&navBox.x+navBox.width<width,'desktop tools stay in the header');
        for(const [label,fragment] of [['홈',''],['포트 구성','#tool-structure'],['비중 실험','#tool-experiment'],['예측 검증','#tool-verify']]){
          const link=nav.getByRole('link',{name:label,exact:true});
          await expect(link).toBeVisible();
          assert.equal(new URL(await link.getAttribute('href'),url).hash,fragment);
        }
        await expect(ring.getByRole('button',{name:/KODEX 200/})).toHaveCount(1);
        await expect(ring.getByRole('button',{name:/069500/})).toHaveCount(0);
        const bounds=await ring.boundingBox();
        assert.ok(bounds&&Math.abs(bounds.width-bounds.height)<1&&Math.abs(bounds.width-72)<1,'compact allocation chart is square');
        const cardBounds=await contribution.boundingBox();
        const chart=await page.locator('[data-v28-history=home] [data-history-plot]').boundingBox();
        const allocation=await page.locator('[data-beta-card=structure]').boundingBox();
        assert.ok(cardBounds&&allocation&&chart&&Math.abs(cardBounds.y-allocation.y)<1&&allocation.x>=cardBounds.x+cardBounds.width&&chart.height>=200&&chart.width>chart.height*2&&cardBounds.height<330,'feature pair stays side by side and the wide plot keeps its reading area');
      } else {
        assert.ok(navBox&&Math.abs(navBox.y+navBox.height-(height-7))<1,'the dock stays inside the mobile viewport');
        for(const [label,route] of [['홈','/beta'],['투자 랩','/beta/investment-lab/portfolio'],['기록','/beta/history'],['자산','/beta/portfolio/structure']]){
          const link=nav.getByRole('link',{name:label,exact:true});
          await expect(link).toBeVisible();
          assert.equal(new URL(await link.getAttribute('href'),url).pathname,route);
        }
        await expect(nav.getByRole('button',{name:'매수 또는 매도 기록 입력'})).toHaveAttribute('aria-haspopup','dialog');
        await expect(movement).toHaveAccessibleName('오늘 변동');
        // v54 puts the complete holdings list on Home. Back must restore its scroll position.
        const holdings=mobileHome.getByRole('table',{name:/종목 · 비중/});
        const rows=holdings.getByRole('rowheader').getByRole('button');
        await expect(rows).toHaveCount(8);
        await rows.first().click();
        const first=page.getByRole('dialog',{name:'VOO',exact:true});
        await expect(first).toContainText('8,102,864원');
        await expect(first).toContainText('평가 단가');
        await first.getByRole('button',{name:'VOO 닫기'}).click();
        await expect(rows.first()).toBeFocused();
        await page.setViewportSize({width,height:540});
        const last=rows.last();
        await last.scrollIntoViewIfNeeded();
        const before=await last.evaluate(el=>el.getBoundingClientRect().top);
        await expect(last).toBeInViewport();
        await last.click();
        const stock=page.getByRole('dialog',{name:'BND',exact:true});
        await expect(stock).toContainText('1,942,009원');
        await expect(stock).toContainText('현재 비중');
        await page.goBack();
        await expect(last).toBeFocused();
        await expect.poll(()=>last.evaluate(el=>el.getBoundingClientRect().top)).toBeCloseTo(before,0);
        await page.setViewportSize({width,height});
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

      await page.getByRole('button',{name:'다크 모드로 전환'}).click();
      await page.reload();
      await expect(page.locator('[data-home-dashboard]')).toHaveAttribute('data-home-theme','dark');
      await valueTrigger.click();
      const darkPanel=page.getByRole('dialog').locator('[data-beta-panel]');
      if(v42) {
        const surface=darkPanel.locator('.cornerX + *');
        await expect(surface).toHaveCSS('background-color',/^rgba?\((?:[0-5]?\d), (?:[0-6]?\d), (?:[0-8]?\d)\)$/);
        await expect(surface).toHaveCSS('clip-path',/^path\(/);
      } else if (mobile) {
        // The inset mobile window paints the dark home canvas under a translucent layer.
        await expect(darkPanel).toHaveCSS('background-image',/radial-gradient\(.+linear-gradient\(rgb\(25, 31, 40\)/);
        await expect(darkPanel).toHaveCSS('mask-image',/^radial-gradient\(/);
      } else {
        await expect(darkPanel).toHaveCSS('background-color','rgb(38, 54, 65)');
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.getByRole('button',{name:'라이트 모드로 전환'}).click();
      if(mobile){
        await movement.click();
        await panels.getByRole('tab',{name:'최근 흐름',exact:true}).click();
      }
      const homeHeatmap=mobile ? panels.getByRole('tabpanel',{name:'최근 흐름',exact:true}) : home.locator('[data-beta-card=heatmap]');
      const heatTrigger=mobile ? movement : homeHeatmap.getByRole('button',{name:'종목 흐름 확대',exact:true});
      const heatDialog=page.getByRole('dialog');
      if(v42){
        await checkWeeklyMovement(page,homeHeatmap,heatDialog);
      } else {
        await expect(homeHeatmap.locator('[data-heatmap-cell]')).toHaveCount(mobile ? 8*7 : 5*14);
        await expect(homeHeatmap.locator('[data-heatmap-grid]')).toHaveAttribute('data-orientation','horizontal');
        await expect(homeHeatmap.locator('[data-heatmap-cell]').first()).toHaveText('');
        await expect(homeHeatmap.locator('[data-row-index="0"][data-cell-index="0"]')).toHaveAttribute('aria-label',mobile ? /2026-09-27/ : /2026-09-20/);
        await expect(homeHeatmap.locator('[data-row-index="0"]').last()).toHaveAttribute('aria-label',/2026-10-03/);
        const viewport=homeHeatmap.getByRole('region',{name:'종목 흐름 · 가로 탐색',exact:true});
        if (mobile) {
          const scroller=panels.getByRole('region',{name:'종목별 변동',exact:true});
          const tabs=panels.getByRole('tablist');
          const before=await tabs.boundingBox();
          assert.equal(await viewport.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,'only the movement body scrolls vertically');
          await viewport.evaluate(el=>{el.scrollLeft=0;});
          await scroller.evaluate(el=>{el.scrollTop=el.scrollHeight;});
          const finalTile=homeHeatmap.locator('[data-row-index="7"][data-cell-index="0"]');
          await expect(finalTile).toBeInViewport();
          const after=await tabs.boundingBox();
          assert.ok(before&&after&&Math.abs(before.y-after.y)<1,'scrolling holdings keeps the tabs in place');
          await scroller.evaluate(el=>{el.scrollTop=0;});
        } else {
          assert.equal(await viewport.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,'inline heatmap must show all holding rows without a nested vertical scroller');
        }
        const firstDay=homeHeatmap.locator('[data-row-index="0"][data-cell-index="0"]');
        const position=() => firstDay.evaluate(el => el.getBoundingClientRect().top + window.scrollY);
        const beforeSelection=await position();
        await firstDay.click();
        const reading=homeHeatmap.locator('[data-v38-heat] [aria-live="polite"]');
        if (mobile) {
          await expect(firstDay).toHaveAttribute('aria-pressed','true');
          await expect(reading).toContainText('09.27');
          await expect(firstDay.locator('span')).toHaveText('<0.01↓');
          await expect(reading.locator('strong')).toHaveText('<0.01% ↓');
        } else {
          const dailyPopover=page.getByRole('region',{name:'선택한 종목의 날짜별 변동',exact:true});
          await expect(dailyPopover).toContainText('가격 영향');
          await expect(dailyPopover).toContainText('환율 영향');
          await page.keyboard.press('Escape');
          await expect(dailyPopover).toBeHidden();
        }
        assert.ok(Math.abs(await position()-beforeSelection)<1,'selecting a heatmap cell does not move the matrix');
        await firstDay.focus();
        await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
        await expect(homeHeatmap.locator('[data-cell-index="2"][data-row-index="0"]')).toBeFocused();
        await expect(homeHeatmap.locator('[data-cell-index="2"][data-row-index="0"]')).toHaveAttribute('aria-label',mobile ? /2026-09-29/ : /2026-09-22/);
        await expect(homeHeatmap.locator('[data-cell-index="2"][data-row-index="0"]')).toHaveAttribute('aria-pressed','true');
        if (mobile) {
          await expect(reading).toContainText('09.29');
          await expect(homeHeatmap.locator('[data-cell-index="2"][data-row-index="0"] span')).toHaveText('+0.01');
          await expect(reading.locator('strong')).toHaveText('+0.01%');
        } else {
          await homeHeatmap.getByRole('button',{name:'히트맵 선택 해제'}).click();
          await heatTrigger.click();
        }
        if(mobile){
          await heatDialog.getByRole('button',{name:'14일',exact:true}).click();
          await expect(heatDialog.locator('[data-heatmap-cell]')).toHaveCount(112);
          await expect(heatDialog.getByText('10.01',{exact:true})).toBeVisible();
          assert.ok(await viewport.evaluate(el=>el.scrollWidth>el.clientWidth&&el.scrollHeight<=el.clientHeight+1),'the 14-day matrix pans horizontally only');
          await heatDialog.getByRole('tab',{name:'종목별',exact:true}).click();
          await heatDialog.getByRole('tab',{name:'최근 흐름',exact:true}).click();
          await expect(heatDialog.getByRole('button',{name:'14일',exact:true})).toHaveAttribute('aria-pressed','true');
          await expect(reading).toContainText('09.29');
          await expect(heatDialog.locator('[data-row-index="0"][data-cell-index="0"]')).toHaveAttribute('aria-label',/2026-09-20/);
          await viewport.evaluate(el=>{el.scrollLeft=0;});
          const secondHolding=heatDialog.locator('[data-row-index="1"][data-cell-index="0"]');
          await secondHolding.click();
          await expect(reading).toContainText('QQQ · 09.20');
          await heatDialog.getByRole('button',{name:'7일',exact:true}).click();
          await expect(heatDialog.locator('[data-heatmap-cell]')).toHaveCount(56);
          await expect(secondHolding).toHaveAttribute('aria-pressed','true');
          await expect(reading).toContainText('QQQ · 09.27');
        }else{
          await heatDialog.getByRole('group',{name:'종목 흐름 기간'}).getByRole('button',{name:'7일',exact:true}).click();
          await expect(heatDialog.locator('[data-heatmap-cell]')).toHaveCount(56);
          await heatDialog.getByRole('group',{name:'종목 흐름 기간'}).getByRole('button',{name:'전체',exact:true}).click();
          await expect(heatDialog.locator('[data-heatmap-cell]')).toHaveCount(248);
          await heatDialog.locator('[data-row-index="0"][data-cell-index="2"]').click();
          await expect(heatDialog.locator('[data-row-index="0"][data-cell-index="2"]')).toHaveAttribute('aria-label',/2026-09-05 .*비교 불가/);
          await expect(heatDialog).toContainText('비교 자료 없음');
        }
        if(!mobile)assert.equal(await heatDialog.getByRole('region',{name:'종목 흐름 · 가로 탐색'}).evaluate(el=>el.scrollHeight<=el.clientHeight+1),true);
      }
      await page.screenshot({path:path.join(output,`beta-heatmap-${width}.png`)});
      await page.keyboard.press('Escape');await expect(heatDialog).toHaveCount(0);
      await expect(heatTrigger).toBeFocused();
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:path.join(output,`beta-home-${width}.png`),fullPage:true});
      await settings.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog',{name:'추가 투자',exact:true})).toBeVisible();
      if(mobile){
        await expect(panels.getByRole('textbox',{name:'신규 투자금 (만원)'})).toBeEditable();
        await expect(panels.getByRole('group',{name:'투입 금액 빠른 선택'}).getByRole('button')).toHaveCount(4);
        await panels.getByRole('button',{name:'100만',exact:true}).click();
        await expect(panels.getByRole('textbox',{name:'신규 투자금 (만원)'})).toHaveValue('100');
        await expect(panels.getByRole('button',{name:'배분 계산'})).toBeEnabled();
      }
      await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(settings).toBeFocused();
      await valueTrigger.click();
      const dialog=page.getByRole('dialog').last();await expect(dialog.locator('[data-value-detail]')).toBeVisible();
      assert.equal(await dialog.getByRole('region',{name:'투자자산 구성 표',exact:true}).evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,'value rows use the dialog scroll, not another vertical scroller');
      const ribbon=await dialog.locator('[data-value-ribbon]').boundingBox();
      const costs=await dialog.getByRole('region',{name:'투자자산 보유 수익률',exact:true}).boundingBox();
      assert.ok(ribbon&&costs&&ribbon.y<costs.y&&ribbon.y+ribbon.height<height,'composition must precede costs and appear in the opening viewport');
      await expect(dialog.getByText('전체 투자자산 평가액',{exact:true})).toHaveCount(0);
      await expect(dialog.getByText('현재 가격·환율 기준',{exact:true})).toHaveCount(0);
      const composition=dialog.locator('[data-composition-bar]');const segments=composition.locator('[data-segment-key]');
      const geometries=await segments.evaluateAll(els=>els.map(el=>({x:el.getBoundingClientRect().x,right:el.getBoundingClientRect().right})));
      for(let i=1;i<geometries.length;i++)assert.ok(Math.abs(geometries[i].x-geometries[i-1].right)<1,'segments must be contiguous');
      const korea=dialog.locator('table').getByRole('button',{name:/KODEX 200/});await korea.hover();
      await expect(composition.getByRole('tooltip')).toContainText('KODEX 200');
      const key=await composition.locator('[data-active=true]').getAttribute('data-segment-key');
      await korea.click();await expect(composition.locator('[data-segment-key="'+key+'"]')).toHaveAttribute('aria-pressed','true');
      await expect(composition.locator('[data-segment-key="'+key+'"]')).toHaveCSS('transform','none');
      await page.screenshot({path:path.join(output,`beta-value-${width}.png`)});
      await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
      if(mobile)await movement.click();
      const contributor=mobile ? panels.getByRole('tab',{name:'변동 기여',exact:true}) : page.getByRole('button',{name:'오늘의 기여 종목 상세 보기',exact:true});
      await contributor.click();
      const contributors=mobile ? panels.getByRole('tabpanel',{name:'변동 기여',exact:true}) : page.getByRole('dialog',{name:'기여 상세',exact:true});
      if (mobile) {
        await expect(contributors).toContainText('비교 8종목 소계 · 제외 1종목');
        await expect(contributors).toContainText('+32,000원');
        await contributors.getByText('제외 사유',{exact:true}).click();
        await expect(contributors.getByText('QA 제외 종목 · 시작 가격 확인 필요')).toBeVisible();
        const rows=contributors.getByRole('list',{name:'종목별 변동 기여 목록'}).getByRole('listitem');
        await expect(rows).toHaveCount(8);
        await expect(rows.locator('strong')).toHaveText(['+8,000원','+7,250원','+5,750원','+5,000원','-4,500원','+4,250원','+3,500원','+2,750원']);
        await expect(rows.nth(4)).toContainText('KODEX 200');
      } else {
        const contributorRows=contributors.getByLabel('종목별 변동 기여 목록').getByRole('button');
        await expect(contributorRows).toHaveCount(8);
        await expect(contributorRows.first()).toHaveAttribute('aria-label',/가격 변동 .+ 환율 변동/);
      }
      await page.keyboard.press('Escape');
      await expect(mobile ? movement : contributor).toBeFocused();
      await headline.click();
      if(mobile){
        await panels.getByRole('button',{name:'거래 근거와 실현손익'}).click();
        await expect(dialog.getByText('소계 수익률',{exact:true})).toBeVisible();
        await expect(dialog.getByText('소계 수익률',{exact:true}).locator('+ dd')).toHaveText('+0.10%');
        await expect(dialog.locator('[data-impact="price"]').filter({hasText:'+39,000원'})).toContainText('+0.12%p');
        await expect(dialog.locator('[data-impact="fx"]').filter({hasText:'-7,000원'})).toContainText('-0.02%p');
      }
      const list=dialog.getByLabel('종목별 변동 기여 목록',{exact:true});await expect(list.getByRole('button')).toHaveCount(8);
      const realized = dialog.getByRole('region',{name:'누적 실현손익',exact:true});
      await expect(realized).toContainText('+10,000원');
      await expect(realized).toContainText('취득원가 미확인 1건');
      const boxes=await list.getByRole('button').evaluateAll(els=>els.map(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,bottom:r.bottom};}));
      assert.ok(boxes.slice(1).every((row,index)=>row.y>=boxes[index].bottom-1&&Math.abs(row.x-boxes[0].x)<1),'narrow drawer retains a readable single column');
      if(mobile){
        const sizes=await dialog.locator('header [data-cairn-metric] > dd:first-of-type').evaluateAll(els=>els.map(el=>parseFloat(getComputedStyle(el).fontSize)));
        assert.equal(sizes.length,2);assert.ok(sizes.every(size=>size>=23&&size<=32),'two mobile metrics fit at readable matched sizes');
      }
      const last=list.getByRole('button').last();await last.click();await expect(last).toHaveAttribute('aria-pressed','true');
      await list.scrollIntoViewIfNeeded();
      const closeBounds=await dialog.locator('[data-dialog-close]').boundingBox();
      const scrollBounds=await list.evaluate(el=>{let node=el.parentElement;while(node&&getComputedStyle(node).overflowY!=='auto')node=node.parentElement;const r=node?.getBoundingClientRect();return r?{y:r.y}:null;});
      assert.ok(closeBounds&&scrollBounds&&closeBounds.y+closeBounds.height<=scrollBounds.y,'close control must remain outside scrolling financial content');
      await page.screenshot({path:path.join(output,`beta-today-${width}.png`)});
      await page.keyboard.press('Escape');
      if(mobile){
        await expect(panels.getByRole('button',{name:'거래 근거와 실현손익'})).toBeFocused();
        await page.keyboard.press('Escape');
      }
      await expect(dialog).toHaveCount(0);
      await showChart();
      await page.getByRole('button',{name:'추이 상세',exact:true}).click();
      const periods=dialog.getByRole('group',{name:'조회 기간'});
      const quarter=periods.getByRole('button',{name:'3개월',exact:true});
      await quarter.focus();await page.keyboard.press('Enter');await expect(quarter).toHaveAttribute('aria-pressed','true');
      const periodTargets=await periods.getByRole('button').evaluateAll(els=>els.map(el=>({height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width,duration:getComputedStyle(el).transitionDuration,underlineDuration:getComputedStyle(el,'::after').transitionDuration})));
      assert.ok(periodTargets.every(button=>button.height>=44&&button.width>=44&&button.duration==='0s'&&button.underlineDuration==='0s'),'period choices retain touch targets and reduced motion');
      if(mobile){
        const year=periods.getByRole('button',{name:'1년',exact:true});
        await expect(year).toBeVisible();
        await year.click();
        await expect(year).toHaveAttribute('aria-pressed','true');
      }else await periods.getByRole('button',{name:'전체',exact:true}).click();
      await quarter.click();
      const history=dialog.locator('[data-history-plot] svg');await chartGeometry(history);await history.focus();await page.keyboard.press('Home');
      await expect(history).toHaveAttribute('aria-label',/2026-07-03/);await page.keyboard.press('End');await expect(history).toHaveAttribute('aria-label',/2026-10-03/);
      await page.screenshot({path:path.join(output,`beta-history-${width}.png`)});
      await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
      await showBalance();
      if(mobile){
        const domestic=mobileHome.getByRole('button',{name:/^KODEX 200/});
        await domestic.click();
        await expect(dialog).toHaveAccessibleName('KODEX 200');
        await expect(dialog).toContainText('4,687,607원');
        await expect(dialog.getByText('현재 비중',{exact:true}).locator('+ dd')).toHaveText('14%');
      }else{
        await structureTrigger.click();
        const detailRing=dialog.locator('[data-allocation-ring] svg');await expect(detailRing).toBeVisible();
        const donutBounds=await detailRing.boundingBox(),panelBounds=await dialog.locator('[data-beta-panel]').boundingBox();
        assert.ok(donutBounds&&panelBounds&&donutBounds.y+donutBounds.height<panelBounds.y+panelBounds.height,'entire donut fits first viewport');
        const domestic=detailRing.getByRole('button',{name:/KODEX 200/});
        await domestic.click();
        await expect(domestic).toHaveAttribute('aria-pressed','true');
        await expect(domestic).toHaveCSS('outline-style','none');
      }
      await page.screenshot({path:path.join(output,`beta-structure-${width}.png`)});
      await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
      const funding=page.getByRole('region',{name:'Synthetic funding'});await funding.scrollIntoViewIfNeeded();
      await funding.locator('[data-segment-key="KR"]').hover();await expect(funding.getByRole('tooltip')).toContainText('KODEX 200');
      await page.screenshot({path:path.join(output,`beta-funding-${width}.png`)});
      const returned=page.getByRole('region',{name:'Synthetic recovered history'});await returned.scrollIntoViewIfNeeded();
      await chartGeometry(returned.locator('svg'));
      await expect(returned.locator('[data-return-series="recoveredPct"]')).toHaveCount(2);
      await returned.getByRole('slider').focus();await page.keyboard.press('Home');for(let i=0;i<4;i++)await page.keyboard.press('ArrowRight');
      await expect(returned.getByRole('slider')).toHaveAttribute('aria-valuetext',/2026-10-02 .*종가 미확인/);
      await page.screenshot({path:path.join(output,`beta-recovered-${width}.png`)});
    });
  }
  await page.unroute(profitApi,profitFixture);
  for(const [width,height] of [[1440,900],[390,844],[360,800]]) {
    await check(`original-home-navigation-and-chart-${width}`,async()=>{
      await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto(url+'/qa-original-visual');
      const links=page.getByRole('navigation',{name:'내 자산 더 살펴보기'});
      await expect(links.getByRole('link',{name:'추가 투자 계산',exact:true})).toHaveAttribute('href',/additional-contribution.*preview=design/);
      const periods=page.getByRole('group',{name:'조회 기간',exact:true});
      await periods.getByRole('button',{name:'1개월',exact:true}).click();
      await expect(periods.getByRole('button',{name:'1개월',exact:true})).toHaveAttribute('aria-pressed','true');
      const svg=page.getByRole('img',{name:'기간별 포트폴리오 평가액 추이',exact:true});
      await chartGeometry(svg);
      await periods.getByRole('button',{name:'전체',exact:true}).focus();await page.keyboard.press('Space');
      await expect(periods.getByRole('button',{name:'전체',exact:true})).toHaveAttribute('aria-pressed','true');
      const targets=await periods.getByRole('button').evaluateAll(els=>els.map(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})));
      assert.ok(targets.every(r=>r.width>=44&&r.height>=44));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.screenshot({path:path.join(output,`original-home-${width}.png`),fullPage:true});
    });
  }
  await check('beta-structure-short-viewport-1265',async()=>{
    await page.setViewportSize({width:1265,height:712});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
    await expect(page.locator('[data-beta-root]')).toHaveAttribute('data-beta-ready','true');
    await page.getByRole('button',{name:'포트 구조 확대',exact:true}).click();
    const dialog=page.getByRole('dialog');
    const ring=dialog.locator('[data-allocation-ring] svg');await expect(ring).toBeVisible();
    const donutBounds=await ring.boundingBox(),panelBounds=await dialog.locator('[data-beta-panel]').boundingBox();
    assert.ok(donutBounds&&panelBounds&&donutBounds.y>=panelBounds.y&&donutBounds.y+donutBounds.height<panelBounds.y+panelBounds.height,'entire donut fits the shorter opening viewport');
    await ring.getByRole('button',{name:/KODEX 200/}).click();
    const selectedBounds=await ring.boundingBox();
    assert.ok(selectedBounds&&panelBounds&&selectedBounds.y+selectedBounds.height<panelBounds.y+panelBounds.height,'selecting a holding keeps the donut fully visible');
    await page.screenshot({path:path.join(output,'beta-structure-1265.png')});
    await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
  });
  await check('beta-visual-currency-basis',async()=>{
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=USD');
    const today=page.locator('[data-beta-card="today"]');
    await expect(today.getByLabel('현재 수량 기준 변동 소계 · USD',{exact:true})).toContainText('+22.86');
    await expect(today).toContainText('비교 8종목 소계');
    await expect(today.getByLabel('오늘 변동률 · KRW 기준',{exact:true})).toHaveCount(0);
    await expect(today.getByLabel('소계 수익률 · KRW 기준',{exact:true})).toContainText('+0.10%');
    await expect(page.locator('[data-beta-card="heatmap"]')).toContainText('KRW 기준');
  });
  await page.emulateMedia({reducedMotion:'no-preference'});
  await check('beta-v28-shared-history-overlays',async()=>{
    const endpoint='**/beta/api/history/period-attribution?*';
    const response=fulfillHistoryReturns;
    await page.route(endpoint,response);
    try{
      await page.setViewportSize({width:1440,height:900});
      await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
      await expect(page.locator('[data-beta-root]')).toHaveAttribute('data-beta-ready','true');
      const home=page.locator('[data-v28-history=home]');
      const chart=home.locator('[data-history-plot] svg');
      const valueTrace=chart.locator('[data-history-series=value] [data-history-trace]').first();
      const returnTrace=chart.locator('[data-history-series=return] [data-history-trace]').first();
      await home.getByRole('button',{name:'6개월',exact:true}).click();
      const returns=home.getByRole('button',{name:'수익률',exact:true});
      // A previous visit may have retained the value-only preference.
      if(await returns.getAttribute('aria-pressed')==='true') await returns.click();
      await expect(returns).toHaveAttribute('aria-pressed','false');
      await expect(returnTrace).toHaveCount(0);
      const valuePath=await valueTrace.getAttribute('d');
      await home.getByRole('button',{name:'수익률',exact:true}).click();
      await expect(returnTrace).toBeVisible();
      await expect(valueTrace).toHaveAttribute('d',valuePath);
      const returnPath=await returnTrace.getAttribute('d');
      await home.getByRole('button',{name:'평가액',exact:true}).click();
      await expect(valueTrace).toHaveCount(0);
      await expect(returnTrace).toHaveAttribute('d',returnPath);
      await home.getByRole('button',{name:'평가액',exact:true}).click();
      const open=home.getByRole('button',{name:'추이 상세',exact:true});
      await open.click();
      const panel=page.getByRole('dialog').locator('[data-v28-history=detail]');
      await expect(panel.getByRole('button',{name:'수익률',exact:true})).toHaveAttribute('aria-pressed','true');
      await panel.locator('input[type=date]').fill('2026-09-23');
      await expect(panel.locator('[data-history-plot] svg')).toHaveAttribute('aria-valuetext',/2026-09-23.*\+2\.35%/);
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
      await expect(chart).toHaveAttribute('aria-valuetext',/2026-09-23.*\+2\.35%/);
      await page.setViewportSize({width:390,height:844});
      await page.getByRole('button',{name:'자산 추이',exact:true}).click();
      await expect(chart).toHaveAttribute('aria-label','2026-09-23');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }finally{
      await page.unroute(endpoint,response);
    }
  });
  await check('beta-home-source-card-motion-and-drawer-fit',async()=>{
    await page.setViewportSize({width:1440,height:900});
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
    await expect(page.locator('[data-beta-root]')).toHaveAttribute('data-beta-ready','true');
    const today=page.locator('[data-beta-card=today]');
    const contribution=page.locator('[data-beta-card=contribution]');
    for (const card of [today,contribution,page.locator('[data-beta-card=structure]')]) {
      await card.hover();
      await expect(card).toHaveCSS('transform','matrix(1.006, 0, 0, 1.006, 0, -6)');
    }
    const map=page.locator('[data-beta-card=heatmap]');
    const cell=map.locator('[data-row-index="1"][data-cell-index="3"]');
    const neighbor=map.locator('[data-row-index="1"][data-cell-index="4"]');
    await cell.scrollIntoViewIfNeeded();
    const hit=await cell.boundingBox(),neighborHit=await neighbor.boundingBox();
    await cell.hover();
    await expect.poll(async()=>{
      const active=await cell.evaluate(el=>parseFloat(getComputedStyle(el,'::before').right));
      const pressed=await neighbor.evaluate(el=>parseFloat(getComputedStyle(el,'::before').left));
      return active < -3 && Math.abs(active + pressed) < .18;
    }).toBe(true);
    assert.deepEqual(await cell.boundingBox(),hit);
    assert.deepEqual(await neighbor.boundingBox(),neighborHit);
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect.poll(()=>cell.evaluate(el=>getComputedStyle(el,'::before').right)).toBe('0px');
    const allocation=page.locator('[data-beta-card=structure]');
    await allocation.hover();
    await expect(allocation).toHaveCSS('transform','none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    const dialog=page.getByRole('dialog');
    const panel=dialog.locator('[data-beta-panel]');
    const structure=page.getByRole('button',{name:'포트 구조 확대',exact:true});
    await structure.click();
    await expect(panel).toHaveCSS('width','464px');
    const drift=dialog.getByRole('link',{name:/목표와 얼마나 달라졌을까요/});
    await drift.click();
    await expect(dialog.locator('[data-detail-kind=drift]')).toBeVisible();
    await dialog.getByRole('button',{name:'이전 화면'}).click();
    await expect(drift).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(structure).toBeFocused();
    const history=page.getByRole('button',{name:'추이 상세',exact:true});
    await history.click();
    await expect(panel).toHaveCSS('width','1120px');
    const modes=dialog.getByRole('group',{name:'추이 지표',exact:true});
    await expect(modes.getByRole('button',{name:'수익률',exact:true})).toHaveAttribute('aria-pressed','true');
    await modes.getByRole('button',{name:'수익률',exact:true}).press('Enter');
    await expect(modes.getByRole('button',{name:'수익률',exact:true})).toHaveAttribute('aria-pressed','false');
    await modes.getByRole('button',{name:'수익률',exact:true}).press('Enter');
    await expect(modes.getByRole('button',{name:'평가액',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(modes.getByRole('button',{name:'수익률',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(dialog.locator('input[type=date]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(history).toBeFocused();
    await page.setViewportSize({width:320,height:780});
    await page.getByRole('button',{name:'자산 추이',exact:true}).click();
    await history.click();
    await expect.poll(() => panel.evaluate(node => {
      const {left,top,right,bottom}=node.getBoundingClientRect();
      return left>=4 && left<=14 && Math.abs(left-(innerWidth-right))<1 &&
        top>=10 && top<=40 && innerHeight-bottom>=4 && innerHeight-bottom<=14;
    })).toBe(true);
    await dialog.getByRole("button",{name:"종목 흐름 보기"}).click();
    await expect(dialog.getByRole("button",{name:"이전 화면"})).toBeFocused();
    await page.goBack();
    await expect(dialog.getByRole("button",{name:"종목 흐름 보기"})).toBeFocused();
    await expect(dialog.locator("input[type=date]")).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.keyboard.press('Escape');
    await expect(history).toBeFocused();
  });
  await check('beta-v28-partial-valuation-and-unavailable-return',async()=>{
    await page.setViewportSize({width:1440,height:900});
    const endpoint='**/beta/api/history/period-attribution?*';
    const mixed=async route=>{
      const query=new URL(route.request().url()).searchParams;
      const binding=route.request().headers()['x-cairn-display-binding'];
      await route.fulfill({headers:{'X-Cairn-Display-Binding':binding},json:{
        range:{start:query.get('start'),end:query.get('end')},currency:'KRW',basis:'mixed',points:[],gaps:[],
      }});
    };
    await page.route(endpoint,mixed);
    try {
      await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW&coverage=partial');
      await expect(page.locator('[data-beta-root]')).toHaveAttribute('data-beta-ready','true');
      const home=page.locator('[data-beta-card=history]');
      await expect(home.locator('[data-history-partial=off-scale]')).toHaveCount(1);
      await home.getByRole('button',{name:'추이 상세',exact:true}).click();
      const panel=page.getByRole('dialog');
      await panel.locator('input[type=date]').fill('2026-09-23');
      await expect(panel.locator('[data-history-plot] svg')).toHaveAttribute('aria-valuetext',/2026-09-23 .*일부 평가 소계/);
      await page.keyboard.press('Escape');
      await expect(home.getByRole('button',{name:'수익률',exact:true})).toHaveAttribute('aria-pressed','true');
      await expect(home.locator('[data-history-series=value]')).toHaveCount(1);
      await expect(home.getByText('평가 기준이 다른 계좌를 함께 보고 있어요.')).toBeVisible();
      await home.getByRole('button',{name:'평가액',exact:true}).click();
      await expect(home.locator('[data-history-series]')).toHaveCount(0);
      const scopeTrigger=page.getByRole('button',{name:/KRW 조회 범위$/});
      await scopeTrigger.click();
      await expect(page.getByRole('dialog',{name:'조회 범위',exact:true})).toBeVisible();
      await page.keyboard.press('Escape');
      // Let the history traversal finish before the next case navigates.
      await expect(panel).toHaveCount(0);
      await expect(scopeTrigger).toBeFocused();
    } finally {
      await page.unroute(endpoint,mixed);
    }
  });
  await check('beta-composition-motion-keyboard',async()=>{
    await page.setViewportSize({width:1440,height:900});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.goto(url+'/qa-beta-visual?mode=domain&scope=all&currency=KRW');
    await expect(page.locator('[data-beta-root]')).toHaveAttribute('data-beta-ready','true');
    const trigger=page.getByRole('button',{name:'현재 평가액',exact:true});
    await trigger.click();
    const bar=page.getByRole('dialog').locator('[data-composition-bar]');
    const segment=bar.getByRole('button',{name:/KODEX 200/});await segment.hover();
    await expect(segment).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, -4)');
    await page.mouse.move(0,0);await segment.focus();await page.keyboard.press('Enter');
    await expect(segment).toHaveAttribute('aria-pressed','true');
    await expect(bar.getByRole('tooltip')).toContainText('KODEX 200');
    await page.keyboard.press('Escape');
    // Closing consumes a history entry. Finish that traversal before the next case navigates.
    await expect(page.getByRole('dialog',{includeHidden:true})).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

async function checkWeeklyMovement(page, panel, dialog) {
  const cells=panel.locator('[data-heatmap-cell]');
  const cell=(row,day)=>panel.locator(`[data-row-index="${row}"][data-cell-index="${day}"]`);
  const selection=panel.locator('[aria-live="polite"]');
  const tabs=dialog.getByRole('tablist');
  const scroller=dialog.locator('[data-beta-panel-scroll]');
  await expect(cells).toHaveCount(56);
  const first=cell(0,0);
  await expect(first).toHaveAttribute('aria-label',/2026-09-27/);
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await expect(selection).toContainText('2026-09-27');
  await expect(selection.locator('strong')).toHaveText('−0.01% 미만');
  const top=await first.evaluate(el=>el.offsetTop);
  await first.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(cell(0,2)).toBeFocused();
  await expect(cell(0,2)).toHaveAttribute('aria-pressed','true');
  await expect(selection).toContainText('2026-09-29');
  await expect(selection.locator('strong')).toHaveText('+0.01%');
  assert.equal(await first.evaluate(el=>el.offsetTop),top);
  await panel.getByRole('button',{name:'14일',exact:true}).click();
  await expect(cells).toHaveCount(112);
  await expect(panel.locator('.week40')).toHaveCount(2);
  assert.ok(await scroller.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth<=el.clientWidth+1));
  // The account caption scrolls away before tabs stick to the viewport edge.
  const close=dialog.getByRole('button',{name:'홈으로 돌아가기',exact:true});
  const headerTop=(await close.boundingBox()).y;
  await cell(7,13).scrollIntoViewIfNeeded();
  await expect(cell(7,13)).toBeInViewport();
  assert.ok(Math.abs((await close.boundingBox()).y-headerTop)<1);
  assert.ok(Math.abs((await tabs.boundingBox()).y-(await scroller.boundingBox()).y)<1);
  await expect(tabs).toBeInViewport({ratio:1});
  await tabs.getByRole('tab',{name:'종목별',exact:true}).click();
  await tabs.getByRole('tab',{name:'최근 흐름',exact:true}).click();
  await expect(selection).toContainText('2026-09-29');
  await expect(panel.getByRole('button',{name:'14일',exact:true})).toHaveAttribute('aria-pressed','true');
  await cell(0,6).press('ArrowRight');
  await expect(cell(0,7)).toBeFocused();
  await cell(1,0).click();
  await expect(selection).toContainText(/QQQ.*2026-09-20/);
  await panel.getByRole('button',{name:'7일',exact:true}).click();
  await expect(cells).toHaveCount(56);
  await expect(cell(1,0)).toHaveAttribute('aria-pressed','true');
  await expect(selection).toContainText(/QQQ.*2026-09-27/);
}
