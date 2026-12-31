import "server-only";
import { historicalFxRatios } from "@/lib/cairn-v2/simulation-asset-comparison";
import {simulationHistoryCoverage} from "@/lib/shared-domain/simulation-verified-window";
import {SIMULATION_MARKET_PERIOD_POLICY, type SimulationMarketSteps} from "@/lib/shared-domain/simulation-research-horizon";
import {SIMULATION_MARKET_CALENDAR} from "@/lib/shared-domain/simulation-market-calendar";
import { and, asc, eq, gte, isNotNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { readSharedMarketHistory } from "./shared-market-history-cache";
import { fxRates } from "@/db/schema";
import { researchPriceSource, type ResearchPriceSource } from "./research-price-source";
import { planSimulationPeriodPreflightScan } from "@/lib/shared-domain/simulation-period-preflight-plan";
import { isRiskDate, shiftRiskDate } from "@/lib/portfolio-risk-calendar";
import type { SimulationResearchUniverseSelection } from "@/lib/simulation-research-universe-preflight";
import {
  buildPrivateOwnerRawHistory,
  resolveLatestCommonPrivateOwnerRawServiceDate,
  type PrivateOwnerRawHistoryInstrumentInput,
} from "@/lib/shared-domain/simulation-private-owner-raw-history";

// Limited read-port reuse of simulation-owner-private-history.ts from the preserved
// beta baseline. Session -> owned scope -> portfolio -> candidate selection must
// already be established by the server caller. These rows are shared instrument
// market evidence, never another owner's portfolio. This port does not resolve
// owners, broaden scope, fetch providers, backfill, register or save executions.
function selectedInstruments(selection: SimulationResearchUniverseSelection): PrivateOwnerRawHistoryInstrumentInput[] {
  return selection.status === "valid" ? selection.instruments.map(row => ({
    instrumentKey: row.instrumentKey, market: row.market, currency: row.currency,
    ticker: row.ticker, classification: row.classification, weightBps: row.weightBps,
  })) : [];
}
function modeledInstruments(instruments: readonly PrivateOwnerRawHistoryInstrumentInput[]) {
  return instruments.filter(row => row.weightBps > 0 && row.classification === "listed_instrument");
}
function identityPredicate(assetPriceSnapshots: ResearchPriceSource, instruments: readonly PrivateOwnerRawHistoryInstrumentInput[]) {
  // Exact market/currency/ticker tuples prevent a same-symbol foreign listing
  // from entering even the server-side source set. The model checks again.
  return or(...instruments.map(row => and(
    eq(sql<string>`lower(trim(${assetPriceSnapshots.market}))`, row.market.trim().toLowerCase()),
    eq(sql<string>`upper(trim(${assetPriceSnapshots.currency}))`, row.currency),
    eq(sql<string>`upper(trim(${assetPriceSnapshots.ticker}))`, row.ticker.trim().toUpperCase()),
  )));
}

export async function getLatestCommonTenantRawServiceDate({selection,serviceDate}: {
  selection: SimulationResearchUniverseSelection;
  serviceDate: string;
}): Promise<string | null> {
  const instruments = selectedInstruments(selection), modeled = modeledInstruments(instruments);
  if (!modeled.length || modeled.length > 64 || !isRiskDate(serviceDate)) return null;
  const lastSourceDate = shiftRiskDate(serviceDate, -1);
  const assetPriceSnapshots = await researchPriceSource();
  const normalizedMarket = sql<string>`lower(trim(${assetPriceSnapshots.market}))`;
  const normalizedCurrency = sql<string>`upper(trim(${assetPriceSnapshots.currency}))`;
  const normalizedTicker = sql<string>`upper(trim(${assetPriceSnapshots.ticker}))`;
  const [latestSourceRows, latestFxRows] = await Promise.all([
    db.select({
      market: normalizedMarket, currency: normalizedCurrency, ticker: normalizedTicker,
      latestSourceDate: sql<string | null>`max(${assetPriceSnapshots.priceDate}) filter (where
        ${assetPriceSnapshots.adjustedClosePrice} > 0
        and ${assetPriceSnapshots.adjustedCloseBasis}='provider_adjusted_close_v1'
        and ${assetPriceSnapshots.adjustedCloseProvider}='kis'
        and right(${assetPriceSnapshots.adjustedCloseSource},12)=':adjusted_v1'
        and ${assetPriceSnapshots.adjustedCloseFetchedAt} is not null
        and (lower(trim(${assetPriceSnapshots.market})) <> 'us' or
          ${assetPriceSnapshots.priceDate} < (${assetPriceSnapshots.adjustedCloseFetchedAt} at time zone 'America/New_York')::date))`,
      providerBindingCount: sql<number>`count(distinct (upper(trim(${assetPriceSnapshots.providerSymbol})) || '|' || upper(trim(${assetPriceSnapshots.providerExchange}))))`,
    }).from(assetPriceSnapshots).where(and(
      identityPredicate(assetPriceSnapshots, modeled), eq(assetPriceSnapshots.isSample, false),
      gte(assetPriceSnapshots.priceDate, SIMULATION_MARKET_CALENDAR.sourceDateFrom),
      lte(assetPriceSnapshots.priceDate, lastSourceDate),
      sql`${assetPriceSnapshots.closePrice} > 0`,
      sql`lower(trim(${assetPriceSnapshots.source})) ~ '^kis($|[_:])'`,
      sql`nullif(trim(${assetPriceSnapshots.providerSymbol}), '') is not null`,
      sql`nullif(trim(${assetPriceSnapshots.providerExchange}), '') is not null`,
      isNotNull(assetPriceSnapshots.fetchedAt),
    )).groupBy(normalizedMarket, normalizedCurrency, normalizedTicker),
    modeled.some(row => row.currency === "USD")
      ? db.select({ latestSourceDate: sql<string | null>`max(${fxRates.rateDate})` }).from(fxRates).where(and(
          eq(fxRates.isSample, false), eq(sql<string>`lower(trim(${fxRates.status}))`, "ok"), sql`${fxRates.usdKrw} > 0`,
          gte(fxRates.rateDate, SIMULATION_MARKET_CALENDAR.sourceDateFrom), lte(fxRates.rateDate, lastSourceDate),
        ))
      : Promise.resolve([{latestSourceDate: null}]),
  ]);
  return resolveLatestCommonPrivateOwnerRawServiceDate({
    instruments, latestSourceRows, latestFxSourceDate: latestFxRows[0]?.latestSourceDate ?? null,
  });
}

export type CloseEvidence = {
  revalidate?: (subset:SimulationResearchUniverseSelection)=>ReturnType<typeof buildPrivateOwnerRawHistory>;
  prices:readonly {market:string;currency:string;ticker:string;priceDate:string;closePrice:string|null;adjustedClosePrice:string|null}[];
  fx:readonly {rateDate:string;usdKrw:string|null}[];
};
// Keep approved public marks only for the lifetime of this replay. Re-apply
// each window's exact dates, universe and admission before forming its matrix.
type ReplayWindow={selection:SimulationResearchUniverseSelection;endServiceDate:string;returnStepCount:SimulationMarketSteps};
export type ReplayBatch={windows:ReplayWindow[];signal?:AbortSignal;read?:ReturnType<typeof readReplayRows>};
type Range={from:string;to:string;instrument:PrivateOwnerRawHistoryInstrumentInput};
async function readReplayRows({windows,signal}:Pick<ReplayBatch,"windows"|"signal">) {
  signal?.throwIfAborted();
  if(!windows.length||windows.length>16)throw new RangeError("invalid_replay_windows");
  const ranges:Range[]=[];
  for(const {selection,endServiceDate,returnStepCount} of windows){
    const candidates=modeledInstruments(selectedInstruments(selection));
    if(!candidates.length||candidates.length>64||!SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.includes(returnStepCount))continue;
    const {queryRange}=planSimulationPeriodPreflightScan({candidates,endServiceDate,returnStepCount});
    if(!queryRange||queryRange.sourceDateTo>SIMULATION_MARKET_CALENDAR.sourceDateTo||
       queryRange.sourceDateTo<SIMULATION_MARKET_CALENDAR.sourceDateFrom)continue;
    for(const instrument of candidates){
      const from=queryRange.sourceDateFrom<SIMULATION_MARKET_CALENDAR.sourceDateFrom
        ?SIMULATION_MARKET_CALENDAR.sourceDateFrom:queryRange.sourceDateFrom;
      ranges.push({instrument,from,to:queryRange.sourceDateTo});
    }
  }
  if(!ranges.length)throw new RangeError("empty_replay_windows");
  // Stable public query keys independent of holdings weights and account.
  ranges.sort((a,b)=>a.instrument.instrumentKey.localeCompare(b.instrument.instrumentKey)||a.from.localeCompare(b.from));
  const merged:Range[]=[];
  for(const r of ranges){
    const last=merged.at(-1);
    if(last && last.instrument.instrumentKey===r.instrument.instrumentKey && r.from<=shiftRiskDate(last.to,1)){
      if(last.to<r.to)last.to=r.to;
    }else merged.push(r);
  }
  const prices=await researchPriceSource();
  // Bound the size of individual public cache entries, including metadata.
  const chunks:Range[][]=[];
  let days=0;
  for(const range of merged){
    const span=(Date.parse(range.to)-Date.parse(range.from))/86400000+1;
    if(!chunks.length||days+span>3800||chunks.at(-1)!.length>=32){chunks.push([]);days=0;}
    chunks.at(-1)!.push(range);
    days+=span;
  }
  const fx=merged.filter(r=>r.instrument.currency==="USD");
  async function priceBatch(){
    const rows:Awaited<ReturnType<typeof priceQuery>>=[];
    for(let i=0;i<chunks.length;i+=2){
      signal?.throwIfAborted();
      const blocks=await Promise.all(chunks.slice(i,i+2).map(chunk=>{
        const condition=or(...chunk.map(({instrument,from,to})=>and(identityPredicate(prices,[instrument]),
          gte(prices.priceDate,from),lte(prices.priceDate,to))));
        return readSharedMarketHistory("instrument-price-history",priceQuery(prices,condition));
      }));
      for(const block of blocks)rows.push(...block);
    }
    return rows;
  }
  const [priceRows,fxRows]=await Promise.all([priceBatch(),fx.length
    ? readSharedMarketHistory("fx-history",fxQuery(fx.map(r=>r.from).sort()[0],fx.map(r=>r.to).sort().at(-1)!))
    : Promise.resolve([])]);
  return {priceRows,fxRows};
}

export async function getReadOnlyTenantRawHistory({selection, endServiceDate, returnStepCount = SIMULATION_MARKET_PERIOD_POLICY.defaultSteps, onCloses,replay}: {
  replay?:ReplayBatch;
  onCloses?: (evidence:CloseEvidence)=>void;
  selection: SimulationResearchUniverseSelection;
  endServiceDate: string;
  returnStepCount?: SimulationMarketSteps;
}) {
  const instruments = selectedInstruments(selection), modeled = modeledInstruments(instruments);
  if (!SIMULATION_MARKET_PERIOD_POLICY.allowedSteps.includes(returnStepCount) || modeled.length > 64) {
    throw new RangeError("invalid_simulation_market_scan");
  }
  const plan = planSimulationPeriodPreflightScan({
    candidates: modeled.map(row => ({market: row.market, currency: row.currency, ticker: row.ticker})),
    endServiceDate, returnStepCount,
  });
  // An explicit missing/invalid day never switches to latest or expands the scan.
  if (!modeled.length || !isRiskDate(endServiceDate) || plan.status !== "queryable" || !plan.queryRange ||
    plan.queryRange.sourceDateTo < SIMULATION_MARKET_CALENDAR.sourceDateFrom ||
    plan.queryRange.sourceDateTo > SIMULATION_MARKET_CALENDAR.sourceDateTo) {
    const result = buildPrivateOwnerRawHistory({requireAdjusted:true,requireExactFx:returnStepCount!==90,requestedEndServiceDate:endServiceDate,returnStepCount,instruments,priceRows:[],fxRows:[]});
    return {...result, calendar:"unavailable", common:null, verifiedEndServiceDate:null, fxRatios:undefined};
  }
  const {sourceDateTo} = plan.queryRange;
  const sourceDateFrom = plan.queryRange.sourceDateFrom < SIMULATION_MARKET_CALENDAR.sourceDateFrom
    ? SIMULATION_MARKET_CALENDAR.sourceDateFrom : plan.queryRange.sourceDateFrom;
  const {priceRows,fxRows}=await (async()=>{
    if(replay){
      const rows=await (replay.read??=readReplayRows(replay));
      replay.signal?.throwIfAborted();
      const keys=new Set(modeled.map(i=>i.instrumentKey));
      return {
        priceRows:rows.priceRows.filter(p=>p.priceDate>=sourceDateFrom && p.priceDate<=sourceDateTo &&
          keys.has([p.market,p.currency,p.ticker].join("|"))),
        fxRows:plan.requiresFx?rows.fxRows.filter(f=>f.rateDate>=sourceDateFrom&&f.rateDate<=sourceDateTo):[],
      };
    }
    const prices=await researchPriceSource();
    const [priceRows,fxRows]=await Promise.all([
      readSharedMarketHistory("instrument-price-history",priceQuery(prices,and(identityPredicate(prices,modeled),
        gte(prices.priceDate,sourceDateFrom),lte(prices.priceDate,sourceDateTo)))),
      plan.requiresFx ? readSharedMarketHistory("fx-history",fxQuery(sourceDateFrom,sourceDateTo)) : Promise.resolve([]),
    ]);
    return {priceRows,fxRows};
  })();
  const input={requireAdjusted:true,requireExactFx:returnStepCount!==90,sourceDateFrom,requestedEndServiceDate:endServiceDate,returnStepCount,instruments,priceRows,fxRows};
  const result=buildPrivateOwnerRawHistory(input);
  onCloses?.({prices:priceRows,fx:fxRows,revalidate:selection=>{
    const subset=selectedInstruments(selection);
    const keys=new Set(subset.map(i=>i.instrumentKey));
    return buildPrivateOwnerRawHistory({...input,instruments:subset,
      priceRows:priceRows.filter(p=>keys.has([p.market,p.currency,p.ticker].join("|")))});
  }});
  // Replays never suggest alternate windows or use the FX comparison chart.
  if(replay)return {...result,calendar:"not_requested",common:null,verifiedEndServiceDate:null,fxRatios:undefined};
  return {...result,...simulationHistoryCoverage(input,result),fxRatios:historicalFxRatios(result.matrix,fxRows)};
}

function priceQuery(assetPriceSnapshots:ResearchPriceSource,condition:ReturnType<typeof and>) {
  if(!condition)throw new RangeError("missing_price_predicate");
  return db.select({
      market: sql<string>`lower(trim(${assetPriceSnapshots.market}))`.as("market"),
      currency: sql<string>`upper(trim(${assetPriceSnapshots.currency}))`.as("currency"),
      ticker: sql<string>`upper(trim(${assetPriceSnapshots.ticker}))`.as("ticker"),
      priceDate: assetPriceSnapshots.priceDate, closePrice: assetPriceSnapshots.closePrice,
      adjustedClosePrice: assetPriceSnapshots.adjustedClosePrice,
      adjustedCloseBasis: assetPriceSnapshots.adjustedCloseBasis,
      adjustedCloseProvider: assetPriceSnapshots.adjustedCloseProvider,
      adjustedCloseSource: assetPriceSnapshots.adjustedCloseSource,
      adjustedCloseFetchedAt: sql<string | null>`${assetPriceSnapshots.adjustedCloseFetchedAt}::text`.as("adjusted_close_fetched_at"),
      source: assetPriceSnapshots.source, providerSymbol: assetPriceSnapshots.providerSymbol,
      providerExchange: assetPriceSnapshots.providerExchange, fetchedAt: sql<string | null>`${assetPriceSnapshots.fetchedAt}::text`.as("fetched_at"),
    }).from(assetPriceSnapshots).where(and(condition,eq(assetPriceSnapshots.isSample,false)))
    .orderBy(asc(assetPriceSnapshots.priceDate),asc(assetPriceSnapshots.market),asc(assetPriceSnapshots.currency),asc(assetPriceSnapshots.ticker));
}

function fxQuery(sourceDateFrom:string,sourceDateTo:string) {
  return db.select({
      rateDate: fxRates.rateDate, usdKrw: fxRates.usdKrw,
      status: sql<string>`lower(trim(${fxRates.status}))`.as("status"),
    }).from(fxRates).where(and(
      gte(fxRates.rateDate,sourceDateFrom),lte(fxRates.rateDate,sourceDateTo),
      eq(fxRates.isSample,false),eq(sql<string>`lower(trim(${fxRates.status}))`,"ok"),
    )).orderBy(asc(fxRates.rateDate));
}
