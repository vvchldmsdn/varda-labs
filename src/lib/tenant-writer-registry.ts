export type WriterClassification =
  | "user_owned"
  | "shared_reference"
  | "admin_system"
  | "identity_system"
  | "mixed";

export type WriterAuthorization =
  | "migration_cli"
  | "machine_admin"
  | "server_verified_session";

export type WriterOperation = "insert" | "update" | "delete";

export type OwnerWritePolicy = "trusted_context_required" | "owner_forbidden";

export type CanonicalOwnerRolloutScope =
  | "in_scope"
  | "intentionally_skipped_legacy"
  | "not_applicable";

export type WriterTarget = Readonly<{
  table: string;
  classification: Exclude<WriterClassification, "mixed">;
  operations: readonly WriterOperation[];
  ownerPolicy: OwnerWritePolicy;
}>;

export type WriterTransitionPolicy = Readonly<{
  prepare:
    | "shadow_trusted_context"
    | "split_target_classes"
    | "owner_not_applicable"
    | "dry_run_only";
  activate:
    | "dual_write_user_targets"
    | "owner_aware_repository_or_freeze"
    | "owner_scoped_delete"
    | "keep_owner_absent"
    | "keep_frozen_legacy"
    | "single_identity_insert"
    | "single_claim_intent_insert"
    | "atomic_identity_pairing_consume"
    | "atomic_self_service_tenant_onboarding"
    | "post_consume_owner_assignment"
    | "atomic_target_policy_approval"
    | "atomic_broker_evidence_recovery";
  freeze:
    | "freeze_without_verified_owner"
    | "freeze_user_targets_only"
    | "freeze_until_owner_scoped_delete"
    | "freeze_legacy_writer"
    | "not_required"
    | "freeze_after_initial_user";
}>;

export type TenantWriterDefinition = Readonly<{
  id: string;
  classification: WriterClassification;
  authorization: WriterAuthorization;
  entrypoints: readonly string[];
  implementationPaths: readonly string[];
  targets: readonly WriterTarget[];
  transition: WriterTransitionPolicy;
  canonicalOwnerRolloutScope: CanonicalOwnerRolloutScope;
  canonicalOwnerHttpInput: "forbidden";
  legacyOwnerEvidence: "separate" | "not_applicable";
}>;

const USER_IMPORT_TRANSITION = {
  prepare: "shadow_trusted_context",
  activate: "dual_write_user_targets",
  freeze: "freeze_without_verified_owner",
} as const;

const USER_API_TRANSITION = {
  prepare: "shadow_trusted_context",
  activate: "owner_aware_repository_or_freeze",
  freeze: "freeze_without_verified_owner",
} as const;

const SHARED_TRANSITION = {
  prepare: "owner_not_applicable",
  activate: "keep_owner_absent",
  freeze: "not_required",
} as const;

const MIXED_TRANSITION = {
  prepare: "split_target_classes",
  activate: "dual_write_user_targets",
  freeze: "freeze_user_targets_only",
} as const;

const LEGACY_EXCLUDED_TRANSITION = {
  prepare: "dry_run_only",
  activate: "keep_frozen_legacy",
  freeze: "freeze_legacy_writer",
} as const;

