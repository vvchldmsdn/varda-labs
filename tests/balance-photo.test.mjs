import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceQuantity, parseBalancePhoto } from '../src/lib/balance-photo.ts';
import { parseHoldingOnboardingInput } from '../src/lib/holding-onboarding.ts';
const line = (text, x, y, w = 110, h = 25) => ({text, confidence:95, bbox:{x0:x,y0:y,x1:x+w,y1:y+h}});
test('recently viewed and suggested sections are excluded from the holdings column',()=>{
 const result=parseBalancePhoto([line('보유수량',800,300),line('VOO',60,440),line('0.896567',790,480),line('최근 조회 종목',60,600),line('AMZN',60,700),line('15',825,740,40)],1000,2000);
 assert.deepEqual(result.rows.map(row=>[row.label,row.quantity]),[['VOO','0.896567']]);
});
test('fractional quantity preserves up to eight decimals and rejects guessed numeric substitutions',()=>{
 assert.equal(balanceQuantity('1,234.010709주'),'1234.010709');
 assert.equal(balanceQuantity('0.12345678주'),'0.12345678');
 for(const value of ['1,23','0','-1','O.10709','1e4','3%','1.123456789','=1+2']) assert.equal(balanceQuantity(value),null);
});
test('holdings column chooses holdings below saleable and never valuation or cost',()=>{
 const result=parseBalancePhoto([line('보유 수량',800,300),line('VOO',60,440),line('1',825,420,40),line('6.525621',790,480),line('491,250',600,420),line('499,858',600,480)],1000,2000);
 assert.equal(result.state,'review'); assert.deepEqual(result.rows.map(r=>[r.label,r.quantity]),[['VOO','6.525621']]);
});
test('invalid holdings never fall back to the saleable cell above',()=>{
 for(const lower of ['0.123456789','0','O.12345678','???']){
  const result=parseBalancePhoto([line('보유 수량',800,300),line('VOO',60,440),line('0.12345678',825,420,40),line(lower,790,480)],1000,2000);
  assert.deepEqual(result.rows,[{label:'VOO',quantity:'',confidence:0}]);
 }
});
test('trade screenshots and unlabeled numeric columns cannot create holdings',()=>{
 assert.equal(parseBalancePhoto([line('주문 내역',0,0),line('체결 수량',0,100)],1000,2000).state,'not_balance');
 assert.equal(parseBalancePhoto([line('VOO',60,440),line('6',800,440)],1000,2000).state,'layout_unknown');
});
test('a missing row quantity never borrows the following holding quantity',()=>{
 const result=parseBalancePhoto([line('보유수량',800,300),line('VOO',60,440),line('VXUS',60,680),line('26',825,720,40)],1000,2000);
 assert.equal(result.rows[0].quantity,''); assert.equal(result.rows[1].quantity,'26');
});
test('overlapping rows stay separate for explicit duplicate review',()=>{
 const result=parseBalancePhoto([line('보유수량',800,300),line('VOO',60,440),line('6',825,480,40),line('VOO',60,680),line('6',825,720,40)],1000,2000);
 assert.equal(result.rows.length,2); assert.equal(result.rows[0].quantity,'6');
});
test('a reviewed photo quantity reaches onboarding without invented cost or valuation',()=>{
 const data=new FormData();
 for(const [key,value] of Object.entries({accountId:'11111111-1111-4111-8111-111111111111',market:'us',assetType:'etf',ticker:'VOO',name:'Vanguard S&P 500 ETF',quantity:balanceQuantity('6.525621주'),averageCost:'',currentPrice:''})) data.set(key,value);
 const result=parseHoldingOnboardingInput(data);
 assert.equal(result.ok,true);
 assert.equal(result.input.quantity,'6.525621');
 assert.equal(result.input.averageCost,null);
 assert.equal(result.input.currentPrice,null);
 assert.equal(result.input.reportedReturnPct,null);
 assert.equal(result.input.currency,'USD');
});
test('card holdings split valuation and exact share units; ambiguous units stay empty',()=>{
 const result=parseBalancePhoto([line('내 주식',10,20),line('마 이 크 로 소 프 트 15,123원',60,180),line('0.123456 주',60,230),
  line('TSMC 33,000원',60,300),line('2쥬',60,340),line('뱅가드 S&P 500 ETF 200 달러',60,400),line('2주',60,450),
  line('평균 매입단가 93.2달러',60,500),line('최근 조회 종목',60,570),line('TMDX',60,600),line('2주',60,620)],1000,2000);
 assert.deepEqual(result.rows.map(r=>[r.label,r.quantity,r.averageCost]),[['마 이 크 로 소 프 트','0.123456',undefined],['TSMC','',undefined],['뱅가드 S&P 500 ETF','2','93.2']]);
});
test('aliases suggest an issuer without confusing ordinary shares and the ADR',async()=>{
 const {exactPhotoInstrument,photoInstrumentHint}=await import('../src/lib/photo-instruments.ts');
 const tsm={id:'adr',name:'TSMC',ticker:'TSM',currency:'USD',market:'us'};
 assert.equal(exactPhotoInstrument('TSMC',[tsm]),'');
 assert.equal(photoInstrumentHint('TSMC').ticker,'TSM');
 assert.equal(exactPhotoInstrument('TSMC (ADR)',[tsm]),'adr');
 assert.equal(exactPhotoInstrument('마 이 크 로 소 프 트',[{...tsm,id:'ms',ticker:'MSFT',name:'MSFT'}]),'ms');
 assert.equal(exactPhotoInstrument('뱅가드 S&P 500',[{...tsm,id:'voo',ticker:'VOO',name:'VOO'}]),'');
});
