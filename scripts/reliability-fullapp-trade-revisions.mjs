import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';

// Run on a separate holdings-only account, so prior cash and ordering cases cannot
// mask a revision error. Only the initial position and quote are seeded directly.
export async function runTradeRevisionCases({page, check, ledger, admin, setIdentity, url, owner, token}) {
  const account = randomUUID(), asset = randomUUID(), peer = randomUUID();
  const context = {ownerUserId:owner, role:'user'};
  const route = url + '/portfolio/ledger?' + new URLSearchParams({accountId:account,assetId:asset});
  const read = async () => {
    const result = await ledger.readNativeLedger(context, account, {includeSnapshots:false});
    const state = result.accounts[0].state;
    assert.equal(state.cashTracking, 'excluded');
    // Inserting a historical fill renumbers later rows without changing their facts.
    const trades = result.entries.map(row=>row.data.event).filter(row=>['buy','sell'].includes(row.type))
      .map(event=>({...event,sequence:undefined}));
    return {position:state.positions.find(row=>row.assetId===asset), trades};
  };
  const button = (scope,name) => scope.getByRole('button',{name,exact:true});
  const submit = async (target, expected=201) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname==='/api/portfolio/ledger'
        && r.request().method()==='POST' && !!r.request().postDataJSON()?.mutation),
      target.click(),
    ]);
    const {status,error} = await response.json();
    assert.equal(response.status(), expected, error);
    if (expected===201) assert.equal(status,'created');
    else assert.equal(error,'insufficient_quantity');
    return response.request().postDataJSON();
  };
  async function trade(action, day, quantity, price, expectedQuantity, orderAmountKrw) {
    await page.goto(route+'&action='+action);
    if (orderAmountKrw) {
      await button(page,'소수점').click();
      await page.locator('input[name="orderAmountKrw"]').fill(orderAmountKrw);
    }
    await page.getByLabel('체결 수량',{exact:true}).fill(quantity);
    await page.getByLabel('체결 단가 · KRW',{exact:true}).fill(price);
    await page.locator('input[name="tradeDate"]').fill(day);
    const request = await submit(button(page, action==='buy'?'매수 기록 저장':'매도 기록 저장'), expectedQuantity===null?400:201);
    if (expectedQuantity!==null) {
      await expect(page.getByText('기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.',{exact:true})).toBeVisible();
      assert.equal((await read()).position.quantity,expectedQuantity);
    }
    return request;
  }
  async function correct(day, change, expected=201) {
    await page.goto(route+'&action=buy');
    const row=page.getByRole('region',{name:'직접 기록한 거래'}).getByRole('listitem').filter({hasText:day});
    await row.getByRole('button',{name:change?/기록 수정$/:/기록 삭제$/}).click();
    const dialog=page.getByRole('dialog');
    if (change) {
      await change(dialog);
      await dialog.locator('input[name="notInOpening"]').check();
    }
    await dialog.getByLabel(change?'변경 이유':'삭제 이유',{exact:true}).fill('합성 원거래 대조');
    await button(dialog,change?'변경 내용 확인':'삭제할 거래 확인').click();
    await submit(button(dialog,change?'수정 저장':'삭제 확정'),expected);
    if (expected===201) await expect(dialog).toBeHidden();
  }
  async function verifyScreens(quantity,holdingValue,total,expectedMovedTrades) {
    await page.goto(url+'/?currency=KRW');
    await expect(page.getByText('₩'+total,{exact:true}).first()).toBeVisible();
    await expect(page.getByText('QA 정정 · '+quantity+'주',{exact:true})).toBeVisible();
    await page.goto(url+'/portfolio/holdings');
    await expect(page.getByText(quantity,{exact:true})).toBeVisible();
    await page.goto(url+'/portfolio/events');
    await expect(page.getByRole('row').filter({hasText:'0.01070901'})).toBeVisible();
    await expect(page.getByRole('row').filter({hasText:'2026-08-04'})).toHaveCount(expectedMovedTrades);
    await page.goto(url+'/history?currency=KRW');
    await expect(page.getByText('₩'+total,{exact:true}).first()).toBeVisible();
    await page.goto(url+'/investment-lab?view=weights');
    const lab=page.locator('[data-section="investment-lab-small-adjustment"]');
    await expect(lab).toContainText('계정 평가액 ₩'+total,{timeout:15000});
    const source=lab.getByLabel('줄일 보유자산',{exact:true});
    await source.selectOption({label:'900191 · QA 정정주식 · ₩'+holdingValue});
    await expect(lab).toContainText('이동 가능 상한 ₩'+holdingValue);
  }
  await check('fullapp-trades-buy-fractional-retry-partial-sale',async()=>{
    const client=await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("select set_config('app.trade_reliability_version','0059',true)");
      await client.query("insert into app_users(id,status,role) values($1,'active','user')",[owner]);
      await client.query("insert into auth_identities(app_user_id,provider,provider_subject) values($1::uuid,'neon_auth',$1::text)",[owner]);
      await client.query("insert into accounts(id,canonical_owner_user_id,code,name,account_type,currency) values($1,$2,'brokerage','QA 정정','brokerage','KRW')",[account,owner]);
      await client.query(`insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,category,quantity,current_price,price_source,price_status,price_quote_type,price_as_of,price_fetched_at)
        values($1,$2,$3,'brokerage','QA 정정주식','900191','korea','KRW','stock','국내주식',10,10000,'kis','ok','close',now()-interval '1 minute',now()-interval '1 minute')`,[asset,owner,account]);
      await client.query(`insert into assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,category,quantity,current_price,price_source,price_status,price_quote_type,price_as_of,price_fetched_at)
        values($1,$2,$3,'brokerage','QA 비교주식','900192','korea','KRW','stock','국내주식',1,20000,'kis','ok','close',now()-interval '1 minute',now()-interval '1 minute')`,[peer,owner,account]);
      await client.query('COMMIT');
    } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    const at='2026-08-01T00:00:00Z';
    const opening=await ledger.writeNativeMutation(context,{accountId:account,operationId:randomUUID(),expectedSequence:null,
      opening:{at,cashTracking:'excluded',positions:[{assetId:asset,quantity:'10',currency:'KRW',
        costLots:[{amount:'90000',currency:'KRW',at,source:'user_native_ledger',remaining:{n:'1',d:'1'}}]},
        {assetId:peer,quantity:'1',currency:'KRW',costLots:null}]}});
    assert.equal(opening.status,'created',opening.reason);
    await setIdentity(token);
    await page.context().addCookies([{name:'varda-locale',value:'ko',url}]);
    await page.setViewportSize({width:390,height:844});
    await trade('buy','2026-08-08','2','10000','12');
    const data=await trade('buy','2026-08-09','0.01070901','10000.123456','12.01070901','110');
    const before=await read();
    assert.deepEqual(before.trades[1].fractionalOrder,{amountKrw:'110'});
    assert.equal(before.trades[1].price,'10000.123456');
    assert.equal(before.trades[1].settlementStatus,'unconfirmed');
    const replay=await page.request.post(url+'/api/portfolio/ledger',{headers:{Origin:url},data});
    assert.equal(replay.status(),200);
    assert.equal((await replay.json()).status,'existing');
    assert.deepEqual(await read(),before);
    await trade('sell','2026-08-10','1','11000','11.01070901');
  });

  let later;
  await check('fullapp-trades-insert-correct-price-move-date-void',async()=>{
    later=await read();
    await trade('buy','2026-08-02','3','9900','14.01070901');
    const verify = async (date,price,cost) => {
      const {position,trades}=await read();
      assert.equal(position.quantity,'14.01070901');
      assert.equal(position.costLots,null,'Unconfirmed settlement must not become confirmed cash basis');
      await expect(page.locator('#native-records')).toContainText('매도분 취득원가 '+cost+' KRW');
      assert.equal(trades[0].dateEvidence.reportedDate,date);
      assert.equal(trades[0].price,price);
      assert.deepEqual(trades.slice(1),later.trades);
    };
    // (90,000 opening + 20,000 + 107.09142209153856 + 3 × price) / 15.01070901
    await verify('2026-08-02','9900','9,314');
    await correct('2026-08-02',dialog=>dialog.getByLabel('체결 단가 · KRW',{exact:true}).fill('10100'));
    await verify('2026-08-02','10100','9,354');
    await correct('2026-08-02',dialog=>dialog.locator('input[name="tradeDate"]').fill('2026-08-04'));
    await verify('2026-08-04','10100','9,354');
    await verifyScreens('14.01070901','140,107','160,107',1);
    await correct('2026-08-04',null);
    await expect(page.locator('#native-records')).toContainText('매도분 취득원가 9,167 KRW');
    assert.deepEqual(await read(),later);
  });
  await check('fullapp-trades-reload-session-return-and-cross-screen-values',async()=>{
    await setIdentity(null);
    await page.reload();
    await expect(page).toHaveURL(/\/auth\/sign-in/);
    await setIdentity(token);
    await verifyScreens('11.01070901','110,107','130,107',0);
    assert.deepEqual(await read(),later);
  });
  await check('fullapp-trades-reject-oversell-and-sell-all',async()=>{
    await trade('sell','2026-08-06','10.00000001','11000',null);
    await expect(page.getByText(/0\.00000001주가 부족해요/)).toBeVisible();
    assert.deepEqual(await read(),later);
    await trade('sell','2026-08-12','11.01070902','11000',null);
    await expect(page.getByText('보유 수량보다 많이 매도할 수 없어요.',{exact:true})).toBeVisible();
    assert.deepEqual(await read(),later);
    await trade('sell','2026-08-12','11.01070901','11000','0');
    await page.reload();
    const after=await read();
    assert.deepEqual(after.position.costLots,[]);
    assert.equal(after.trades.length,4);
  });
  await check('fullapp-trades-reject-correction-shortening-later-sale',async()=>{
    const before=await read();
    assert.equal(before.position.quantity,'0');
    assert.equal(before.trades[0].quantity,'2');
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/portfolio/ledger'
      && r.request().method()==='POST' && !!r.request().postDataJSON()?.mutation?.history?.replaces);
    await correct('2026-08-08',dialog=>dialog.getByLabel('체결 수량',{exact:true}).fill('1'),400);
    const {issue}=await (await response).json();
    assert.equal(issue.date,'2026-08-12');
    assert.equal(issue.type,'sell');
    assert.equal(issue.quantity,'11.01070901');
    assert.equal(issue.shortage,'1');
    const dialog=page.getByRole('dialog');
    await expect(dialog).toContainText(/2026-08-12.*1주가 부족해요.*저장하지 않았어요/);
    assert.deepEqual(await read(),before,'Reject the entire revision if it creates a later shortage');
    await dialog.getByRole('button',{name:'다시 입력',exact:true}).click();
    await dialog.getByRole('button',{name:'취소',exact:true}).click();
    await page.reload();
    await expect(page.locator('#native-records')).toContainText('11.01070901 주');
    assert.deepEqual(await read(),before);
  });
  await check('fullapp-execution-photo-local-ocr-review-and-record',async()=>{
    await page.goto(route+'&action=buy');
    await page.getByText('입력 방식 변경',{exact:true}).click();
    const photo=page.locator('[data-trade-photo-fill]');
    await expect(button(photo,'사진에서 입력')).toBeVisible();
    const png=await page.evaluate(async()=>{
      await document.fonts.ready;
      const canvas=document.createElement('canvas');
      canvas.width=1100; canvas.height=1100;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='white'; ctx.fillRect(0,0,1100,1100);
      ctx.fillStyle='black'; ctx.font='44px '+getComputedStyle(document.body).fontFamily;
      ctx.fillText('매수',70,120);
      ctx.fillText('QA STOCK',70,235);
      for (const [i,label,value] of [[0,'체결가격','10500'],[1,'체결수량','2'],[2,'체결일','2026.08.14']]) {
        ctx.fillText(label,70,450+i*170);
        ctx.fillText(value,640,450+i*170);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const before=await read();
    await photo.getByLabel('체결 내역 사진',{exact:true}).setInputFiles({
      name:'synthetic-execution.png',mimeType:'image/png',buffer:Buffer.from(png,'base64'),
    });
    await expect(photo.getByText('체결 내역을 확인해 주세요',{exact:true})).toBeVisible({timeout:90000});
    await expect(photo.getByLabel('체결 수량',{exact:true})).toHaveValue('2');
    await expect(photo.getByLabel('1주 체결 가격',{exact:true})).toHaveValue('10500');
    await photo.getByRole('combobox').filter({has:page.locator('option',{hasText:'900191'})}).selectOption(asset);
    await photo.getByRole('combobox').filter({has:page.locator('option',{hasText:'KRW'})}).selectOption('KRW');
    await photo.getByLabel('체결일',{exact:true}).fill('2026-08-14');
    await photo.getByRole('checkbox').check();
    await button(photo,'입력칸에 채우기').click();
    await expect(photo.getByRole('checkbox')).toHaveCount(0);
    await expect(page.locator('input[name="quantity"]')).toHaveValue('2');
    assert.deepEqual(await read(),before,'Applying OCR fields cannot save a trade');
    await submit(button(page,'매수 기록 저장'));
    await expect(page.getByText('기록했어요. 홈에서 변경된 보유 정보를 확인할 수 있어요.',{exact:true})).toBeVisible();
    const after=await read();
    assert.equal(after.position.quantity,'2');
    assert.equal(after.trades.length,5);
    assert.equal(after.trades.at(-1).price,'10500');
    assert.equal(after.trades.at(-1).dateEvidence.reportedDate,'2026-08-14');
    await page.reload();
    await expect(page.locator('#native-records')).toContainText('10,500 KRW');
    assert.deepEqual(await read(),after);
  });
}