export const TENANT_WRITER_REGISTRY = [
  {
    id: "realized_profit_review_release_migration", classification: "admin_system", authorization: "migration_cli",
    entrypoints: ["scripts/migrate-broker-realized-statements.mjs"],
    implementationPaths: ["scripts/migrate-broker-realized-statements.mjs"],
    targets: [adminTarget("drizzle.__drizzle_migrations", "insert")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "forecast_research_release_migration", classification: "admin_system", authorization: "migration_cli",
    entrypoints: ["scripts/migrate-forecast-research.mjs"],
    implementationPaths: ["scripts/migrate-forecast-research.mjs"],
    targets: [adminTarget("drizzle.__drizzle_migrations", "insert")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_contribution_effects", classification: "user_owned", authorization: "server_verified_session",
    entrypoints: ["/api/contribution-effects"],
    implementationPaths: ["src/db/contribution-effect-sql.ts"],
    targets: [userTarget("contribution_effects", "insert", "update")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "reviewed_archived_identity_release_migration", classification: "admin_system", authorization: "migration_cli",
    entrypoints: ["scripts/migrate-reviewed-archived-identity.mjs"],
    implementationPaths: ["scripts/migrate-reviewed-archived-identity.mjs"],
    targets: [adminTarget("drizzle.__drizzle_migrations", "insert")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "contribution_effects_release_migration", classification: "admin_system", authorization: "migration_cli",
    entrypoints: ["scripts/migrate-contribution-effects.mjs"],
    implementationPaths: ["scripts/migrate-contribution-effects.mjs"],
    targets: [adminTarget("drizzle.__drizzle_migrations", "insert")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "instrument_catalog_refresh", classification: "shared_reference", authorization: "migration_cli",
    entrypoints: ["scripts/refresh-instrument-catalog.mjs"],
    implementationPaths: ["scripts/lib/instrument-catalog-refresh.mjs"],
    targets: [sharedTarget("instrument_catalog", "insert", "update")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "missing_raw_close_collection", classification: "mixed", authorization: "machine_admin",
    entrypoints: ["src/lib/market-data/kis-missing-raw-write.ts"],
    implementationPaths: ["src/lib/market-data/kis-missing-raw-write.ts"],
    targets: [sharedTarget("asset_price_snapshots", "insert"), adminTarget("market_data_sync_runs", "insert")],
    transition: SHARED_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "approved_broker_evidence_recovery",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/lib/broker-securities-recovery.mjs#recoverBrokerSecurities"],
    implementationPaths: ["scripts/lib/broker-securities-recovery.mjs", "scripts/lib/broker-history-reconstruction.mjs"],
    targets: [
      userTarget("broker_recovery_batches", "insert", "update"),
      userTarget("daily_portfolio_snapshots", "insert"),
      userTarget("daily_position_snapshots", "insert"),
      userTarget("assets", "insert", "update"),
      userTarget("event_ledger_entries", "insert"),
      userTarget("portfolio_group_asset_memberships", "update", "delete"),
      userTarget("holding_lifecycle_events", "insert"),
    ],
    // Offline operator, not HTTP authority. Writes require reviewed owner/state,
    // a manifest confirmation and verified restore; the default is rollback.
    transition: { prepare: "dry_run_only", activate: "atomic_broker_evidence_recovery", freeze: "freeze_without_verified_owner" },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "session_simulation_execution", classification: "user_owned", authorization: "server_verified_session",
    entrypoints: ["src/lib/server/simulation-path-details.ts", "src/app/api/simulation/path-detail/route.ts", "src/app/simulation/storage-actions.ts"],
    implementationPaths: ["src/db/queries/simulation-execution-storage.ts"],
    targets: [userTarget("simulation_executions", "insert", "update", "delete"), userTarget("simulation_execution_chunks", "insert")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "expired_simulation_execution_cleanup", classification: "mixed", authorization: "machine_admin",
    entrypoints: ["src/app/api/cron/simulation-executions/route.ts"],
    implementationPaths: ["src/db/queries/simulation-execution-cleanup.ts"],
    targets: [userTarget("simulation_executions", "delete"), userTarget("simulation_execution_chunks", "delete"), adminTarget("simulation_execution_service", "update")],
    transition: { prepare: "dry_run_only", activate: "owner_scoped_delete", freeze: "freeze_until_owner_scoped_delete" },
    canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_native_portfolio_ledger", classification: "user_owned", authorization: "server_verified_session",
    entrypoints: ["src/app/api/portfolio/ledger/route.ts"],
    implementationPaths: ["src/db/queries/native-portfolio-ledger.ts"],
    targets: [userTarget("accounts", "insert", "update"), userTarget("assets", "insert", "update"), userTarget("event_ledger_entries", "insert"),
      userTarget("native_ledger_revisions", "insert"), userTarget("native_operation_cancellations", "insert"),
      // Fixed tenant mutation function enqueues invalidated dates atomically;
      // the tenant role does not receive direct access to the worker table.
      userTarget("daily_snapshot_work", "insert")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "in_scope", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "separate",
  },
  {
    id: "native_portfolio_snapshots", classification: "user_owned", authorization: "server_verified_session",
    entrypoints: ["src/app/api/portfolio/ledger/route.ts"],
    implementationPaths: ["src/db/queries/native-portfolio-snapshots.ts"],
    targets: [userTarget("daily_portfolio_snapshots", "insert")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "in_scope", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "separate",
  },
  {
    id: "machine_native_portfolio_snapshots", classification: "user_owned", authorization: "machine_admin",
    entrypoints: ["src/lib/snapshots/native-daily-job.ts#runNativeDailySnapshotJob"],
    implementationPaths: ["src/db/queries/native-portfolio-snapshots.ts"],
    targets: [userTarget("daily_portfolio_snapshots", "insert")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "in_scope", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "separate",
  },
  {
    id: "session_native_contribution_plans", classification: "user_owned", authorization: "server_verified_session",
    entrypoints: ["src/app/api/native-contribution-plans/route.ts"],
    implementationPaths: ["src/db/queries/native-contribution-plans.ts"],
    targets: [userTarget("native_contribution_plans", "insert", "delete")],
    transition: USER_API_TRANSITION, canonicalOwnerRolloutScope: "not_applicable", canonicalOwnerHttpInput: "forbidden", legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "machine_twelve_data_evidence",
    classification: "admin_system",
    authorization: "machine_admin",
    entrypoints: ["src/lib/market-data/twelve-data-service.ts#drainTwelveDataService"],
    implementationPaths: ["src/lib/market-data/twelve-data-store.ts"],
    targets: [adminTarget("market_provider_observations", "insert", "update", "delete"), adminTarget("market_provider_action_coverage", "insert", "update", "delete"), adminTarget("market_provider_corporate_actions", "insert", "delete")],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_member_activity",
    classification: "admin_system",
    authorization: "server_verified_session",
    entrypoints: ["src/app/api/member-activity/route.ts"],
    implementationPaths: ["src/db/queries/member-activity.ts"],
    targets: [adminTarget("member_activity_profiles", "insert", "update"), adminTarget("member_activity_daily", "insert", "update", "delete")],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_personal_forecasts",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["src/app/beta/api/personal-forecast/route.ts"],
    implementationPaths: ["src/db/queries/personal-forecasts.ts"],
    targets: [userTarget("personal_forecasts", "insert")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_portfolio_drafts",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["src/app/api/portfolio-drafts/route.ts"],
    implementationPaths: ["src/db/queries/portfolio-drafts.ts"],
    targets: [userTarget("portfolio_drafts", "insert", "delete")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_investment_plans",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["src/app/api/investment-plans/route.ts"],
    implementationPaths: ["src/db/queries/investment-plans.ts"],
    targets: [userTarget("investment_plans", "insert", "delete")],
    transition: USER_API_TRANSITION,
    // Native owner_user_id + transaction-local tenant RLS; no legacy owner backfill.
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "initial_app_user_provisioning",
    classification: "identity_system",
    authorization: "migration_cli",
    entrypoints: ["scripts/provision-initial-app-user.mjs"],
    implementationPaths: ["scripts/lib/initial-app-user-write.mjs"],
    targets: [identityTarget("app_users", "insert")],
    transition: {
      prepare: "dry_run_only",
      activate: "single_identity_insert",
      freeze: "freeze_after_initial_user",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "identity_bootstrap_claim_issuer",
    classification: "identity_system",
    authorization: "migration_cli",
    entrypoints: ["scripts/issue-identity-bootstrap-claim.mjs"],
    implementationPaths: [
      "scripts/lib/identity-bootstrap-claim-issuer.mjs",
    ],
    targets: [identityTarget("identity_pairing_intents", "insert")],
    transition: {
      prepare: "dry_run_only",
      activate: "single_claim_intent_insert",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "identity_pairing_atomic_consume",
    classification: "identity_system",
    authorization: "server_verified_session",
    entrypoints: [],
    implementationPaths: [
      "scripts/lib/identity-pairing-consume-writer.mjs",
    ],
    targets: [
      identityTarget("auth_identities", "insert"),
      identityTarget("app_users", "update"),
      identityTarget("identity_pairing_intent_events", "insert"),
    ],
    transition: {
      prepare: "dry_run_only",
      activate: "atomic_identity_pairing_consume",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "operator_signup_approvals",
    classification: "identity_system",
    authorization: "server_verified_session",
    entrypoints: ["src/app/management/members/actions.ts"],
    implementationPaths: ["src/lib/auth/signup-management.ts"],
    targets: [identityTarget("cairn_signup.approvals", "insert", "update")],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "self_service_tenant_onboarding",
    classification: "identity_system",
    authorization: "server_verified_session",
    entrypoints: ["src/app/portfolio/onboarding/actions.ts", "src/app/plans/actions.ts", "src/app/api/portfolio-activation/route.ts"],
    implementationPaths: [
      "src/lib/auth/self-service-tenant-onboarding-write.ts",
    ],
    targets: [
      identityTarget("cairn_signup.approvals", "update"),
      identityTarget("app_users", "insert"),
      identityTarget("auth_identities", "insert"),
    ],
    transition: {
      prepare: "owner_not_applicable",
      activate: "atomic_self_service_tenant_onboarding",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "post_consume_account_owner_assignment",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/assign-legacy-account-owners.mjs"],
    implementationPaths: [
      "scripts/lib/legacy-account-owner-assignment-writer.mjs",
    ],
    targets: [userTarget("accounts", "update")],
    transition: {
      prepare: "dry_run_only",
      activate: "post_consume_owner_assignment",
      freeze: "freeze_after_initial_user",
    },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "approved_target_policy_record",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/record-approved-target-policy.mjs"],
    implementationPaths: ["scripts/record-approved-target-policy.mjs"],
    targets: [
      userTarget("target_policy_approval_revisions", "insert"),
      userTarget("target_policy_approval_vector_rows", "insert"),
      userTarget("target_policy_approval_lifecycle_events", "insert"),
    ],
    transition: {
      prepare: "dry_run_only",
      activate: "atomic_target_policy_approval",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "base44_core_import",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-core.mjs"],
    implementationPaths: ["scripts/import-base44-core.mjs"],
    targets: [
      userTarget("accounts", "insert", "update"),
      userTarget("asset_groups", "insert", "update"),
      userTarget("assets", "insert", "update"),
      userTarget("asset_group_members", "insert", "update"),
    ],
    transition: USER_IMPORT_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_history_import",
    classification: "mixed",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-history.mjs"],
    implementationPaths: ["scripts/import-base44-history.mjs"],
    targets: [
      sharedTarget("fx_rates", "insert", "update"),
      userTarget("account_balance_snapshots", "insert", "update"),
      userTarget("daily_portfolio_snapshots", "insert", "update"),
      userTarget("daily_position_snapshots", "insert", "update"),
    ],
    transition: MIXED_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_settings_import",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-settings.mjs"],
    implementationPaths: ["scripts/import-base44-settings.mjs"],
    targets: [userTarget("settings", "insert", "update")],
    transition: USER_IMPORT_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_market_data_import",
    classification: "shared_reference",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-market-data.mjs"],
    implementationPaths: ["scripts/import-base44-market-data.mjs"],
    targets: [
      sharedTarget("asset_price_snapshots", "insert", "update"),
      sharedTarget("benchmark_snapshots", "insert", "update"),
    ],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "base44_etf_reference_import",
    classification: "shared_reference",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-etf-reference.mjs"],
    implementationPaths: ["scripts/import-base44-etf-reference.mjs"],
    targets: [
      sharedTarget("etf_masters", "insert", "update"),
      sharedTarget("etf_holdings", "insert", "update"),
    ],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "base44_event_import",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-events.mjs"],
    implementationPaths: ["scripts/import-base44-events.mjs"],
    targets: [userTarget("event_ledger_entries", "insert", "update")],
    transition: USER_IMPORT_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_market_context_import",
    classification: "mixed",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-market-context.mjs"],
    implementationPaths: ["scripts/import-base44-market-context.mjs"],
    targets: [
      userTarget("market_regime_daily", "insert", "update"),
      sharedTarget("global_market_factors", "insert", "update"),
    ],
    transition: MIXED_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_cashflow_goal_import",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/import-base44-cashflow-goals.mjs"],
    implementationPaths: ["scripts/import-base44-cashflow-goals.mjs"],
    targets: [
      userTarget("goals", "insert", "update"),
      userTarget("transactions", "insert", "update"),
      userTarget("fixed_transactions", "insert", "update"),
      userTarget("monthly_incomes", "insert", "update"),
    ],
    transition: LEGACY_EXCLUDED_TRANSITION,
    canonicalOwnerRolloutScope: "intentionally_skipped_legacy",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "base44_nonportfolio_asset_cleanup",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/remove-base44-nonportfolio-assets.mjs"],
    implementationPaths: ["scripts/remove-base44-nonportfolio-assets.mjs"],
    targets: [userTarget("assets", "delete")],
    transition: {
      prepare: "shadow_trusted_context",
      activate: "owner_scoped_delete",
      freeze: "freeze_until_owner_scoped_delete",
    },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "entity_accounts_api",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: ["/api/entities/accounts", "/api/entities/accounts/[id]"],
    implementationPaths: [
      "src/app/api/entities/accounts/route.ts",
      "src/app/api/entities/accounts/[id]/route.ts",
    ],
    targets: [userTarget("accounts", "insert", "update", "delete")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "entity_assets_api",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: ["/api/entities/assets", "/api/entities/assets/[id]"],
    implementationPaths: [
      "src/app/api/entities/assets/route.ts",
      "src/app/api/entities/assets/[id]/route.ts",
    ],
    targets: [userTarget("assets", "insert", "update", "delete")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "session_manual_krx_gold_price",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["/portfolio/holdings#updateManualKrxGoldPrice"],
    implementationPaths: [
      "src/lib/market-data/manual-krx-gold-price-write.ts",
    ],
    targets: [userTarget("assets", "update")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "session_holding_onboarding",
    classification: "mixed",
    authorization: "server_verified_session",
    entrypoints: [
      "/portfolio/holdings/new#createHoldingOnboarding",
      "/portfolio/holdings/new#createHoldingBatch",
    ],
    implementationPaths: [
      "src/lib/market-data/provider-budget.ts",
      "src/lib/market-data/collection-queue.ts",
      "src/lib/holding-onboarding-write.ts",
      "src/lib/market-data/kis-refresh-lease.ts",
      "src/lib/market-data/price-sync.ts",
      "src/lib/market-data/latest-close-revalidation.ts",
    ],
    targets: [
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_collection_jobs", "insert", "update", "delete"),
      userTarget("portfolio_groups", "insert"),
      userTarget("assets", "insert"),
      userTarget("holding_onboarding_evidence", "insert"),
      userTarget("portfolio_group_asset_memberships", "insert"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      sharedTarget("live_price_quotes", "insert", "update"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
    ],
    transition: {
      prepare: "split_target_classes",
      activate: "owner_aware_repository_or_freeze",
      freeze: "freeze_user_targets_only",
    },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_holding_state_correction",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["/portfolio/holdings#correctHoldingState"],
    implementationPaths: ["src/lib/holding-state-correction-write.ts"],
    targets: [
      userTarget("assets", "update"),
      userTarget("holding_state_corrections", "insert"),
    ],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_holding_lifecycle",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: [
      "/portfolio/holdings#archiveHolding",
      "/portfolio/holdings#restoreHolding",
    ],
    implementationPaths: ["src/lib/holding-lifecycle-write.ts"],
    targets: [
      userTarget("assets", "update"),
      userTarget("holding_lifecycle_events", "insert"),
      userTarget(
        "portfolio_group_asset_memberships",
        "update",
        "delete",
      ),
    ],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_portfolio_group_management",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["/portfolio/groups"],
    implementationPaths: ["src/lib/portfolio-group-management-write.ts"],
    targets: [
      userTarget("portfolio_groups", "insert", "update"),
      userTarget(
        "portfolio_group_account_memberships",
        "insert",
        "update",
        "delete",
      ),
      userTarget(
        "portfolio_group_asset_memberships",
        "insert",
        "update",
        "delete",
      ),
    ],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_account_management",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["/portfolio/accounts"],
    implementationPaths: ["src/lib/account-management-write.ts"],
    targets: [userTarget("accounts", "insert", "update")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "entity_asset_groups_api",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: ["/api/entities/asset-groups", "/api/entities/asset-groups/[id]"],
    implementationPaths: [
      "src/app/api/entities/asset-groups/route.ts",
      "src/app/api/entities/asset-groups/[id]/route.ts",
    ],
    targets: [userTarget("asset_groups", "insert", "update", "delete")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "entity_asset_group_members_api",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: [
      "/api/entities/asset-group-members",
      "/api/entities/asset-group-members/[id]",
    ],
    implementationPaths: [
      "src/app/api/entities/asset-group-members/route.ts",
      "src/app/api/entities/asset-group-members/[id]/route.ts",
    ],
    targets: [
      userTarget("asset_group_members", "insert", "update", "delete"),
    ],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "separate",
  },
  {
    id: "portfolio_target_policy_session_write",
    classification: "user_owned",
    authorization: "server_verified_session",
    entrypoints: ["/portfolio/targets"],
    implementationPaths: ["src/lib/portfolio-target-policy-write.ts", "src/db/contribution-buy-hold-sql.ts"],
    targets: [
      userTarget("accounts", "update"),
      userTarget("portfolio_target_policy_revisions", "insert", "update"),
      userTarget("portfolio_target_policy_rows", "insert"),
      userTarget("portfolio_target_plan_rows", "insert"),
      userTarget("portfolio_target_policy_lifecycle_events", "insert"),
    ],
    transition: {
      prepare: "shadow_trusted_context",
      activate: "atomic_target_policy_approval",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "operator_investment_lab_stress_history_completion",
    classification: "mixed",
    authorization: "migration_cli",
    entrypoints: ["scripts/complete-investment-lab-stress-history.ts"],
    implementationPaths: [
      "src/lib/market-data/provider-budget.ts",
      "scripts/complete-investment-lab-stress-history.ts",
    ],
    targets: [
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
      sharedTarget("fx_rates", "insert"),
    ],
    transition: {
      prepare: "split_target_classes",
      activate: "keep_owner_absent",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "machine_twelve_data_collection",
    classification: "admin_system",
    authorization: "machine_admin",
    // Unwired server functions, not an enabled HTTP route or permission for session callers.
    entrypoints: [
      "src/lib/market-data/twelve-data-collection.ts#enqueueTwelveDataCollection",
      "src/lib/market-data/twelve-data-collection.ts#drainTwelveDataCollection",
    ],
    implementationPaths: [
      "src/lib/market-data/twelve-data-budget.ts",
      "src/lib/market-data/collection-queue.ts",
    ],
    targets: [
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_provider_reservations", "insert", "delete"),
      adminTarget("market_collection_jobs", "insert", "update", "delete"),
    ],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "admin_market_price_sync",
    classification: "mixed",
    authorization: "machine_admin",
    entrypoints: [
      "/api/admin/market/prices/sync",
      "/api/admin/market/prices/history",
    ],
    implementationPaths: [
      "src/lib/market-data/provider-budget.ts",
      "src/lib/market-data/price-sync.ts",
      "src/lib/market-data/kis-refresh-lease.ts",
      "src/lib/market-data/kis-history-cache-sync.ts",
      "src/lib/market-data/asset-price-snapshot-repository.ts",
    ],
    targets: [
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      sharedTarget("live_price_quotes", "insert", "update"),
      sharedTarget("snapshot_cutoff_price_observations", "insert", "delete"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
    ],
    transition: {
      prepare: "split_target_classes",
      activate: "keep_owner_absent",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_portfolio_live_price_sync",
    classification: "mixed",
    authorization: "server_verified_session",
    entrypoints: ["/api/portfolio/live-prices/sync"],
    implementationPaths: [
      "src/db/queries/daily-valuation-fx.ts",
      "src/lib/market-data/provider-budget.ts",
      "src/lib/market-data/collection-queue.ts",
      "src/lib/market-data/latest-close-revalidation.ts",
      "src/lib/market-data/kis-refresh-lease.ts",
      "src/lib/market-data/price-sync.ts",
      "src/lib/market-data/asset-price-snapshot-repository.ts",
      "src/lib/market-data/fx-refresh-job.ts",
      "src/db/queries/snapshot-cutoff-observations.ts",
    ],
    targets: [
      sharedTarget("daily_valuation_fx", "insert"),
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_collection_jobs", "insert", "update", "delete"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      sharedTarget("live_price_quotes", "insert", "update"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
      sharedTarget("fx_rates", "insert", "update"),
      sharedTarget("snapshot_cutoff_price_observations", "insert", "delete"),
      sharedTarget("snapshot_cutoff_fx_observations", "insert", "delete"),
    ],
    transition: {
      prepare: "split_target_classes",
      activate: "keep_owner_absent",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "session_holding_analysis_data_preparation",
    classification: "mixed",
    authorization: "server_verified_session",
    entrypoints: [
      "/portfolio/holdings#prepareHoldingAnalysisData",
      "/portfolio/first-look#prepareHoldingAnalysisData",
    ],
    implementationPaths: [
      "src/lib/market-data/provider-budget.ts",
      "src/lib/market-data/collection-queue.ts",
      "src/lib/market-data/latest-close-revalidation.ts",
      "src/lib/market-data/kis-refresh-lease.ts",
      "src/lib/market-data/kis-history-cache-sync.ts",
      "src/lib/market-data/kis-paired-history-write.ts",
      "src/lib/market-data/asset-price-snapshot-repository.ts",
    ],
    targets: [
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_collection_jobs", "insert", "update", "delete"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
      sharedTarget("cairn_market.kis_history_pairs", "insert", "update"),
    ],
    transition: {
      prepare: "split_target_classes",
      activate: "keep_owner_absent",
      freeze: "not_required",
    },
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "admin_fx_sync",
    classification: "shared_reference",
    authorization: "machine_admin",
    entrypoints: ["/api/admin/market/fx/sync"],
    implementationPaths: ["src/lib/market-data/fx-refresh-job.ts", "src/db/queries/snapshot-cutoff-observations.ts"],
    targets: [sharedTarget("fx_rates", "insert", "update"), sharedTarget("snapshot_cutoff_fx_observations", "insert", "delete")],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "admin_daily_snapshot",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: ["/api/admin/snapshots/daily"],
    implementationPaths: ["src/lib/snapshots/holdings-revision-repair.ts", "src/lib/snapshots/daily.ts"],
    targets: [userTarget("holdings_snapshot_repair_archive", "insert"),
      userTarget("daily_portfolio_snapshots", "insert", "update"),
      userTarget("daily_position_snapshots", "insert", "update", "delete"),
    ],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "cron_snapshot_retry",
    classification: "user_owned",
    authorization: "machine_admin",
    entrypoints: ["/api/cron/snapshots/retry", "/api/cron/snapshots/reconcile"],
    implementationPaths: ["src/lib/snapshots/holdings-revision-repair.ts", "src/lib/snapshots/durable-work.ts", "src/lib/snapshots/daily.ts", "src/db/queries/native-portfolio-snapshots.ts"],
    targets: [userTarget("holdings_snapshot_repair_archive", "insert"), userTarget("daily_snapshot_work", "insert", "update"), userTarget("daily_portfolio_snapshots", "insert", "update"), userTarget("daily_position_snapshots", "insert", "update", "delete")],
    transition: USER_API_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "operator_trade_after_close_confirmation",
    classification: "user_owned",
    authorization: "migration_cli",
    entrypoints: ["scripts/confirm-trade-after-close.mjs"],
    implementationPaths: ["scripts/confirm-trade-after-close.mjs"],
    targets: [
      userTarget("holdings_snapshot_repair_archive", "insert"),
      userTarget("daily_position_snapshots", "update"),
      userTarget("daily_portfolio_snapshots", "update"),
    ],
    transition: {
      prepare: "dry_run_only",
      activate: "owner_aware_repository_or_freeze",
      freeze: "freeze_without_verified_owner",
    },
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "isolated_snapshot_work_operator",
    classification: "mixed",
    authorization: "migration_cli",
    entrypoints: ["scripts/snapshot-work-operator.mjs"],
    implementationPaths: ["scripts/snapshot-work-operator.mjs"],
    targets: [userTarget("daily_snapshot_work", "update"), adminTarget("market_data_sync_runs", "insert")],
    transition: {prepare:"dry_run_only",activate:"owner_aware_repository_or_freeze",freeze:"freeze_without_verified_owner"},
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "cron_forecast_research",
    classification: "admin_system",
    authorization: "machine_admin",
    entrypoints: ["/api/cron/forecast", "/api/cron/forecast/retry", "/api/cron/forecast/source"],
    implementationPaths: ["src/lib/forecast/job.ts", "src/lib/forecast/series.ts", "src/lib/forecast/study.ts"],
    targets: [
      adminTarget("cairn_forecast.jobs", "insert", "update"),
      adminTarget("cairn_forecast.series_state", "insert", "update"),
      adminTarget("cairn_forecast.observations", "insert"),
      adminTarget("cairn_forecast.runs", "insert", "update"),
      sharedTarget("global_market_factors", "insert"),
    ],
    transition: SHARED_TRANSITION,
    canonicalOwnerRolloutScope: "not_applicable",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
  {
    id: "cron_market_cycle_controller",
    classification: "mixed",
    authorization: "machine_admin",
    entrypoints: ["/api/cron/market-cycle/run", "/api/cron/market-history/run", "/api/cron/market-reference/run"],
    implementationPaths: ["src/lib/snapshots/holdings-revision-repair.ts",
      "src/lib/market-data/provider-budget.ts",
      "src/lib/market-data/collection-queue.ts",
      "src/lib/market-data/latest-close-revalidation.ts",
      "src/lib/cron-market-cycle-run-repository.ts",
      "src/db/queries/daily-valuation-fx.ts",
      "src/lib/snapshots/durable-work.ts",
      "src/lib/market-data/core-market-factor-refresh-job.ts",
      "src/lib/market-data/fx-refresh-job.ts",
      "src/db/queries/snapshot-cutoff-observations.ts",
      "src/lib/market-data/price-sync.ts",
      "src/lib/market-data/kis-refresh-lease.ts",
      "src/lib/market-data/asset-price-snapshot-repository.ts",
      "src/lib/snapshots/daily.ts",
    ],
    targets: [userTarget("holdings_snapshot_repair_archive", "insert"),
      adminTarget("market_provider_budgets", "insert", "update"),
      adminTarget("market_collection_jobs", "insert", "update", "delete"),
      adminTarget("market_data_sync_runs", "insert", "update"),
      userTarget("daily_snapshot_work", "insert", "update"),
      sharedTarget("global_market_factors", "insert"),
      sharedTarget("fx_rates", "insert", "update"),
      sharedTarget("daily_valuation_fx", "insert"),
      sharedTarget("live_price_quotes", "insert", "update"),
      sharedTarget("snapshot_cutoff_price_observations", "insert", "delete"),
      sharedTarget("snapshot_cutoff_fx_observations", "insert", "delete"),
      sharedTarget("asset_price_snapshots", "insert", "update"),
      sharedTarget("cairn_market.kis_history_pairs", "insert", "update"),
      userTarget("daily_portfolio_snapshots", "insert", "update"),
      userTarget("daily_position_snapshots", "insert", "update", "delete"),
    ],
    transition: MIXED_TRANSITION,
    canonicalOwnerRolloutScope: "in_scope",
    canonicalOwnerHttpInput: "forbidden",
    legacyOwnerEvidence: "not_applicable",
  },
] as const satisfies readonly TenantWriterDefinition[];

function userTarget(
  table: string,
  ...operations: readonly WriterOperation[]
): WriterTarget {
  return {
    table,
    classification: "user_owned",
    operations,
    ownerPolicy: "trusted_context_required",
  };
}

function sharedTarget(
  table: string,
  ...operations: readonly WriterOperation[]
): WriterTarget {
  return {
    table,
    classification: "shared_reference",
    operations,
    ownerPolicy: "owner_forbidden",
  };
}

function adminTarget(
  table: string,
  ...operations: readonly WriterOperation[]
): WriterTarget {
  return {
    table,
    classification: "admin_system",
    operations,
    ownerPolicy: "owner_forbidden",
  };
}

function identityTarget(
  table: string,
  ...operations: readonly WriterOperation[]
): WriterTarget {
  return {
    table,
    classification: "identity_system",
    operations,
    ownerPolicy: "owner_forbidden",
  };
}
