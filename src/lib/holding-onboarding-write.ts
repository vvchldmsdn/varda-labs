import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, gte, lte, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { readSharedBackendRuntime } from "@/lib/shared-backend/runtime";
import { runPortfolioMutation } from "@/lib/portfolio-mutation-transaction";
import { isNativeLedgerGuardError, NATIVE_LEDGER_REQUIRED_MESSAGE } from "@/lib/native-ledger-compatibility";
import {
  accounts,
  assetPriceSnapshots,
  etfMasters,
  livePriceQuotes,
} from "@/db/schema";
import { resolveOnboardingInstrumentById } from "@/db/queries/onboarding-instrument-search";
import { resolveCurrentTenantContext } from "@/lib/auth/current-tenant-context";
import {
  HOLDING_ONBOARDING_POLICY,
  DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME,
  parseHoldingOnboardingInput,
  type HoldingOnboardingActionState,
  type HoldingOnboardingInput,
} from "@/lib/holding-onboarding";
import {
  assertActiveTenantWriteAllowed,
  prepareTenantWriteContext,
} from "@/lib/tenant-write-context";
import { closeCalendarReferenceDateForAsset, resolveSnapshotCycle } from "@/lib/snapshots/market-calendar";
import { TENANT_LIVE_PRICE_SYNC_POLICY } from "@/lib/market-data/tenant-live-price-sync-policy";
import { enqueueMarketCollection } from "@/lib/market-data/collection-queue";
import { scheduleMarketCollection } from "@/lib/market-data/collection-worker";
import { getKisProviderPolicy } from "@/lib/market-data/providers/kis";

import { MAX_HOLDING_BATCH, validBalanceDate, type HoldingBatchState } from "./holding-batch";

type PriceEvidence = Readonly<{
  currentPrice: string;
  priceSource: string;
  priceFetchedAt: Date;
  priceAsOf: Date | null;
  priceQuoteType: string;
}>;

export async function writeSessionHoldingOnboarding(
  formData: FormData,
): Promise<HoldingOnboardingActionState> {
  const result = await writeSessionOpeningBatch([{key:"single",data:formData}], null);
  return result.results[0].result;
}

