import "server-only";
import { loadDailyValuationFx } from "./daily-valuation-fx";
import { sqlClient } from "@/db/client";
import { getTenantSqlClient } from "@/db/tenant-client";
import { readNativeLedger,readNativeSnapshotObservations } from "./native-portfolio-ledger";
import { buildNativeCutoffEvidence } from "@/lib/snapshots/native-cutoff-evidence";
import { buildCycleForSnapshotDate, shiftDate } from "@/lib/snapshots/market-calendar";
import type { TenantContext } from "@/lib/session-resolver-contract";
import type { TrackedNativePosition, TrackedPortfolioEvidence } from "@/lib/currency-tracked-portfolio";
import type { FxEvidence } from "@/lib/currency-valuation";
import { getTwelveDataServerConfig, resolveTwelveDataTarget, readTwelveDataEvidence, readTwelveDataSplitRisk } from "@/lib/market-data/twelve-data-service";
import { Decimal } from "@/lib/money";
import { mapWithConcurrency } from "@/lib/async/map-with-concurrency";
import { readSnapshotCutoffObservations } from "./snapshot-cutoff-observations";
import { closeCalendarReferenceDateForAsset } from "@/lib/snapshots/market-calendar";
import { isNativeCutoffObservation, hasConflictingLatestSnapshotPrices } from "@/lib/snapshots/cutoff-valuation";

type CutoffAssetRow = {
  id: string; name: string; ticker: string | null; market: string; currency: "KRW" | "USD";
  quantity: string; price: string | null; source: string | null; observedAt: string | null;
  fetchedAt: string | null; status: string | null; quoteType: string | null;
};

/** Read stored, admitted observations only, including now-archived holdings.
 * No provider call and no timestamp reconstructed from a bare price date. */
