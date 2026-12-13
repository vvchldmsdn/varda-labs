import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { neon } from "@neondatabase/serverless";
import { readMigrationFiles } from "drizzle-orm/migrator";

import {
  assertPreviewHoldingOnboardingRowsPreserved,
  assertPreviewPortfolioTargetPolicyRowsPreserved,
  assertPreviewTargetPolicyRowsPreserved,
  assertPreviewPortfolioScopeRowsPreserved,
  assertReviewedPreviewDatabaseCatalog,
  assertReviewedPreviewDatabaseState,
  publicPreviewDatabaseEvidence,
  readPreviewDatabaseState,
} from "../src/lib/deployment/preview-database-evidence.ts";
import { PREVIEW_DATABASE_TARGET_GUARD_POLICY } from "../src/lib/deployment/preview-database-target.ts";
import { verifyTradeRelease } from './lib/trade-release-evidence.mjs';
import { verifyPublishedIdentityGuard } from "./migrate-reviewed-archived-identity.mjs";
import { realizedReviewMigration, verifyRealizedReviewSchema } from "./migrate-broker-realized-statements.mjs";
import { planPreviewMigrations } from "../src/lib/deployment/preview-migration-plan.ts";
import { canonicalizePreviewMigrationEvidence } from "../src/lib/deployment/preview-migration-compatibility.ts";
import { assertPreviewReleaseCatalog, readPreviewReleaseCatalog, readPreviewProtectedContent, assertPreviewProtectedContentPreserved, previewContentDigest } from "./lib/preview-release-catalog.mjs";

const PHASE = readArgument("--phase");
const EVIDENCE_FILE = join(
  tmpdir(),
  "varda-preview-database-preflight-v25.json",
);
const MIGRATIONS_FOLDER = resolve("drizzle");

if (!["preflight", "postflight"].includes(PHASE)) {
  throw new Error("--phase must be preflight or postflight.");
}

try {
  await run();
} catch (error) {
  console.error(`[preview-db] ${sanitizedErrorMessage(error)}`);
  process.exitCode = 1;
}