// Resolve evidence before taking the owner lock. One CTE inserts the entire
// submitted set, or none of it. Only an explicit dated balance can await a quote.
export async function writeSessionOpeningBatch(
  rows: { key: string; data: FormData }[], balanceDate: string | null,
): Promise<HoldingBatchState> {
  const keys = rows.map(r=>r.key);
  const fail = (result: HoldingOnboardingActionState): HoldingBatchState => ({
    status:"invalid",attemptedKeys:keys,results:keys.map(key=>({key,result})),
  });
  if(!rows.length || rows.length>MAX_HOLDING_BATCH || (balanceDate!==null && !validBalanceDate(balanceDate)))
    return fail(state("invalid","보유 기준일과 목록을 확인해 주세요."));
  if(!(await readSharedBackendRuntime()).mutations) return fail(state("unauthorized","현재 보유 등록이 비활성화되어 있어요."));
  const resolution = await resolveCurrentTenantContext();
  if (!resolution.ok) {
    return fail(state("unauthorized", "로그인과 사용자 연결을 확인해 주세요."));
  }
  const ownerUserId = resolution.tenantContext.ownerUserId;
  const items: {key:string;input:HoldingOnboardingInput;assetId:string;retryable:boolean}[] = [];
  for(const {key,data} of rows) {
    const parsed = parseHoldingOnboardingInput(data);
    if(!parsed.ok) return fail(state("invalid",parsed.message));
    const operationId = data.get("operationId");
    if ((balanceDate && operationId!==key) || (operationId!==null && (typeof operationId!=="string" || !operationId.trim() || operationId.length>60)))
      return fail(state("invalid","저장할 목록을 다시 확인해 주세요."));
    const input=parsed.input;
    if(items.some(i=>i.input.accountId!==input.accountId || i.input.portfolioGroupId!==input.portfolioGroupId ||
      i.input.newPortfolioGroupName!==input.newPortfolioGroupName || i.key===key ||
      (i.input.market===input.market && i.input.ticker===input.ticker)))
      return fail(state("invalid","같은 계좌와 그룹의 중복 없는 목록인지 확인해 주세요."));
    const hash = operationId===null ? null : createHash("sha256").update(ownerUserId+":holding-onboarding:"+operationId).digest("hex");
    const assetId = hash ? [hash.slice(0,8),hash.slice(8,12),"4"+hash.slice(13,16),"a"+hash.slice(17,20),hash.slice(20,32)].join("-") : randomUUID();
    items.push({key,input,assetId,retryable:operationId!==null});
  }
  const input = items[0].input;
  const complete = (first:boolean):HoldingBatchState=>({
    status:"complete",attemptedKeys:keys,results:items.map(({key,assetId},index)=>({key,result:{
      ...state("success","보유종목을 분석 범위에 추가했습니다.",assetId),
      ...(first && index===0 ? {firstHoldingCreated:true as const} : {}),
    }})),
  });
  async function replay() {
    if(!items[0].retryable)return null;
    const found = await runPortfolioMutation(ownerUserId, `
      select a.id, (a.account_id=$3::uuid and a.market=o.market and a.ticker=o.ticker
        and a.currency=o.currency and a.asset_type=o."assetType"
        and exists (
          select from holding_onboarding_evidence e
          join portfolio_group_asset_memberships m on m.asset_id=e.asset_id and m.canonical_owner_user_id=e.canonical_owner_user_id
          join portfolio_groups g on g.id=m.portfolio_group_id and g.canonical_owner_user_id=e.canonical_owner_user_id
          where e.asset_id=a.id and e.canonical_owner_user_id=$1::uuid and e.account_id=$3::uuid
            and e.balance_date is not distinct from $4::date and e.quantity=o.quantity
            and e.average_cost is not distinct from o."averageCost"
            and e.reported_return_pct is not distinct from o."reportedReturnPct"
            and ((o."currentPrice" is null and e.price_source<>'user_entered_onboarding')
              or (e.current_price=o."currentPrice" and e.price_source='user_entered_onboarding'))
            and (g.id=$5::uuid or ($5::uuid is null and lower(g.name)=lower(coalesce($6::varchar,'${DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME}'))))
        )) as matches
      from jsonb_to_recordset($2::jsonb) as o(id uuid,market text,ticker text,currency text,"assetType" text,
        quantity numeric,"averageCost" numeric,"reportedReturnPct" numeric,"currentPrice" numeric)
      join assets a on a.id=o.id and a.canonical_owner_user_id=$1::uuid
    `,[ownerUserId,JSON.stringify(items.map(item=>({...item.input,id:item.assetId}))),input.accountId,balanceDate,input.portfolioGroupId,input.newPortfolioGroupName]);
    if (!found.length) return null;
    if (found.length===items.length && found.every(row=>row.matches===true))return complete(false);
    return fail(state("conflict","이미 저장된 항목이 있어요. 보유 목록을 확인해 주세요."));
  }
  try {
    // Verify the destination before spending a shared provider request. The
    // transaction checks it again after market I/O to protect lifecycle races.
    const ownedAccounts = await db.select({ id: accounts.id, nativeState: accounts.nativeState }).from(accounts).where(
      and(eq(accounts.id, input.accountId), eq(accounts.canonicalOwnerUserId, ownerUserId), eq(accounts.isActive, true)),
    ).limit(1);
    if (ownedAccounts.length !== 1) return fail(state("conflict","보유 계좌를 다시 확인해 주세요."));
    const previous = await replay();
    if (previous) return previous;
    if (ownedAccounts[0].nativeState != null) return fail(state("conflict",NATIVE_LEDGER_REQUIRED_MESSAGE));

    const prepared = [];
    const missing: HoldingOnboardingInput[]=[];
    for(const item of items) {
      const row = item.input;
      const selected = row.instrumentId ? await resolveOnboardingInstrumentById(row.instrumentId) : null;
      if (row.instrumentId && (!selected || selected.ticker!==row.ticker || selected.market!==row.market ||
        selected.currency!==row.currency || selected.assetType!==row.assetType))
        return fail(state("invalid","검색 결과에서 종목을 다시 선택해 주세요."));
      let price:PriceEvidence|null;
      try { price = await resolvePriceEvidence(row,!!balanceDate); }
      catch(error) {
        if (!balanceDate || !(error instanceof OnboardingPriceUnavailableError) || row.reportedReturnPct!==null) throw error;
        price = null;
      }
      if (!price && !balanceDate) return fail(state("price_unavailable","현재 1주 가격을 확인해 주세요."));
      if(!price && getKisProviderPolicy().configured) missing.push(row);
      prepared.push({ ...row, id:item.assetId, name:selected?.name ?? await resolveAssetName(row),
        currentPrice:price?.currentPrice ?? null,priceSource:price?.priceSource ?? "pending_onboarding",
        priceFetchedAt:price?.priceFetchedAt ?? null,priceAsOf:price?.priceAsOf ?? null,priceQuoteType:price?.priceQuoteType ?? null });
    }
    const writeContext = prepareTenantWriteContext({
      mode: "active",
      source: "session",
      targetClassification: "user_owned",
      canonicalOwnerUserId: ownerUserId,
      canonicalOwnerStatus: "active",
      canonicalOwnerVerified: true,
    });
    assertActiveTenantWriteAllowed({
      context: writeContext,
      operation: "insert",
      referencedOwnerUserIds: [ownerUserId],
    });

    const recordedAt = new Date();
    // The owner lock is acquired before the transaction rechecks account/group
    // ownership and lifecycle. Price preparation above touches only shared market
    // evidence; it never mutates another user's holdings.
    const saved = await runPortfolioMutation(ownerUserId, ATOMIC_ONBOARDING_QUERY, [
      ownerUserId, JSON.stringify(prepared), input.accountId, input.portfolioGroupId,
      randomUUID(), input.newPortfolioGroupName, recordedAt.toISOString(),
      resolveSnapshotCycle(recordedAt).snapshotDate, HOLDING_ONBOARDING_POLICY.version, balanceDate,
    ]);
    if (Number(saved[0]?.native_account_count ?? 0)>0) return fail(state("conflict", NATIVE_LEDGER_REQUIRED_MESSAGE));
    if (Number(saved[0]?.saved_count ?? 0)!==items.length)
      return fail(state("conflict","계좌 또는 분석 범위가 바뀌었어요. 새로고침해 주세요."));
    if(missing.length) {
      // Quote collection is separate from the committed opening. Do not turn
      // an unavailable worker into an ambiguous holdings save.
      try{
        await enqueueMarketCollection(missing.map(row=>({kind:"live" as const,ticker:row.ticker,market:row.market,currency:row.currency})));
        scheduleMarketCollection();
      }catch{ /* the stored pending status remains visible and refreshable */ }
    }
    return complete(saved[0]?.first_holding_created===true);
  } catch(error) {
    if (isNativeLedgerGuardError(error)) return fail(state("conflict",NATIVE_LEDGER_REQUIRED_MESSAGE));
    if (error instanceof OnboardingPriceUnavailableError)
      return fail({status:"price_unavailable",message:error.message,...(error.retryAfterSeconds ? { retryAfterSeconds:error.retryAfterSeconds }:{})});
    if (isUniqueViolation(error)) {
      const previous = await replay().catch(()=>null);
      if(previous)return previous;
      const existing = await runPortfolioMutation(ownerUserId,`
        select id, archived_at is not null as archived from assets
        where canonical_owner_user_id=$1::uuid and account_id=$2::uuid
        and (lower(btrim(market)),upper(btrim(currency)),upper(btrim(ticker))) in
          (select market,currency,ticker from jsonb_to_recordset($3::jsonb) x(market text,currency text,ticker text))
        limit 1
      `,[ownerUserId,input.accountId,JSON.stringify(items.map(i=>i.input))]).catch(()=>[]);
      if(existing.length) return fail({status:"conflict",conflictReason:existing[0].archived===true?"archived_holding":"existing_holding",
        message:existing[0].archived===true?"종료된 기록이 있어요. 보유 관리에서 복원해 주세요.":"기존 종목과 겹쳐 저장하지 않았어요. 보유 관리에서 정정할 수 있어요."});
      return fail(state("conflict","같은 종목이나 분석 범위가 먼저 등록되었습니다. 화면을 새로고침해 주세요."));
    }
    const code = typeof error==="object" && error!==null && "code" in error ? String(error.code) : null;
    if (["23503","55P03","57014"].includes(code??"")) return fail(state("conflict","다른 변경이 먼저 반영되었습니다. 화면을 새로고침해 주세요."));
    return fail(state("error","보유종목을 저장하지 못했습니다. 잠시 후 다시 확인해 주세요."));
  }
}

