import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect } from '@playwright/test';
import { resolveSnapshotCycle, buildCycleForSnapshotDate } from '../src/lib/snapshots/market-calendar.ts';
import { refreshProgress, refreshProgressState } from '../src/lib/market-data/quote-refresh-progress.ts';

/** Disposable PostgreSQL only. Keep the real authenticated API read receipt and
 * App Router rendering; model the provider's asynchronous queue with a response
 * override and explicit synthetic quote writes. Only explicit clicks create new collection demand. */
export async function runAutoRefreshUiCases({admin,browser,owner,identityToken,url,output,report}) {
  const account=randomUUID(),asset=randomUUID(),ticker='999997';
  const now=new Date(),{snapshotDate}=resolveSnapshotCycle(now),cycle=buildCycleForSnapshotDate(snapshotDate,now);
  const seed=await admin.connect();
  try {
    await seed.query("BEGIN");
    await seed.query("select set_config('app.trade_reliability_version','0059',true)");
    await seed.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
    await seed.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1::uuid,'neon_auth',$1::text)",[owner]);
    await seed.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'brokerage','Auto refresh QA','brokerage','KRW')",[account,owner]);
    await seed.query("insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price) values($1,$2,$3,'brokerage','Auto refresh holding',$4,'korea','KRW','stock',10,100)",[asset,owner,account,ticker]);
    await seed.query("insert into daily_position_snapshots(canonical_owner_user_id,account_id,account,asset_id,asset_name,ticker,asset_type,market,currency,snapshot_date,source,quantity,unit_price,market_value_krw,fx_rate,captured_at) values($1,$2,'brokerage',$3,'Auto refresh holding',$4,'stock','korea','KRW',$5,'varda_manual_daily_snapshot',10,100,1000,1,$6)",[owner,account,asset,ticker,snapshotDate,cycle.cycleEndAt]);
    await seed.query("COMMIT");
  } catch(error) { await seed.query("ROLLBACK"); throw error; } finally { seed.release(); }
  const quote=price=>admin.query("insert into live_price_quotes(ticker,market,currency,provider,source,quote_type,status,price,price_as_of,fetched_at) values($1,'korea','KRW','kis','kis','live','ok',$2,now(),now()) on conflict(market,ticker,provider) do update set price=excluded.price,price_as_of=excluded.price_as_of,fetched_at=excluded.fetched_at",[ticker,price]);
  for(const viewport of [{width:1440,height:900},{width:1366,height:768},{width:390,height:844}]) {
    for(const surface of ['home','today','beta']) {
      const context=await browser.newContext({viewport,timezoneId:'Asia/Seoul'});
      await context.route('**/*',route=>['localhost','127.0.0.1'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
      await context.addCookies([{name:'cairn_fullapp_identity',value:identityToken,url,httpOnly:true,sameSite:'Lax'},{name:'varda-locale',value:'ko',url}]);
      const page=await context.newPage(),requests=[];
      const result={name:`manual-refresh-${surface}-${viewport.width}`,status:'FAIL'};report.cases.push(result);
      try {
        let queueComplete=false,acceptedOperation;
        await quote(200);
        await page.clock.install({time:new Date()});
        await page.route('**/api/portfolio/live-prices/sync',async route=>{
          const response=await route.fetch(),body=await response.json();
          assert.equal(response.status(),200,'Actual authenticated read must succeed with fresh synthetic evidence');
          assert.match(body.readVersion,/^[a-f0-9]{64}$/);
          if(route.request().postDataJSON().reason==='manual')acceptedOperation=body.operation;
          else assert.deepEqual(route.request().postDataJSON().operation,acceptedOperation,'Polls retain the accepted owner and targets');
          requests.push({reason:route.request().postDataJSON().reason,readVersion:body.readVersion});
          // Keep item progress and the summary consistent. A queued summary
          // over an already-complete receipt is not a real server response.
          assert.ok(body.progress.items.length>0,'The real receipt must contain the owned synthetic holding');
          const progress=refreshProgress(body.progress.items.map((item,index)=>!queueComplete&&index===0?{...item,state:'running'}:item));
          const receipt=queueComplete?body:{...body,state:refreshProgressState(progress),progress,retryAfterSeconds:10,freshTargetCount:0};
          await route.fulfill({response,status:queueComplete?200:202,json:receipt});
        });
        const pathname=surface==='home'?'/':surface==='today'?'/today':'/beta';
        await page.goto(`${url}${pathname}?scope=account%3A${account}${surface==='beta'?'&mode=domain':''}`);
        const mobileBeta=surface==='beta' && viewport.width===390;
        const visible=()=>surface==='beta'?page.locator('[data-beta-card="value"]:visible'):page.locator('body');
        // App Router can retain a hidden copy while it swaps the streamed view.
        const movement=surface!=='beta'?page.locator('body'):page.locator(mobileBeta?'[data-mobile-daily]:visible':'[data-beta-card="today"]:visible');
        const expectPrice=async price=>{
          await expect(visible()).toContainText((surface==='today'?(price-100)*10:price*10).toLocaleString('en-US'),{timeout:30000});
          if(surface==='beta')await expect(movement).toContainText(((price-100)*10).toLocaleString('en-US'));
          const rate=`${(price-100).toFixed(2)}%`;
          if(mobileBeta){
            // v54 shows the aggregate return in the evidence sheet, separately from each holding's return.
            const headline=movement.getByRole('button');
            const panels=page.getByRole('dialog');
            const evidence=panels.getByRole('button',{name:/^거래 근거/});
            await headline.click();
            await evidence.click();
            await expect(panels.last().getByText('오늘 수익률',{exact:true}).locator('+ dd')).toContainText(rate);
            await page.keyboard.press('Escape');
            await expect(evidence).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(headline).toBeFocused();
          }else await expect(movement).toContainText(rate);
        };
        await expectPrice(200);
        if(surface==='beta') {
          // The initial value is server-rendered. Exercise a real control so
          // focus events are tested after client handlers have hydrated.
          const valueButton=mobileBeta?page.getByRole('button',{name:/^보유손익/}):visible().getByRole('button',{name:'현재 평가액',exact:true});
          await valueButton.click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toHaveCount(0);
        }
        // Another viewer/worker can update the shared quote. Returning to this
        // tab must validate access without replacing the displayed valuation.
        await quote(205);
        await page.clock.runFor(360000);
        const sessionCheck=surface==='beta'?page.waitForResponse(response=>new URL(response.url()).pathname==='/api/portfolio/read-session'):null;
        await page.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'));});
        if(sessionCheck)assert.equal((await sessionCheck).status(),200,'Focus must validate the real authenticated session');
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await expectPrice(200);
        assert.equal(requests.length,0,'No page-view, interval or focus quote collection');
        const refresh=page.getByRole('button',{name:/시세.*갱신|가격.*갱신|시세 새로고침|Refresh prices/}).first();
        await refresh.click();
        await expect.poll(()=>requests.length).toBeGreaterThan(0);
        await page.screenshot({path:path.join(output,`auto-${surface}-${viewport.width}-before.png`),fullPage:true});
        // First receipt always refreshes; second catches equal-count price changes.
        await quote(210);await page.clock.runFor(10000);await expectPrice(210);
        await quote(220);await page.clock.runFor(10000);await expectPrice(220);
        // Slow queues must survive the old 12-check cutoff. Keep the operation
        // active until a terminal receipt, then navigation/focus must stay idle.
        for(let tick=0;tick<10;tick++) {
          const before=requests.length;await page.clock.runFor(10000);
          await expect.poll(()=>requests.length).toBe(before+1);
        }
        await expect(refresh).toBeDisabled();
        const beforeCompletion=requests.length;
        queueComplete=true;
        await page.clock.runFor(10000);
        await expect.poll(()=>requests.length).toBe(beforeCompletion+1);
        await expect(refresh).toBeEnabled();
        const finished=requests.length;await page.clock.runFor(360000);assert.equal(requests.length,finished);
        await page.goto(`${url}/portfolio/structure?scope=account%3A${account}`);
        await page.waitForLoadState('networkidle');
        const onReturn=requests.length;await page.goBack();await expectPrice(220);
        // Each mounted refresh control verifies the saved owner and result.
        // Navigation must never admit new work or keep polling a final result.
        await page.waitForLoadState('networkidle');
        assert.ok(requests.length>onReturn,'Returning checks the saved operation');
        assert.ok(requests.slice(finished).every(request=>request.reason==='poll'));
        await expect(refresh).toBeEnabled();
        const afterRestore=requests.length;
        await page.clock.runFor(360000);assert.equal(requests.length,afterRestore);
        assert.equal(requests.filter(r=>r.reason==='manual').length,1);
        assert.equal(requests.some(r=>r.reason==='page_view'),false);
        await page.screenshot({path:path.join(output,`auto-${surface}-${viewport.width}-after.png`),fullPage:true});
        result.status='PASS';result.requests=requests.length;result.receipts=new Set(requests.map(r=>r.readVersion)).size;
      } catch(error) {
        await page.screenshot({path:path.join(output,`auto-${surface}-${viewport.width}-failure.png`),fullPage:true});
        throw error;
      } finally {await context.close();}
    }
  }
}
