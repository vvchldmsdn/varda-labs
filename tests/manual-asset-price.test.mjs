import { currentManualGold } from "../src/lib/market-data/current-manual-gold.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

import {
  isKrxGoldManualAssetCandidate,
  isKrxGoldManualInstrumentCandidate,
  KRX_GOLD_MANUAL_ASSET_BINDING,
  MANUAL_ASSET_PRICE_POLICY,
  buildManualAssetPriceUpdate,
  parseManualAssetPriceInput,
} from "../src/lib/market-data/manual-asset-price.ts";

describe("manual asset price", () => {
  it("saves a microsecond-stamped holding but rejects a competing write in the same millisecond", async (t) => {
    const pg = new PGlite();
    t.after(() => pg.close());
    const ownerUserId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await pg.exec(`
      create table accounts(id uuid primary key, canonical_owner_user_id uuid, code text, is_active boolean);
      create table assets(id uuid primary key, account_id uuid, canonical_owner_user_id uuid,
        account text, name text, ticker text, asset_type text, market text, currency text,
        archived_at timestamptz, updated_at timestamptz, quantity numeric, current_price numeric,
        price_source text, price_fetched_at timestamptz, price_as_of timestamptz,
        price_status text, price_quote_type text, price_error text);
      insert into accounts values(gen_random_uuid(), '${ownerUserId}', 'brokerage', true);
      insert into assets select gen_random_uuid(),id,canonical_owner_user_id,code,
        '금현물',null,'commodity','korea','KRW',null,'2026-01-01 08:00:00.123456+09',3,100000
        from accounts;
    `);
    let competing = false;
    const sqlClient = {
      async transaction(build) {
        if (competing) await pg.exec(`update assets set updated_at = updated_at + interval '1 microsecond', current_price = 130000`);
        return pg.transaction(async (tx) => {
          const results = [];
          for (const { text, params } of build({ query: (text, params = []) => ({ text, params }) })) {
            results.push((await tx.query(text, params)).rows);
          }
          return results;
        });
      },
    };
    const [{ writeSessionManualKrxGoldPrice: save }] = await importWithPorts([
      "src/lib/market-data/manual-krx-gold-price-write.ts",
    ], {
      "@/db/client": { db: drizzle(pg), sqlClient },
      "@/lib/auth/current-tenant-context": {
        resolveCurrentTenantContext: async () => ({ ok: true, tenantContext: { ownerUserId } }),
      },
    });
    assert.equal((await save("120000")).status, "success");
    const read = async () => (await pg.query(`select current_price::int as price,
      (quantity * current_price)::int as value, price_source, price_as_of = updated_at as stamped from assets`)).rows[0];
    assert.deepEqual(await read(), { price: 120000, value: 360000, price_source: "manual_entry", stamped: true });
    competing = true;
    assert.equal((await save("140000")).status, "conflict");
    assert.equal((await read()).price, 130000);
  });

  it("records a forward-only manual valuation with explicit provenance", () => {
    const recordedAt = new Date("2026-07-19T02:03:04.000Z");
    const update = buildManualAssetPriceUpdate({
      currentPrice: "192000.0000",
      recordedAt,
    });

    assert.deepEqual(MANUAL_ASSET_PRICE_POLICY, {
      version: "manual_asset_price_v1",
      source: "manual_entry",
      quoteType: "manual_valuation",
      status: "stored_manual",
      carryPolicy: "retain_until_next_manual_update",
      historyPolicy: "forward_only_no_backcast",
    });
    assert.deepEqual(update, {
      currentPrice: "192000.0000",
      priceSource: "manual_entry",
      priceFetchedAt: null,
      priceAsOf: recordedAt,
      priceQuoteType: "manual_valuation",
      priceStatus: "stored_manual",
      priceError: null,
    });
    assert.notEqual(update.priceAsOf, recordedAt);
    assert.ok(Object.isFrozen(update));
  });

  it("rejects an invalid manual valuation timestamp", () => {
    assert.throws(
      () =>
        buildManualAssetPriceUpdate({
          currentPrice: "192000",
          recordedAt: new Date("invalid"),
        }),
      /recordedAt must be a valid Date/,
    );
  });

  it("validates a bounded KRW-per-gram input without accepting formatted text", () => {
    assert.deepEqual(parseManualAssetPriceInput("192000"), {
      ok: true,
      currentPrice: "192000",
    });
    assert.deepEqual(parseManualAssetPriceInput("192000.1250"), {
      ok: true,
      currentPrice: "192000.1250",
    });
    assert.deepEqual(parseManualAssetPriceInput("192,000"), {
      ok: false,
      reason: "invalid_price",
    });
    assert.deepEqual(parseManualAssetPriceInput("0"), {
      ok: false,
      reason: "price_out_of_range",
    });
    assert.deepEqual(parseManualAssetPriceInput("100000001"), {
      ok: false,
      reason: "price_out_of_range",
    });
  });

  it("binds the editor only to the reviewed KRX gold holding shape", () => {
    const candidate = {
      accountCode: "brokerage",
      name: "금현물",
      ticker: null,
      assetType: "commodity",
      market: "korea",
      currency: "KRW",
    };

    assert.equal(KRX_GOLD_MANUAL_ASSET_BINDING.quoteUnit, "KRW_PER_G");
    assert.equal(isKrxGoldManualAssetCandidate(candidate), true);
    assert.equal(
      isKrxGoldManualAssetCandidate({ ...candidate, accountCode: "isa" }),
      false,
    );
    assert.equal(
      isKrxGoldManualAssetCandidate({ ...candidate, ticker: "411060" }),
      false,
    );
    assert.equal(isKrxGoldManualInstrumentCandidate(candidate), true);
    assert.equal(
      isKrxGoldManualInstrumentCandidate({
        ...candidate,
        accountCode: "isa",
      }),
      true,
    );
    assert.equal(
      isKrxGoldManualInstrumentCandidate({
        ...candidate,
        name: "Fount",
        assetType: "managed_portfolio",
      }),
      false,
    );
  });

  it("uses a session-owned Server Action instead of the machine-admin API", () => {
    const actionSource = readFileSync(
      new URL("../src/app/portfolio/holdings/actions.ts", import.meta.url),
      "utf8",
    );
    const writerSource = readFileSync(
      new URL(
        "../src/lib/market-data/manual-krx-gold-price-write.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const formSource = readFileSync(
      new URL(
        "../src/components/manual-krx-gold-price-form.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const pageSource = readFileSync(
      new URL("../src/app/portfolio/holdings/page.tsx", import.meta.url),
      "utf8",
    );
    const listSource = readFileSync(
      new URL("../src/components/holdings-management-list.tsx", import.meta.url),
      "utf8",
    );

    assert.match(actionSource, /^"use server";/);
    assert.match(actionSource, /writeSessionManualKrxGoldPrice/);
    assert.match(actionSource, /revalidatePath/);
    assert.doesNotMatch(actionSource, /requireAdminJob|fetch\s*\(|\/api\//);
    assert.doesNotMatch(
      actionSource,
      /formData\.get\(["'](?:owner|assetId|accountId|canonicalOwner)/,
    );
    assert.match(writerSource, /^import "server-only";/);
    assert.match(writerSource, /resolveCurrentTenantContext\(\)/);
    assert.match(writerSource, /accounts\.canonicalOwnerUserId/);
    assert.match(writerSource, /assets\.canonicalOwnerUserId/);
    assert.match(writerSource, /prepareTenantWriteContext/);
    assert.match(writerSource, /assertActiveTenantWriteAllowed/);
    assert.match(writerSource, /buildManualAssetPriceUpdate/);
    assert.doesNotMatch(writerSource, /requireAdminJob|fetch\s*\(|\/api\//);
    assert.match(formSource, /^"use client";/);
    assert.match(formSource, /useActionState/);
    assert.doesNotMatch(formSource, /fetch\s*\(|\/api\//);
    assert.match(pageSource, /import \{ HoldingsManagementList \} from "@\/components\/holdings-management-list"/);
    assert.match(pageSource, /<HoldingsManagementList holdings=\{visibleHoldings\}/);
    assert.match(listSource, /isKrxGoldManualAssetCandidate\(holding\) \?[^\n]*<ManualKrxGoldPriceForm/);
    assert.doesNotMatch(listSource, /"use client"|fetch\s*\(|\/api\//);
  });

  it("keeps the current CRUD boundary admin-protected", () => {
    const routeSource = readFileSync(
      new URL("../src/app/api/entities/assets/[id]/route.ts", import.meta.url),
      "utf8",
    );

    assert.match(routeSource, /requireAdminJob\(request\)/);
    assert.match(routeSource, /buildManualAssetPriceUpdate/);
    assert.doesNotMatch(routeSource, /FSC_PUBLIC_DATA_SERVICE_KEY/);
  });
});

describe("current-only gold evidence", () => {
  const now = new Date("2026-10-04T00:00:00Z"), capturedAt = new Date("2026-10-03T01:00:00Z");
  const holding = { ...KRX_GOLD_MANUAL_ASSET_BINDING, account:"brokerage", id:"gold-1", accountId:"a", canonicalOwnerUserId:"u",
    quantity:"3",currentPrice:"1000.0000",fractionalKrwValue:null, priceAsOf:null,priceFetchedAt:null,priceQuoteType:null,priceSource:null,priceStatus:null };
  const record = {assetId:"gold-1",accountId:"a",canonicalOwnerUserId:"u",currency:"KRW",quantity:"3",currentPrice:"1000",marketValueKrw:"3000",
    source:"varda_manual_daily_snapshot",priceBasis:"manual_current",priceSource:"asset_current_price",isSample:false,capturedAt};
  it("uses the recorded manual valuation without manufacturing a market or receipt time", () => {
    const observation=currentManualGold(holding,[record],now);
    assert.equal(observation.source,"stored_manual_snapshot");
    assert.equal(observation.manualRecordedAt,capturedAt.toISOString());
    assert.equal(observation.priceObservedAt,undefined);
    assert.equal(observation.priceFetchedAt,undefined);
    assert.equal(currentManualGold({...holding,...buildManualAssetPriceUpdate({currentPrice:"1100",recordedAt:capturedAt})},[],now).source,"manual_entry");
  });
  it("requires one corroborating owned row with matching units, value and source", () => {
    for(const patch of [{assetId:"other"},{accountId:"b"},{canonicalOwnerUserId:"z"},{isSample:true},{currentPrice:"900"},{quantity:"4"},{marketValueKrw:null},{marketValueKrw:"2999"},{capturedAt:new Date("2027-01-01")},{priceBasis:"close"},{currency:"USD"}])
      assert.equal(currentManualGold(holding,[{...record,...patch}],now),null);
    assert.equal(currentManualGold(holding,[record,record],now),null);
    assert.equal(currentManualGold({...holding,ticker:"123456"},[record],now),null);
    assert.equal(currentManualGold({...holding,priceSource:"unknown"},[record],now),null);
  });
});