async function resolveAssetName(input: HoldingOnboardingInput) {
  if (input.name) return input.name;
  if (input.assetType !== "etf") return input.ticker;

  const rows = await db
    .select({ name: etfMasters.name })
    .from(etfMasters)
    .where(
      and(
        eq(etfMasters.ticker, input.ticker),
        eq(etfMasters.market, input.market),
        eq(etfMasters.isActive, true),
        eq(etfMasters.isSample, false),
      ),
    )
    .limit(1);
  return rows[0]?.name.trim() || input.ticker;
}

async function resolvePriceEvidence(
  input: HoldingOnboardingInput, allowPending:boolean,
): Promise<PriceEvidence | null> {
  const now = new Date();
  if (input.currentPrice) {
    return Object.freeze({
      currentPrice: input.currentPrice,
      priceSource: "user_entered_onboarding",
      priceFetchedAt: now,
      priceAsOf: now,
      priceQuoteType: "manual",
    });
  }

  const cached = await readCurrentPriceEvidence(input, now);
  if (cached) return cached;
  if(allowPending && input.reportedReturnPct===null)return null;
  if (!getKisProviderPolicy().configured) {
    throw new OnboardingPriceUnavailableError("자동 가격 조회를 사용할 수 없습니다. 현재 1주 가격을 직접 입력해 주세요.");
  }

  await enqueueMarketCollection([{ kind: "live", ticker: input.ticker, market: input.market, currency: input.currency }]);
  scheduleMarketCollection();
  throw new OnboardingPriceUnavailableError("가격 확인 요청을 접수했습니다. 잠시 후 다시 저장하거나 현재 1좌 가격을 입력해 주세요.", 10);
}