async function run() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for Preview database evidence.");
  }

  const sql = neon(databaseUrl);
  // Neon HTTP calls do not share a session. Pin deparser/search-path and timestamp
  // formatting inside each read-only transaction, never with a separate SET call.
  const query = async (text) => (await sql.transaction([
    sql.query("select set_config('search_path','public,pg_catalog',true), set_config('TimeZone','UTC',true)"),
    sql.query(text),
  ], { readOnly: true }))[1];
  const state = await readPreviewDatabaseState({
    env: process.env,
    query,
  });
  const localMigrations = readLocalMigrations();
  const migrationDifferences = state.appliedMigrations.flatMap((actual, index) => {
    const expected = localMigrations[index];
    return expected && (actual.createdAt !== expected.createdAt || actual.sha256 !== expected.sha256)
      ? [{ tag: expected.tag, expected, actual }] : [];
  });
  if (migrationDifferences.length) console.log(`[preview-db] migration artifacts ${JSON.stringify(migrationDifferences)}`);
  const plan = planPreviewMigrations({
    localMigrations,
    appliedMigrations: state.appliedMigrations,
    allowedPendingMigrations:
      PREVIEW_DATABASE_TARGET_GUARD_POLICY.allowedPendingMigrations,
  });
  const expectedCatalog = await verifyTradeRelease(query, plan.latestAppliedTag);
  await verifyPublishedIdentityGuard({query: async text => ({rows:await query(text)})}, plan.latestAppliedTag);
  assertPreviewReleaseCatalog(await readPreviewReleaseCatalog(query), expectedCatalog);
  const hasRealizedReviews = localMigrations.slice(0, plan.appliedCount).some(entry => entry.tag === realizedReviewMigration);
  await verifyRealizedReviewSchema(query, hasRealizedReviews);
  const protectedContent = await readPreviewProtectedContent(query, hasRealizedReviews);

  if (PHASE === "preflight") {
    assertPreflightCatalog(plan, state, localMigrations);
    const evidence = {
      evidenceVersion: "preview_database_build_preflight_v25",
      protectedContent,
      appliedMigrations: state.appliedMigrations,
      pendingMigrations: localMigrations.slice(plan.appliedCount).map(({createdAt,sha256}) => ({createdAt,sha256})),
      targetFingerprint: state.target.targetFingerprint,
      rowCounts: state.rowCounts,
      targetPolicyRows: state.reviewedCatalog.targetPolicyRows,
      portfolioScopeRows: state.reviewedCatalog.portfolioScopeRows,
      holdingOnboardingEvidenceRows:
        state.reviewedCatalog.holdingOnboardingEvidenceRows,
      portfolioTargetPolicyRows:
        state.reviewedCatalog.portfolioTargetPolicyRows,
    };
    writeFileSync(EVIDENCE_FILE, `${JSON.stringify(evidence)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    logEvidence(PHASE, state, plan, protectedContent);
    return;
  }

  assert.deepEqual(
    plan.pendingTags,
    [],
    "Preview postflight still has pending migrations",
  );
  assertReviewedPreviewDatabaseState(state);

  const before = JSON.parse(readFileSync(EVIDENCE_FILE, "utf8"));
  assert.equal(
    before.evidenceVersion,
    "preview_database_build_preflight_v25",
    "Preview preflight evidence version drifted",
  );
  assert.equal(
    state.target.targetFingerprint,
    before.targetFingerprint,
    "Preview migration changed database target",
  );
  assert.deepEqual(
    state.rowCounts,
    before.rowCounts,
    "Preview migration changed protected row counts",
  );
  assertPreviewProtectedContentPreserved(before.protectedContent, protectedContent);
  // Preserve raw historical checksums, including prior CRLF artifacts.
  assert.deepEqual(state.appliedMigrations, [...before.appliedMigrations, ...before.pendingMigrations], 'Unexpected Preview migration ledger change');
  assertPreviewTargetPolicyRowsPreserved(
    before.targetPolicyRows ?? null,
    state.reviewedCatalog.targetPolicyRows,
  );
  assertPreviewPortfolioScopeRowsPreserved(
    before.portfolioScopeRows ?? null,
    state.reviewedCatalog.portfolioScopeRows,
  );
  assertPreviewHoldingOnboardingRowsPreserved(
    before.holdingOnboardingEvidenceRows ?? null,
    state.reviewedCatalog.holdingOnboardingEvidenceRows,
  );
  assertPreviewPortfolioTargetPolicyRowsPreserved(
    before.portfolioTargetPolicyRows ?? null,
    state.reviewedCatalog.portfolioTargetPolicyRows,
  );

  rmSync(EVIDENCE_FILE, { force: true });
  logEvidence(PHASE, state, plan, protectedContent);
}

function assertPreflightCatalog(plan, state, localMigrations) {
  if (plan.pendingTags.length === 0) {
    assertReviewedPreviewDatabaseState(state);
    return;
  }

  const latestApplied = localMigrations[plan.appliedCount - 1];
  assert.ok(
    latestApplied,
    "Preview database must have an applied migration before pending migrations",
  );
  assert.deepEqual(
    state.latestMigration,
    {
      createdAt: latestApplied.createdAt,
      sha256: latestApplied.sha256,
    },
    "Preview state and migration ledger disagree before pending migrations",
  );
  assertReviewedPreviewDatabaseCatalog(state);
}

function readLocalMigrations() {
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
  );
  const migrations = readMigrationFiles({
    migrationsFolder: MIGRATIONS_FOLDER,
  });

  assert.equal(
    journal.entries.length,
    migrations.length,
    "Drizzle journal and migration files differ",
  );
  return journal.entries.map((entry, index) => ({
    tag: entry.tag,
    createdAt: entry.when,
    sha256: migrations[index].hash,
  }));
}

function logEvidence(phase, state, plan, protectedContent) {
  console.log(
    `[preview-db] ${JSON.stringify({
      phase,
      ...publicPreviewDatabaseEvidence(state),
      migrationPlan: plan,
      compatibleHistoricalHashes: state.appliedMigrations.filter(row => canonicalizePreviewMigrationEvidence(row).sha256 !== row.sha256).length,
      releaseCatalog: '0047_0064_0065_0066_0067_exact',
      protectedContent: { tables: protectedContent.length, sha256: previewContentDigest(protectedContent) },
    })}`,
  );
}

function sanitizedErrorMessage(error) {
  const message = error instanceof Error ? error.message : "Unknown failure";
  return message
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-database-url]")
    .replace(
      /ep-[a-z0-9-]+(?:-pooler)?(?:\.[a-z0-9-]+)+\.neon\.tech/gi,
      "[redacted-database-host]",
    );
}

function readArgument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
