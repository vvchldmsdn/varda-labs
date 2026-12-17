import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { importWithPorts } from "./helpers/import-with-ports.mjs";

import {
  assessTenantTransactionContext,
  normalizeTenantContextOwnerUserId,
  TenantTransactionContextError,
} from "../src/lib/deployment/tenant-transaction-context.ts";

const OWNER_ID = "11111111-2222-4333-8444-555555555555";

describe("tenant transaction context", () => {
  it("fences a multi-statement calculation without changing tenant identity, read-only mode or other reads", async () => {
    const calls = [];
    const client = { transaction: async (build, options) => {
      calls.push(options);
      const commands = build({ query: (sql, args) => ({sql,args}) });
      assert.deepEqual(commands[0].args, ["app.current_user_id", OWNER_ID]);
      const context = [{tenant_context_value: OWNER_ID}];
      return [context, context, [{close: 100}], [{principal: 10}]];
    } };
    const [{runTenantReadTransaction}] = await importWithPorts(["src/db/tenant-transaction-context.ts"], {
      "./tenant-client": { getTenantSqlClient: () => client },
      "@/lib/database-read-metrics": { measureDatabaseRead: (_, read) => read() },
    });
    const read = isolation => runTenantReadTransaction(OWNER_ID,
      tx => [tx.query("select 100 as close"), tx.query("select 10 as principal")], isolation);
    await read();
    assert.deepEqual(await read("RepeatableRead"), [[{close: 100}], [{principal: 10}]]);
    await read();
    assert.deepEqual(calls, ["ReadCommitted","RepeatableRead","ReadCommitted"].map(isolationLevel => ({isolationLevel,readOnly:true})));
  });

  it("normalizes a canonical UUID and rejects untrusted identifiers", () => {
    assert.equal(
      normalizeTenantContextOwnerUserId(`  ${OWNER_ID.toUpperCase()}  `),
      OWNER_ID,
    );
    for (const value of [undefined, null, "", "owner-1", `${OWNER_ID} extra`]) {
      assert.throws(
        () => normalizeTenantContextOwnerUserId(value),
        (error) =>
          error instanceof TenantTransactionContextError &&
          error.code === "invalid_owner_user_id",
      );
    }
  });

  it("passes only when the context is local to one transaction", () => {
    const assessment = assessTenantTransactionContext({
      expectedOwnerUserId: OWNER_ID,
      beforeTransaction: null,
      configuredValue: OWNER_ID,
      insideTransaction: OWNER_ID,
      nextTransaction: "",
      afterTransaction: null,
    });

    assert.equal(assessment.status, "transaction_context_passed");
    assert.deepEqual(assessment.blockers, []);
    assert.doesNotMatch(JSON.stringify(assessment), new RegExp(OWNER_ID));
  });

  it("reports every stale or mismatched context boundary", () => {
    const otherOwner = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const assessment = assessTenantTransactionContext({
      expectedOwnerUserId: OWNER_ID,
      beforeTransaction: otherOwner,
      configuredValue: otherOwner,
      insideTransaction: otherOwner,
      nextTransaction: otherOwner,
      afterTransaction: otherOwner,
    });

    assert.equal(assessment.status, "blocked");
    assert.deepEqual(assessment.blockers, [
      "context_present_before_transaction",
      "context_configuration_mismatch",
      "context_not_visible_inside_transaction",
      "context_present_in_next_transaction",
      "context_present_after_transaction",
    ]);
  });

  it("keeps the runtime wrapper read-only, ordered, and fail-closed", () => {
    const source = readFileSync(
      "src/db/tenant-transaction-context.ts",
      "utf8",
    );
    const audit = readFileSync(
      "scripts/audit-tenant-transaction-context.ts",
      "utf8",
    );

    assert.match(source, /^import "server-only";/);
    assert.match(source, /getTenantSqlClient\(\)/);
    assert.match(source, /normalizeTenantContextOwnerUserId\(ownerUserId\)/);
    assert.match(
      source,
      /return \[\s*transaction\.query\(CONFIGURE_CONTEXT_SQL,[\s\S]*?transaction\.query\(READ_CONTEXT_SQL, \[settingName\(\)\]\),/,
    );
    assert.match(source, /readOnly: TENANT_TRANSACTION_CONTEXT_POLICY\.readOnly/);
    assert.match(source, /context_attestation_failed/);
    assert.doesNotMatch(source, /process\.env\.DATABASE_URL/);
    assert.match(audit, /publicTableReads: 0/);
    assert.match(audit, /persistentDatabaseSideEffects: false/);
    assert.doesNotMatch(
      `${source}\n${audit}`,
      /\b(?:insert|update|delete|alter|drop)\s+(?:into|table|from)\b/i,
    );
    assert.doesNotMatch(audit, /console\.log\(process\.env/);
    assert.doesNotMatch(audit, /error\.message|String\(error\)/);
  });
});