async function readCurrentPriceEvidence(input: HoldingOnboardingInput, now: Date): Promise<PriceEvidence | null> {

  const liveRows = await db
    .select({
      price: livePriceQuotes.price,
      source: livePriceQuotes.source,
      quoteType: livePriceQuotes.quoteType,
      priceAsOf: livePriceQuotes.priceAsOf,
      fetchedAt: livePriceQuotes.fetchedAt,
    })
    .from(livePriceQuotes)
    .where(
      and(
        eq(livePriceQuotes.market, input.market),
        eq(livePriceQuotes.currency, input.currency),
        eq(livePriceQuotes.ticker, input.ticker),
        eq(livePriceQuotes.status, "ok"),
        sql`${livePriceQuotes.price} > 0`,
        gte(livePriceQuotes.fetchedAt, new Date(now.getTime() - TENANT_LIVE_PRICE_SYNC_POLICY.freshnessMilliseconds)),
        lte(livePriceQuotes.fetchedAt, new Date(now.getTime() + 60_000)),
      ),
    )
    .orderBy(desc(livePriceQuotes.fetchedAt))
    .limit(1);
  if (liveRows[0]) {
    return Object.freeze({
      currentPrice: liveRows[0].price,
      priceSource: liveRows[0].source,
      priceFetchedAt: liveRows[0].fetchedAt,
      priceAsOf: liveRows[0].priceAsOf,
      priceQuoteType: liveRows[0].quoteType,
    });
  }

  const closeRows = await db
    .select({
      price: assetPriceSnapshots.closePrice,
      priceDate: assetPriceSnapshots.priceDate,
      source: assetPriceSnapshots.source,
      fetchedAt: assetPriceSnapshots.fetchedAt,
    })
    .from(assetPriceSnapshots)
    .where(
      and(
        eq(assetPriceSnapshots.market, input.market),
        eq(assetPriceSnapshots.currency, input.currency),
        eq(assetPriceSnapshots.ticker, input.ticker),
        eq(assetPriceSnapshots.isSample, false),
        sql`${assetPriceSnapshots.closePrice} > 0`,
        gte(assetPriceSnapshots.priceDate, closeCalendarReferenceDateForAsset(input, resolveSnapshotCycle(now).snapshotDate)),
        lte(assetPriceSnapshots.priceDate, new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)),
      ),
    )
    .orderBy(
      desc(assetPriceSnapshots.priceDate),
      desc(assetPriceSnapshots.fetchedAt),
    )
    .limit(1);
  if (!closeRows[0]) return null;

  return Object.freeze({
    currentPrice: closeRows[0].price,
    priceSource: closeRows[0].source ?? "asset_price_snapshot",
    priceFetchedAt: closeRows[0].fetchedAt ?? now,
    priceAsOf: new Date(`${closeRows[0].priceDate}T00:00:00.000Z`),
    priceQuoteType: "close",
  });
}

class OnboardingPriceUnavailableError extends Error {
  constructor(message: string, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "OnboardingPriceUnavailableError";
  }
}