export async function readNativeCutoffEvidence(tenant: TenantContext, accountId: string, snapshotDate: string, capturedAt: string) {
  const range = { snapshotFrom: shiftDate(snapshotDate, -10), snapshotTo: snapshotDate };
  const [ledger,observations]=await Promise.all([readNativeLedger(tenant,accountId,range),readNativeSnapshotObservations(tenant,accountId,range)]);
  if (!ledger.accounts.length || ledger.accounts.length !== 1 || ledger.accounts[0].id !== accountId) return null;
  const at = buildCycleForSnapshotDate(snapshotDate, new Date(capturedAt)).cycleEndAt.toISOString();
  const [[, assetRows], fixing, retained] = await Promise.all([
    getTenantSqlClient().transaction(tx => [
      tx.query("select set_config('app.current_user_id',$1,true)", [tenant.ownerUserId]),
      tx.query(`select id,name,ticker,market,currency,quantity::text,current_price::text as price,price_source as source,
        price_as_of::text as "observedAt",price_fetched_at::text as "fetchedAt",price_status as status,price_quote_type as "quoteType"
        from assets where canonical_owner_user_id=$1::uuid and account_id=$2::uuid and asset_type in ('stock','etf') limit 201`, [tenant.ownerUserId, accountId]),
    ], { isolationLevel: "RepeatableRead", readOnly: true }),
    loadDailyValuationFx(snapshotDate),
    readSnapshotCutoffObservations(snapshotDate),
  ]);
  const assets = assetRows as CutoffAssetRow[];
  if (assets.length > 200) return null;
  const cachedQuotes = assets.length ? await sqlClient.query(`select distinct on(upper(q.ticker),q.market,q.currency) q.ticker,q.market,q.currency,q.price::text,q.source,q.price_as_of::text as "observedAt",q.fetched_at::text as "fetchedAt",q.status,q.quote_type as "quoteType"
    from live_price_quotes q join jsonb_to_recordset($1::jsonb) as a(ticker text,market text,currency text)
      on upper(q.ticker)=upper(a.ticker) and q.market=a.market and q.currency=a.currency
    where q.provider='kis' and q.source like 'kis%' and q.status='ok' and q.quote_type in ('live','realtime','delayed','close')
      and q.price_as_of<=$2::timestamptz and q.price_as_of<=q.fetched_at and q.fetched_at<=$2::timestamptz
    order by upper(q.ticker),q.market,q.currency,q.price_as_of desc`, [JSON.stringify(assets.map(row => ({ ticker: row.ticker, market: row.market, currency: row.currency }))), at]) : [];
  const closes = assets.length ? await sqlClient.query(`select q.ticker,q.market,q.currency,q.close_price::text as price,q.source,q.date::text as "referenceDate",q.fetched_at::text as "fetchedAt"
    from asset_price_snapshots q join jsonb_to_recordset($1::jsonb) as a(ticker text,market text,currency text,"expectedDate" date)
      on upper(q.ticker)=upper(a.ticker) and q.market=a.market and q.currency=a.currency and q.date=a."expectedDate"
    where not q.is_sample and q.close_price>0 and q.fetched_at<=$2::timestamptz
      and q.provider_symbol=q.ticker and (
        (q.market='us' and q.currency='USD' and q.provider_exchange in ('NAS','NYS','AMS')
          and q.source in ('kis_overseas_dailyprice:'||q.provider_exchange,'kis_overseas_dailyprice:'||q.provider_exchange||':raw_v2'))
        or (q.market='korea' and q.currency='KRW' and q.provider_exchange='KRX'
          and q.source in ('kis_domestic_itemchartprice','kis_domestic_itemchartprice:raw_v2'))
      )`, [JSON.stringify(assets.filter(row=>['us','korea'].includes(row.market)).map(({ ticker, market, currency })=>({
        ticker, market, currency, expectedDate: closeCalendarReferenceDateForAsset({ market, currency }, snapshotDate),
      }))), capturedAt]) : [];
  const quotes = [...cachedQuotes,...retained.quotes.map(row=>({...row,observedAt:row.priceAsOf}))];
  const positions: TrackedNativePosition[] = assets.map(asset => {
    const same = (row: {ticker?: unknown;market?:unknown;currency?:unknown}) => typeof row.ticker==='string' && row.ticker.toUpperCase()===asset.ticker?.toUpperCase() && row.market===asset.market && row.currency===asset.currency;
    const candidates = [...quotes.filter(same),asset].flatMap(row=> row.source?.startsWith('kis') && row.status==='ok' && ['live','realtime','delayed','close'].includes(row.quoteType) && ['USD','KRW'].includes(row.currency) && row.observedAt && row.fetchedAt ? [{
      quantity:asset.quantity,price:String(row.price),currency:row.currency as 'USD'|'KRW',at,
      priceObservedAt:new Date(row.observedAt).toISOString(),priceFetchedAt:new Date(row.fetchedAt).toISOString(),
      source:row.source,basis:'raw' as const,priceKind:row.quoteType as 'live'|'close',timestampBasis:'collection' as const,
    }] : []);
    candidates.sort((a,b)=>Number(a.priceKind==='close')-Number(b.priceKind==='close')||Date.parse(b.priceObservedAt)-Date.parse(a.priceObservedAt));
    const eligible = candidates.filter(observation=>isNativeCutoffObservation({instrument:asset,observation,snapshotDate,cycleEndAt:new Date(at),capturedAt:new Date(capturedAt)}));
    const conflict = hasConflictingLatestSnapshotPrices(eligible.map(row=>({price:row.price,referenceAt:row.priceObservedAt})));
    const live = conflict ? null : eligible[0];
    const close = closes.filter(same).sort((a,b)=>Date.parse(b.fetchedAt)-Date.parse(a.fetchedAt))[0];
    return {id:asset.id,name:asset.name,ticker:asset.ticker,market:asset.market,accountId,ownerId:tenant.ownerUserId,
      ...(conflict && !close ? {evidenceReason:"price_observation_conflict" as const} : {}),
      observation: live ?? (close ? {quantity:asset.quantity,price:String(close.price),currency:asset.currency,at,priceFetchedAt:new Date(close.fetchedAt).toISOString(),priceKind:'close' as const,priceReferenceDate:close.referenceDate,timestampBasis:'daily_close' as const,source:close.source,basis:'raw' as const} : null)};
  });
  const base: TrackedPortfolioEvidence = { ownerId: tenant.ownerUserId, reporting: "USD", asOf: capturedAt, current: { at, source: "stored_kis_evidence", scopeComplete: false, positions }, history: [], trades: null,
    fx: fixing ? [{
      base: "USD", quote: "KRW", rate: fixing.rate, kind: "daily_reference", source: fixing.source,
      observedAt: fixing.fetchedAt.toISOString(), fetchedAt: fixing.fetchedAt.toISOString(),
      fixing: { id: fixing.id, serviceDate: fixing.serviceDate, referenceDate: fixing.referenceDate,
        cutoffAt: fixing.cutoffAt.toISOString(), evidenceKind: fixing.evidenceKind, policy: fixing.policy },
    } satisfies FxEvidence] : [], maxFxAgeMs: 3 * 86400000, maxPriceAgeMs: 10 * 86400000 };
  const config = getTwelveDataServerConfig();
  if (config?.provider.audience === "member_display") {
    await mapWithConcurrency(positions, 2, async position => {
      const asset = ledger.accounts[0].assets.find(asset => asset.id === position.id);
      if (!asset) return;
      const resolved = resolveTwelveDataTarget(asset, config);
      if (resolved.status !== "resolved") return;
      const cached = await readTwelveDataEvidence({ kind: "live", target: resolved.target, asOf: at, knownAt: at, freshnessBasis: "cutoff" }, config).catch(() => null);
      const price = cached?.status === "admitted" ? cached.prices.at(-1) : null;
      if (price?.observedAt && price.instrumentKey === resolved.target.key && price.currency === asset.currency && price.source === "twelve_data") position.observation = { quantity: asset.quantity, price: price.value, currency: price.currency, at, priceObservedAt: price.observedAt, priceFetchedAt: price.fetchedAt, source: `twelve_data:${price.instrumentKey}`, basis: "raw" };
      const reject = (reason: NonNullable<TrackedNativePosition["evidenceReason"]>) => { position.observation = null; position.evidenceReason = reason; };
      if (!position.observation?.priceObservedAt) { reject("corporate_action_price_pending"); return; }
      const events = ledger.entries.filter(entry => entry.accountId === accountId && Date.parse(entry.data.event.at) < Date.parse(at));
      const acquired = events.find(entry => entry.data.event.type === "opening" ? entry.data.state.positions.some(row => row.assetId === asset.id) : entry.data.event.type === "buy" && entry.data.event.assetId === asset.id)?.data.event.at;
      if (!acquired) { reject("corporate_actions_pending"); return; }
      const startDate = new Date(Date.parse(`${exchangeDate(acquired)}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
      const endDate = exchangeDate(position.observation.priceObservedAt);
      if (endDate < exchangeDate(at)) {
        const followingDate = new Date(Date.parse(`${endDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
        const later = await readTwelveDataSplitRisk({ target: resolved.target, startDate: followingDate, endDate: exchangeDate(at), asOf: at }, config).catch(() => null);
        if (later?.actions.length || later?.status === "conflict") { reject("corporate_action_price_pending"); return; }
      }
      if (startDate <= endDate) {
        const risk = await readTwelveDataSplitRisk({ target: resolved.target, startDate, endDate, asOf: at }, config).catch(() => null);
        const splits = events.flatMap(entry => entry.data.event.type === "split" && entry.data.event.assetId === asset.id ? [entry.data.event] : []);
        if (risk?.status !== "admitted" || risk.actions.some(action => {
          const matches = splits.filter(split => exchangeDate(split.at) === action.date);
          return matches.length !== 1 || !action.fromFactor || !action.toFactor || Decimal.from(matches[0].ratio.n).mul(action.toFactor).compare(Decimal.from(matches[0].ratio.d).mul(action.fromFactor)) !== 0;
        }) || splits.some(split => exchangeDate(split.at) >= startDate && exchangeDate(split.at) <= endDate && !risk.actions.some(action => action.date === exchangeDate(split.at)))) { reject("corporate_actions_pending"); return; }
      }
    });
  }
  return buildNativeCutoffEvidence(base, {...ledger,observations}, snapshotDate, capturedAt);
}

function exchangeDate(at: string) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at)); }
