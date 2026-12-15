// Synthetic presentation evidence only. Never used by production queries.
export function betaVisualFixture(base, blank) {
  const rows = base.rows.map((row,index) => ({...row, market:index===2?'korea':'us', name:index===2?'KODEX 200':row.name, ticker:index===2?'069500':row.key, currency:'USD', quantity:0.896567, currentPrice:701.26}));
  const movements = rows.map((row,index) => {
    const changeKrw = index === 2 ? -4500 : 8000-index*750;
    const fxChangeKrw = index === 2 ? 0 : -1000;
    const previousValueKrw = row.valueKrw-changeKrw;
    return {key:row.key,name:row.name,ticker:row.ticker,account:'QA',accountLabel:'QA account',market:row.market,currency:index===2?'KRW':'USD',currentValueKrw:row.valueKrw,changeKrw,priceChangeKrw:changeKrw-fxChangeKrw,fxChangeKrw,returnPct:changeKrw/previousValueKrw*100,previousValueKrw,tradeFlowKrw:0,source:'daily_position_snapshot',identityStatus:'matched'};
  });
  const sum = key => movements.reduce((total,row) => total+row[key],0);
  const previousValueKrw = sum('previousValueKrw');
  const changeKrw = sum('changeKrw');
  const dates = Array.from({length:31},(_,index)=>new Date(Date.UTC(2026,8,3+index)).toISOString().slice(0,10));
  const heatmapRows = rows.map((row, index) => {
    let marketValueKrw = row.valueKrw;
    const cells = dates.map((date, day) => {
      const prior = marketValueKrw;
      const price = ((day + index) % 7 - 3) * 500;
      const fx = row.market === 'korea' ? 0 : (day % 3 - 1) * 100;
      marketValueKrw += price + fx;
      const missing = index === 0 && day === 2;
      const comparable = day > 0 && !missing && !(index === 0 && day === 3);
      return { date, marketValueKrw: missing ? null : marketValueKrw,
        changePct: comparable ? (price + fx) / prior * 100 : null,
        changeKrw: comparable ? price + fx : null,
        priceChangeKrw: comparable ? price : null, fxChangeKrw: comparable ? fx : null,
        basis: comparable ? 'unit_value' : 'missing' };
    });
    return { holdingId: row.key, name: row.name, ticker: row.ticker, market: row.market,
      account: 'QA', currentWeight: row.weightPct, cells };
  });
  const observedCellCount = heatmapRows.reduce((count, row) => count + row.cells.filter(cell => cell.changePct !== null).length, 0);
  const expectedCellCount = rows.length * dates.length;
  return {...base,rows,domain:{...blank.domain,state:'ready',valueState:'ready',historyState:'ready',movementState:'partial',knownSubtotalKrw:base.totalKrw,
    heatmap:{state:'partial',scopeKey:'all',currencyBasis:'KRW',currentDate:dates.at(-1),message:'합성 검증 자료',history:{dates,rows:heatmapRows,observedCellCount,expectedCellCount,coveragePct:observedCellCount/expectedCellCount*100}},
    historyDisplayCurrency:'KRW',comparisonDate:'2026-10-01',refreshedAt:'2026-10-03T02:00:00Z',
    scopes:[{key:'all',label:'QA portfolio',detail:'Synthetic presentation'}],
    moneyBasis:{structure:{usdKrwRate:1400,rateDate:null},dashboard:{usdKrwRate:1400,rateDate:'2026-10-02'}},
    currentHoldingMovement:{basis:'current_quantity_price_fx',changeKrw,priceChangeKrw:sum('priceChangeKrw'),fxChangeKrw:sum('fxChangeKrw'),returnPct:previousValueKrw>0?changeKrw/previousValueKrw*100:null,previousValueKrw,includedCount:rows.length,excludedCount:1,partial:true,valuationChangeKrw:null,quantityChangeKrw:null,rows:movements,
      exclusions:[{subject:'holding',reason:'missing_baseline_price',source:'daily_position_snapshot',holdingId:null,snapshotId:null,ticker:null,assetName:'QA 제외 종목',account:'QA',currency:'KRW',valueKrw:null}]},
    investmentReturn:{basis:'investment_assets_excluding_cash',currency:'KRW',costKrw:null,pnlKrw:null,returnPct:null,reason:'missing_cost_evidence',coverage:{confirmed:1,total:rows.length,knownCostKrw:1000000,knownPnlKrw:-10000,knownReturnPct:-1}},
  }};
}
export const returnVisualFixture = {
  stored:[{date:'2026-09-28',returnPct:3,segment:'stored'},{date:'2026-09-29',returnPct:4,segment:'stored'}],
  curve:{baseDate:'2026-09-30',endDate:'2026-10-04',currency:'KRW',revision:1,missingDays:1,points:[
    {date:'2026-09-30',valueKrw:1000,returnPct:0},
    {date:'2026-10-01',valueKrw:1100,returnPct:10},
    {date:'2026-10-02',valueKrw:null,returnPct:null},
    {date:'2026-10-03',valueKrw:1050,returnPct:5},
    {date:'2026-10-04',valueKrw:1080,returnPct:8},
  ]},
};