function isUniqueViolation(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function state(
  status: HoldingOnboardingActionState["status"],
  message: string,
  assetId?: string,
): HoldingOnboardingActionState {
  return Object.freeze({ status, message, ...(assetId ? { assetId } : {}) });
}

const ATOMIC_ONBOARDING_QUERY = `
with prior_holdings as materialized (
  -- The owner lock precedes this statement. Archived holdings count as prior use.
  select count(*) as count from assets where canonical_owner_user_id = $1::uuid
), owned_account as materialized (
  select id, code from accounts
  where id = $3::uuid and canonical_owner_user_id = $1::uuid and is_active = true
    and native_state is null
    -- Reject the entire batch before creating a group on pre-0077 databases.
    and (not exists (select 1 from jsonb_to_recordset($2::jsonb) as item(quantity numeric) where scale(item.quantity) > 6)
      or (select count(*) = 2 from pg_catalog.pg_attribute
          where attrelid in ('public.assets'::regclass, 'public.holding_onboarding_evidence'::regclass)
            and attname = 'quantity' and not attisdropped and format_type(atttypid, atttypmod) = 'numeric(22,8)'))
  for update
), existing_group as materialized (
  select id from portfolio_groups
  where canonical_owner_user_id = $1::uuid and archived_at is null
    and (id = $4::uuid or ($4::uuid is null and lower(name) = lower(coalesce($6::varchar, '${DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME}'))))
  for update
), created_group as (
  insert into portfolio_groups (id, canonical_owner_user_id, name, sort_order, created_at, updated_at)
  select $5::uuid, $1::uuid, coalesce($6::varchar, '${DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME}'),
    coalesce((select max(sort_order) from portfolio_groups where canonical_owner_user_id = $1::uuid), -1) + 1,
    $7::timestamptz, $7::timestamptz
  where $4::uuid is null
    and exists (select 1 from owned_account)
    and not exists (select 1 from portfolio_groups
      where canonical_owner_user_id = $1::uuid and archived_at is null and lower(name) = lower(coalesce($6::varchar, '${DEFAULT_HOLDING_PORTFOLIO_GROUP_NAME}')))
  returning id
), selected_group as materialized (
  select id from existing_group union all select id from created_group
), opening as materialized (
  select * from jsonb_to_recordset($2::jsonb) as o(id uuid,name varchar,ticker varchar,"assetType" varchar,
    market varchar,currency varchar,quantity numeric,"averageCost" numeric,"currentPrice" numeric,
    "priceSource" varchar,"priceFetchedAt" timestamptz,"priceAsOf" timestamptz,"priceQuoteType" varchar,"reportedReturnPct" numeric)
), inserted_asset as (
  insert into assets (
    id, canonical_owner_user_id, account_id, account, name, ticker, asset_type,
    market, currency, quantity, average_cost, current_price, price_source,
    price_fetched_at, price_as_of, price_quote_type, price_status, created_at, updated_at
  )
  select o.id,$1::uuid,account.id,account.code,o.name,o.ticker,o."assetType",o.market,o.currency,o.quantity,
    o."averageCost",o."currentPrice",o."priceSource",o."priceFetchedAt",o."priceAsOf",o."priceQuoteType",
    case when o."currentPrice" is null then 'pending' else 'ok' end,$7::timestamptz,$7::timestamptz
  from owned_account account cross join selected_group cross join opening o
  returning id
), inserted_evidence as (
  insert into holding_onboarding_evidence (
    id, canonical_owner_user_id, asset_id, account_id, quantity, average_cost,
    current_price, reported_return_pct, currency, price_source, price_as_of,
    policy_version, recorded_at, created_at, balance_date
  )
  select gen_random_uuid(),$1::uuid,asset.id,$3::uuid,o.quantity,o."averageCost",o."currentPrice",o."reportedReturnPct",
    o.currency,o."priceSource",o."priceAsOf",$9::varchar,$7::timestamptz,$7::timestamptz,$10::date
  from inserted_asset asset join opening o on asset.id=o.id
  returning asset_id
), inserted_membership as (
  insert into portfolio_group_asset_memberships (
    id, canonical_owner_user_id, portfolio_group_id, asset_id, valid_from, created_at
  )
  select gen_random_uuid(), $1::uuid, group_row.id, evidence.asset_id, least($8::date,$10::date), $7::timestamptz
  from inserted_evidence evidence cross join selected_group group_row
  returning asset_id
)
select count(*) as saved_count,
  (select count(*) from accounts where id=$3::uuid and canonical_owner_user_id=$1::uuid and native_state is not null) as native_account_count,
  (count(*) > 0 and (select count from prior_holdings) = 0) as first_holding_created
from inserted_membership
`;
