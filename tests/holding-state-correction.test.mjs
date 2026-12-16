import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { importUiWithPorts } from "./helpers/import-ui-with-ports.mjs";

import {
  HOLDING_STATE_CORRECTION_POLICY,
  parseHoldingStateCorrectionInput,
} from "../src/lib/holding-state-correction.ts";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const UPDATED_AT = "2026-08-16T01:02:03.000Z";
const writerSource = source("../src/lib/holding-state-correction-write.ts");
const actionSource = source("../src/app/portfolio/holdings/actions.ts");
const componentSource = source(
  "../src/components/holding-state-correction-form.tsx",
);
const querySource = source("../src/db/queries/tenant-holdings.ts");
const schemaSource = source("../src/db/schema.ts");
const registrySource = source("../src/lib/tenant-writer-registry.ts");
const migrationSource = source("../drizzle/0027_easy_kulan_gath.sql");

describe("owner-scoped holding state correction", () => {
  it("allows a quantity-only correction while preserving cost and rejects explicit invalid costs", () => {
    const base = { assetId: ASSET_ID, expectedUpdatedAt: UPDATED_AT, quantity: "3" };
    for (const value of [undefined, "", "   "]) {
      const result = parseHoldingStateCorrectionInput(form({ ...base, ...(value === undefined ? {} : { averageCost: value }) }));
      assert.equal(result.ok, true);
      assert.equal(result.input.averageCost, null, "blank means preserve the saved cost, not clear or replace it with zero");
    }
    for (const averageCost of ["0", "-1", "1.00001", "unknown", "1e2"]) {
      assert.equal(parseHoldingStateCorrectionInput(form({ ...base, averageCost })).ok, false);
    }
  });

  it("lets a user submit quantity without a cost while retaining exact version evidence", async () => {
    const [component] = await importUiWithPorts(["src/components/holding-state-correction-form.tsx"], {
      "@/components/native-ledger-notice": { NativeLedgerNotice: () => null },
      "@/db/queries/native-account-management": { readNativeManagementAccounts: async () => [] },
      react: { useState: initial => [initial, () => {}], useActionState: (_action, state) => [state, () => {}, false], useRef: initial => ({ current: initial }), useCallback: callback => callback, useEffect: () => {} },
      "@/app/portfolio/holdings/actions": { correctHoldingState: () => {} },
      "@/components/i18n/management-text": { ManagementText: () => null, ManagementElement: () => null },
      "@/components/i18n/localized-text": { T: () => null },
    });
    const elements = tree => !tree || typeof tree !== "object" ? [] : Array.isArray(tree) ? tree.flatMap(elements) : [tree, ...elements(tree.props?.children)];
    for (const averageCost of [null, "100.0000"]) {
      const nodes = elements(component.HoldingStateCorrectionForm({ holdingId: ASSET_ID, updatedAt: UPDATED_AT, quantity: "3", averageCost, currency: "KRW" }));
      const cost = nodes.find(node => node.props?.name === "averageCost");
      assert.equal(Boolean(cost.props.required), false);
      assert.equal(cost.props.value, averageCost ?? "");
      assert.equal(nodes.find(node => node.props?.name === "quantity").props.required, true);
      assert.equal(nodes.find(node => node.props?.name === "expectedUpdatedAt").props.value, UPDATED_AT);
    }
  });

  it("parses only positive, bounded quantity and average-cost corrections", () => {
    const parsed = parseHoldingStateCorrectionInput(
      form({
        assetId: ASSET_ID,
        expectedUpdatedAt: UPDATED_AT,
        quantity: "47.125",
        averageCost: "90123.4500",
        reason: "  최초   수량 오기  ",
      }),
    );

    assert.deepEqual(parsed, {
      ok: true,
      input: {
        assetId: ASSET_ID,
        expectedUpdatedAt: UPDATED_AT,
        quantity: "47.125",
        averageCost: "90123.4500",
        reason: "최초 수량 오기",
      },
    });
    assert.equal(HOLDING_STATE_CORRECTION_POLICY.semantics, "current_state_correction_not_trade");
  });

  it("rejects stale identity evidence, zero values, excessive scale, and long reasons", () => {
    const base = {
      assetId: ASSET_ID,
      expectedUpdatedAt: UPDATED_AT,
      quantity: "1",
      averageCost: "1",
    };

    assert.equal(
      parseHoldingStateCorrectionInput(
        form({ ...base, expectedUpdatedAt: "2026-08-16" }),
      ).ok,
      false,
    );
    assert.equal(
      parseHoldingStateCorrectionInput(form({ ...base, quantity: "0.00000001" })).input.quantity,
      "0.00000001",
    );
    assert.equal(parseHoldingStateCorrectionInput(form({ ...base, quantity: "0.000000001" })).ok, false);
    assert.equal(
      parseHoldingStateCorrectionInput(form({ ...base, quantity: "0" })).ok,
      false,
    );
    assert.equal(
      parseHoldingStateCorrectionInput(
        form({ ...base, averageCost: "1.00001" }),
      ).ok,
      false,
    );
    assert.equal(
      parseHoldingStateCorrectionInput(
        form({ ...base, reason: "x".repeat(501) }),
      ).ok,
      false,
    );
  });

  it("serializes owner-verified updates and immutable audit insertion atomically", () => {
    assert.match(writerSource, /resolveCurrentTenantContext\(\)/);
    assert.match(writerSource, /prepareTenantWriteContext\(/);
    assert.match(writerSource, /pg_advisory_xact_lock/);
    assert.match(writerSource, /for update of asset/i);
    assert.match(writerSource, /asset\.canonical_owner_user_id = \$2::uuid/);
    assert.match(writerSource, /account_row\.canonical_owner_user_id = \$2::uuid/);
    assert.match(writerSource, /updated_at = \$4::timestamptz/);
    assert.match(writerSource, /insert into holding_state_corrections/i);
    assert.match(writerSource, /previous_quantity/i);
    assert.match(writerSource, /previous_average_cost/i);
    assert.doesNotMatch(writerSource, /event_ledger/i);
    assert.doesNotMatch(writerSource, /delete\s+from/i);
    assert.doesNotMatch(writerSource, /\bfetch\s*\(/);
  });

  it("keeps the Server Action thin and the form explicit about non-trade semantics", () => {
    assert.match(actionSource, /writeSessionHoldingStateCorrection\(formData\)/);
    assert.match(actionSource, /revalidatePath\(path\)/);
    assert.match(componentSource, /기존 매매와 과거 평가는 유지됩니다/);
    assert.match(componentSource, /매매로 수량이 바뀌었다면 거래 기록에 입력/);
    assert.match(componentSource, /<Checkbox required disabled=\{pending\}/);
    assert.match(componentSource, /기존 수량 \$\{quantity\}/);
    assert.match(componentSource, /name="expectedUpdatedAt"/);
    assert.doesNotMatch(componentSource, /canonicalOwnerUserId|ownerUserId/);
  });

  it("exposes only the resource and version evidence needed by the correction form", () => {
    assert.match(querySource, /asset\.average_cost::text as average_cost/);
    assert.match(querySource, /to_char\(asset\.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'\) as updated_at/);
    assert.match(querySource, /averageCost: nullableString\(row\.average_cost\)/);
    assert.match(querySource, /updatedAt: requiredString\(row\.updated_at\)/);
    assert.doesNotMatch(querySource, /\bfetch\s*\(/);
  });

  it("registers an owner-scoped writer and an immutable correction table", () => {
    assert.match(registrySource, /session_holding_state_correction/);
    assert.match(registrySource, /userTarget\("assets", "update"\)/);
    assert.match(
      registrySource,
      /userTarget\("holding_state_corrections", "insert"\)/,
    );
    assert.match(schemaSource, /export const holdingStateCorrections = pgTable/);
    assert.match(schemaSource, /holding_state_corrections_asset_owner_fk/);
    assert.match(schemaSource, /holding_state_corrections_account_owner_fk/);
    assert.match(schemaSource, /holding_state_corrections_asset_account_fk/);
    assert.match(schemaSource, /holding_state_correction_v1/);
  });

  it("generates one expand-only migration with no data mutation", () => {
    assert.equal(
      migrationSource.match(/CREATE TABLE /g)?.length,
      1,
    );
    assert.match(migrationSource, /CREATE TABLE "holding_state_corrections"/);
    assert.match(migrationSource, /holding_state_corrections_asset_owner_fk/);
    assert.match(migrationSource, /holding_state_corrections_account_owner_fk/);
    assert.match(migrationSource, /holding_state_corrections_asset_account_fk/);
    for (const forbidden of [
      /\bDROP\b/i,
      /\bDELETE\s+FROM\b/i,
      /\bUPDATE\s+[^;]+\s+SET\b/i,
      /\bTRUNCATE\b/i,
      /\bINSERT\s+INTO\b/i,
      /\bRENAME\b/i,
    ]) {
      assert.doesNotMatch(migrationSource, forbidden);
    }
  });
});

function source(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
