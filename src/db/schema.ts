import {
  boolean,
  bigint,
  check,
  customType,
  date,
  decimal,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import {
  currentTenantOwns,
  tenantDatabaseRole,
} from "./tenant-rls-policy.ts";

export const appUsers = pgTable(
  "app_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    status: varchar("status", { length: 20 })
      .default("provisioning")
      .notNull(),
    role: varchar("role", { length: 20 }).default("user").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    statusCheck: check(
      "app_users_status_check",
      sql`${table.status} in ('provisioning', 'active', 'disabled')`,
    ),
    roleCheck: check(
      "app_users_role_check",
      sql`${table.role} in ('user', 'admin')`,
    ),
  }),
);

// Deliberately separate from actual holdings, quantities and transaction records.
export const investmentPlans = pgTable("investment_plans", {
  ownerUserId: uuid("owner_user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  id: uuid("id").notNull(),
  inputJson: jsonb("input_json").notNull(),
  engineVersion: varchar("engine_version", { length: 80 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  pk: primaryKey({ columns: [table.ownerUserId, table.id] }),
  ownerCreatedIdx: index("investment_plans_owner_created_idx").on(table.ownerUserId, table.createdAt),
  inputCheck: check("investment_plans_input_check", sql`jsonb_typeof(${table.inputJson}) = 'object' and octet_length(${table.inputJson}::text) <= 4096`),
  engineCheck: check("investment_plans_engine_check", sql`${table.engineVersion} in ('deficit_proportional_capped_v1', 'deficit_proportional_currency_v2')`),
  selectPolicy: pgPolicy("investment_plans_tenant_select_v1", { for: "select", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  insertPolicy: pgPolicy("investment_plans_tenant_insert_v1", { for: "insert", to: tenantDatabaseRole, withCheck: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  deletePolicy: pgPolicy("investment_plans_tenant_delete_v1", { for: "delete", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
})).enableRLS();

// Deliberately separate from actual holdings, quantities and transaction records.
export const nativeContributionPlans = pgTable("native_contribution_plans", {
  ownerUserId: uuid("owner_user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  id: uuid("id").notNull(),
  scopeKey: text("scope_key").notNull(),
  reportingCurrency: varchar("reporting_currency", { length: 3 }).notNull(),
  requestJson: jsonb("request_json").notNull(),
  documentJson: jsonb("document_json").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  pk: primaryKey({ name: "native_contribution_plans_pk", columns: [table.ownerUserId, table.id] }),
  ownerCreatedIdx: index("native_contribution_plans_owner_created_idx").on(table.ownerUserId, table.createdAt),
  currencyCheck: check("native_contribution_plans_currency_check", sql`${table.reportingCurrency} in ('KRW','USD')`),
  requestCheck: check("native_contribution_plans_request_check", sql`jsonb_typeof(${table.requestJson})='object' and octet_length(${table.requestJson}::text)<=4096`),
  documentCheck: check("native_contribution_plans_document_check", sql`jsonb_typeof(${table.documentJson})='object' and octet_length(${table.documentJson}::text)<=524288 and ${table.documentJson}->>'version'='native_contribution_plan_v1' and ${table.documentJson}->'result'->'context'->>'profitCurrency'=${table.reportingCurrency} and ${table.documentJson}->'result'->'context'->>'reportingCurrency'=${table.reportingCurrency}`),
  selectPolicy: pgPolicy("native_contribution_plans_tenant_select_v1", { for: "select", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  insertPolicy: pgPolicy("native_contribution_plans_tenant_insert_v1", { for: "insert", to: tenantDatabaseRole, withCheck: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  deletePolicy: pgPolicy("native_contribution_plans_tenant_delete_v1", { for: "delete", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
})).enableRLS();

export const contributionEffects = pgTable('contribution_effects', {
  ownerUserId: uuid('owner_user_id').notNull().references(() => appUsers.id, { onDelete: 'cascade' }),
  id: uuid('id').notNull(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  revision: integer('revision').default(0).notNull(),
  document: jsonb('document').notNull(),
  tradeIds: jsonb('trade_ids').default([]).notNull(),
}, table => ({
  pk: primaryKey({ columns: [table.ownerUserId, table.id] }),
  ownerAccountIdx: index('contribution_effects_owner_account_idx').on(table.ownerUserId, table.accountId, table.createdAt),
  revisionCheck: check('contribution_effects_revision_check', sql`${table.revision}>=0`),
  documentCheck: check('contribution_effects_document_check', sql`jsonb_typeof(${table.document})='object' and octet_length(${table.document}::text)<=524288 and ${table.document}->>'version'='contribution_effect_v1' and ${table.document}->>'accountId'=${table.accountId}::text`),
  linksCheck: check('contribution_effects_trade_ids_check', sql`jsonb_typeof(${table.tradeIds})='array' and jsonb_array_length(${table.tradeIds})<=100`),
  tenantPolicy: pgPolicy('contribution_effects_tenant_v1', { for: 'all', to: tenantDatabaseRole,
    using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()`,
    withCheck: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active() and exists(select 1 from accounts a where a.id=${table.accountId} and a.canonical_owner_user_id=${table.ownerUserId} and a.is_active)` }),
})).enableRLS();

export const portfolioDrafts = pgTable("portfolio_drafts", {
  ownerUserId: uuid("owner_user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  id: uuid("id").notNull(),
  inputJson: jsonb("input_json").notNull(),
  engineVersion: varchar("engine_version", { length: 80 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  pk: primaryKey({ columns: [table.ownerUserId, table.id] }),
  ownerCreatedIdx: index("portfolio_drafts_owner_created_idx").on(table.ownerUserId, table.createdAt),
  inputCheck: check("portfolio_drafts_input_check", sql`jsonb_typeof(${table.inputJson}) = 'object' and octet_length(${table.inputJson}::text) <= 4096`),
  engineCheck: check("portfolio_drafts_engine_check", sql`${table.engineVersion} in ('amount_composition_v1', 'amount_composition_currency_v2')`),
  selectPolicy: pgPolicy("portfolio_drafts_tenant_select_v1", { for: "select", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  insertPolicy: pgPolicy("portfolio_drafts_tenant_insert_v1", { for: "insert", to: tenantDatabaseRole, withCheck: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
  deletePolicy: pgPolicy("portfolio_drafts_tenant_delete_v1", { for: "delete", to: tenantDatabaseRole, using: sql`${currentTenantOwns(table.ownerUserId)} and investment_plan_tenant_active()` }),
})).enableRLS();

export const authIdentities = pgTable(
  "auth_identities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appUserId: uuid("app_user_id").notNull(),
    provider: varchar("provider", { length: 50 }).notNull(),
    providerSubject: varchar("provider_subject", { length: 255 }).notNull(),
    status: varchar("status", { length: 20 }).default("active").notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    appUserFk: foreignKey({
      name: "auth_identities_app_user_id_app_users_id_fk",
      columns: [table.appUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    statusCheck: check(
      "auth_identities_status_check",
      sql`${table.status} in ('active', 'disabled')`,
    ),
    providerCheck: check(
      "auth_identities_provider_check",
      sql`${table.provider} = lower(btrim(${table.provider})) and char_length(${table.provider}) > 0`,
    ),
    providerSubjectCheck: check(
      "auth_identities_provider_subject_check",
      sql`${table.providerSubject} = btrim(${table.providerSubject}) and char_length(${table.providerSubject}) > 0`,
    ),
    disabledStateCheck: check(
      "auth_identities_disabled_state_check",
      sql`(${table.status} = 'active' and ${table.disabledAt} is null) or (${table.status} = 'disabled' and ${table.disabledAt} is not null)`,
    ),
    providerSubjectUnique: uniqueIndex(
      "auth_identities_provider_subject_unique",
    ).on(table.provider, table.providerSubject),
    appUserIdx: index("auth_identities_app_user_id_idx").on(table.appUserId),
    activeAppUserProviderUnique: uniqueIndex(
      "auth_identities_active_app_user_provider_unique",
    )
      .on(table.appUserId, table.provider)
      .where(sql`${table.status} = 'active'`),
  }),
);

export const identityPairingIntents = pgTable(
  "identity_pairing_intents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authorityPolicyId: varchar("authority_policy_id", {
      length: 64,
    }).notNull(),
    targetAppUserId: uuid("target_app_user_id").notNull(),
    provider: varchar("provider", { length: 50 }).notNull(),
    claimDigestVersion: varchar("claim_digest_version", {
      length: 64,
    }).notNull(),
    claimDigest: varchar("claim_digest", { length: 96 }).notNull(),
    targetReviewPolicyId: varchar("target_review_policy_id", {
      length: 64,
    }).notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    targetAppUserFk: foreignKey({
      name: "id_pair_intents_target_app_user_fk",
      columns: [table.targetAppUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    authorityPolicyCheck: check(
      "id_pair_intents_policy_check",
      sql`${table.authorityPolicyId} = 'preissued_bootstrap_claim_authority_v1'`,
    ),
    providerCheck: check(
      "id_pair_intents_provider_check",
      sql`${table.provider} = 'neon_auth'`,
    ),
    claimDigestCheck: check(
      "id_pair_intents_claim_digest_check",
      sql`${table.claimDigestVersion} = 'bootstrap_claim_sha256_v1' and ${table.claimDigest} ~ '^bootstrap-claim-sha256-v1:[0-9a-f]{64}$'`,
    ),
    targetReviewPolicyCheck: check(
      "id_pair_intents_target_review_policy_check",
      sql`${table.targetReviewPolicyId} = 'single_provisioning_user_explicit_review_v1'`,
    ),
    lifetimeCheck: check(
      "id_pair_intents_lifetime_check",
      sql`${table.expiresAt} > ${table.issuedAt} and ${table.expiresAt} <= ${table.issuedAt} + interval '10 minutes'`,
    ),
    claimDigestUnique: uniqueIndex(
      "id_pair_intents_claim_digest_unique",
    ).on(table.claimDigest),
    targetAppUserIdx: index("id_pair_intents_target_app_user_idx").on(
      table.targetAppUserId,
    ),
  }),
);

export const identityPairingIntentEvents = pgTable(
  "identity_pairing_intent_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    identityPairingIntentId: uuid("identity_pairing_intent_id").notNull(),
    eventType: varchar("event_type", { length: 20 }).notNull(),
    authIdentityId: uuid("auth_identity_id"),
    subjectBindingVersion: varchar("subject_binding_version", {
      length: 64,
    }),
    subjectBinding: varchar("subject_binding", { length: 96 }),
    identityLinkPlannerPolicyId: varchar(
      "identity_link_planner_policy_id",
      { length: 64 },
    ),
    identityLinkPlanBindingVersion: varchar(
      "identity_link_plan_binding_version",
      { length: 64 },
    ),
    identityLinkPlanBinding: varchar("identity_link_plan_binding", {
      length: 112,
    }),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    intentFk: foreignKey({
      name: "id_pair_intent_events_intent_fk",
      columns: [table.identityPairingIntentId],
      foreignColumns: [identityPairingIntents.id],
    }).onDelete("restrict"),
    authIdentityFk: foreignKey({
      name: "id_pair_intent_events_identity_fk",
      columns: [table.authIdentityId],
      foreignColumns: [authIdentities.id],
    }).onDelete("restrict"),
    eventTypeCheck: check(
      "id_pair_intent_events_type_check",
      sql`${table.eventType} in ('consumed', 'revoked')`,
    ),
    identityStateCheck: check(
      "id_pair_intent_events_identity_state_check",
      sql`(${table.eventType} = 'consumed' and ${table.authIdentityId} is not null and ${table.subjectBindingVersion} is not null and ${table.subjectBindingVersion} = 'provider_subject_hmac_sha256_v1' and ${table.subjectBinding} is not null and ${table.subjectBinding} ~ '^hmac-sha256-v1:[0-9a-f]{64}$' and ${table.identityLinkPlannerPolicyId} is not null and ${table.identityLinkPlannerPolicyId} = 'initial_identity_link_planner_v1' and ${table.identityLinkPlanBindingVersion} is not null and ${table.identityLinkPlanBindingVersion} = 'identity_link_plan_hmac_sha256_v1' and ${table.identityLinkPlanBinding} is not null and ${table.identityLinkPlanBinding} ~ '^identity-link-plan-hmac-sha256-v1:[0-9a-f]{64}$') or (${table.eventType} = 'revoked' and ${table.authIdentityId} is null and ${table.subjectBindingVersion} is null and ${table.subjectBinding} is null and ${table.identityLinkPlannerPolicyId} is null and ${table.identityLinkPlanBindingVersion} is null and ${table.identityLinkPlanBinding} is null)`,
    ),
    terminalEventUnique: uniqueIndex(
      "id_pair_intent_events_terminal_unique",
    ).on(table.identityPairingIntentId),
    authIdentityIdx: index("id_pair_intent_events_auth_identity_idx").on(
      table.authIdentityId,
    ),
    subjectBindingIdx: index("id_pair_intent_events_subject_binding_idx").on(
      table.subjectBinding,
    ),
  }),
);

export const simulationScenarioApprovalRevisions = pgTable(
  "simulation_scenario_approval_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id").notNull(),
    portfolioPathPolicyId: varchar("portfolio_path_policy_id", {
      length: 100,
    }).notNull(),
    gate0ApprovalCommit: varchar("gate0_approval_commit", {
      length: 40,
    }).notNull(),
    scenarioId: varchar("scenario_id", { length: 100 }).notNull(),
    scenarioVersion: varchar("scenario_version", { length: 100 }).notNull(),
    approvalRevision: integer("approval_revision").notNull(),
    scenarioVectorHashVersion: varchar("scenario_vector_hash_version", {
      length: 64,
    }).notNull(),
    scenarioVectorHash: varchar("scenario_vector_hash", {
      length: 71,
    }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
    lifecycleStatus: varchar("lifecycle_status", { length: 20 }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "sim_scenario_approval_revisions_owner_user_fk",
      columns: [table.ownerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    policyIdCheck: check(
      "sim_scenario_approval_revisions_policy_id_check",
      sql`${table.portfolioPathPolicyId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'`,
    ),
    gate0CommitCheck: check(
      "sim_scenario_approval_revisions_gate0_commit_check",
      sql`${table.gate0ApprovalCommit} ~ '^[0-9a-f]{40}$'`,
    ),
    scenarioIdCheck: check(
      "sim_scenario_approval_revisions_scenario_id_check",
      sql`${table.scenarioId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'`,
    ),
    scenarioVersionCheck: check(
      "sim_scenario_approval_revisions_scenario_version_check",
      sql`${table.scenarioVersion} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'`,
    ),
    revisionCheck: check(
      "sim_scenario_approval_revisions_revision_check",
      sql`${table.approvalRevision} > 0`,
    ),
    vectorHashVersionCheck: check(
      "sim_scenario_approval_revisions_vector_hash_version_check",
      sql`${table.scenarioVectorHashVersion} = 'simulation_scenario_vector_hash_v2'`,
    ),
    vectorHashCheck: check(
      "sim_scenario_approval_revisions_vector_hash_check",
      sql`${table.scenarioVectorHash} ~ '^sha256:[0-9a-f]{64}$'`,
    ),
    lifecycleStatusCheck: check(
      "sim_scenario_approval_revisions_lifecycle_status_check",
      sql`${table.lifecycleStatus} in ('approved', 'revoked', 'superseded')`,
    ),
    terminalStateCheck: check(
      "sim_scenario_approval_revisions_terminal_state_check",
      sql`(${table.lifecycleStatus} = 'approved' and ${table.terminalAt} is null) or (${table.lifecycleStatus} in ('revoked', 'superseded') and ${table.terminalAt} is not null and ${table.terminalAt} >= ${table.approvedAt})`,
    ),
    identityRevisionUnique: uniqueIndex(
      "sim_scenario_approval_revisions_identity_revision_unique",
    ).on(
      table.ownerUserId,
      table.portfolioPathPolicyId,
      table.gate0ApprovalCommit,
      table.scenarioId,
      table.scenarioVersion,
      table.approvalRevision,
    ),
    currentUnique: uniqueIndex(
      "sim_scenario_approval_revisions_current_unique",
    )
      .on(
        table.ownerUserId,
        table.portfolioPathPolicyId,
        table.gate0ApprovalCommit,
        table.scenarioId,
        table.scenarioVersion,
      )
      .where(sql`${table.lifecycleStatus} = 'approved'`),
    tenantSelectPolicy: pgPolicy(
      "simulation_scenario_revisions_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.ownerUserId),
      },
    ),
  }),
).enableRLS();

export const simulationScenarioApprovalVectorRows = pgTable(
  "simulation_scenario_approval_vector_rows",
  {
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    ticker: varchar("ticker", { length: 50 }).notNull(),
    weightBps: integer("weight_bps").notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: "sim_scenario_approval_vector_rows_pk",
      columns: [
        table.approvalRevisionId,
        table.market,
        table.currency,
        table.ticker,
      ],
    }),
    revisionFk: foreignKey({
      name: "sim_scenario_approval_vector_rows_revision_fk",
      columns: [table.approvalRevisionId],
      foreignColumns: [simulationScenarioApprovalRevisions.id],
    }).onDelete("restrict"),
    marketCheck: check(
      "sim_scenario_approval_vector_rows_market_check",
      sql`${table.market} = lower(btrim(${table.market})) and char_length(${table.market}) > 0`,
    ),
    currencyCheck: check(
      "sim_scenario_approval_vector_rows_currency_check",
      sql`${table.currency} = upper(btrim(${table.currency})) and char_length(${table.currency}) > 0`,
    ),
    tickerCheck: check(
      "sim_scenario_approval_vector_rows_ticker_check",
      sql`${table.ticker} = upper(btrim(${table.ticker})) and char_length(${table.ticker}) > 0`,
    ),
    weightCheck: check(
      "sim_scenario_approval_vector_rows_weight_check",
      sql`${table.weightBps} between 0 and 10000`,
    ),
    tenantSelectPolicy: pgPolicy(
      "simulation_scenario_vector_rows_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: sql`exists (
          select 1
          from ${simulationScenarioApprovalRevisions}
          where ${simulationScenarioApprovalRevisions.id} = ${table.approvalRevisionId}
            and ${currentTenantOwns(simulationScenarioApprovalRevisions.ownerUserId)}
        )`,
      },
    ),
  }),
).enableRLS();

export const simulationScenarioApprovalLifecycleEvents = pgTable(
  "simulation_scenario_approval_lifecycle_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    eventSequence: integer("event_sequence").notNull(),
    auditVersion: varchar("audit_version", { length: 50 }).notNull(),
    transitionKind: varchar("transition_kind", { length: 32 }).notNull(),
    previousStatus: varchar("previous_status", { length: 20 }),
    resultingStatus: varchar("resulting_status", { length: 20 }).notNull(),
    transitionedAt: timestamp("transitioned_at", {
      withTimezone: true,
    }).notNull(),
    replacementRevisionId: uuid("replacement_revision_id"),
  },
  (table) => ({
    revisionFk: foreignKey({
      name: "sim_scenario_approval_events_revision_fk",
      columns: [table.approvalRevisionId],
      foreignColumns: [simulationScenarioApprovalRevisions.id],
    }).onDelete("restrict"),
    replacementFk: foreignKey({
      name: "sim_scenario_approval_events_replacement_fk",
      columns: [table.replacementRevisionId],
      foreignColumns: [simulationScenarioApprovalRevisions.id],
    }).onDelete("restrict"),
    revisionSequenceUnique: uniqueIndex(
      "sim_scenario_approval_events_revision_sequence_unique",
    ).on(table.approvalRevisionId, table.eventSequence),
    replacementIdx: index("sim_scenario_approval_events_replacement_idx").on(
      table.replacementRevisionId,
    ),
    sequenceCheck: check(
      "sim_scenario_approval_events_sequence_check",
      sql`${table.eventSequence} in (1, 2)`,
    ),
    auditVersionCheck: check(
      "sim_scenario_approval_events_audit_version_check",
      sql`${table.auditVersion} = 'scenario_vector_approval_audit_v1'`,
    ),
    transitionShapeCheck: check(
      "sim_scenario_approval_events_transition_shape_check",
      sql`(${table.eventSequence} = 1 and ${table.transitionKind} = 'explicit_approval' and ${table.previousStatus} is null and ${table.resultingStatus} = 'approved' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'revocation' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'revoked' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'supersession' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'superseded' and ${table.replacementRevisionId} is not null and ${table.replacementRevisionId} <> ${table.approvalRevisionId})`,
    ),
    tenantSelectPolicy: pgPolicy(
      "simulation_scenario_events_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: sql`exists (
          select 1
          from ${simulationScenarioApprovalRevisions}
          where ${simulationScenarioApprovalRevisions.id} = ${table.approvalRevisionId}
            and ${currentTenantOwns(simulationScenarioApprovalRevisions.ownerUserId)}
        )`,
      },
    ),
  }),
).enableRLS();

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    name: varchar("name", { length: 255 }).notNull(),
    ticker: varchar("ticker", { length: 50 }),
    assetType: varchar("asset_type", { length: 50 }).default("etf"),
    category: varchar("category", { length: 100 }),

    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    account: varchar("account", { length: 50 }).notNull(),
    accountId: uuid("account_id").notNull(),

    quantity: decimal("quantity", { precision: 20, scale: 6 }).notNull(),
    currentPrice: decimal("current_price", { precision: 20, scale: 4 }),
    priceSource: varchar("price_source", { length: 100 }),
    priceFetchedAt: timestamp("price_fetched_at", { withTimezone: true }),
    priceAsOf: timestamp("price_as_of", { withTimezone: true }),
    priceQuoteType: varchar("price_quote_type", { length: 50 }),
    priceStatus: varchar("price_status", { length: 50 }),
    priceError: text("price_error"),
    averageCost: decimal("average_cost", { precision: 20, scale: 4 }),
    targetWeight: decimal("target_weight", { precision: 8, scale: 4 }),

    groupId: uuid("group_id"),
    memo: text("memo"),
    description: text("description"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),

    maAssetClass: varchar("ma_asset_class", { length: 50 }),
    maRuleEnabled: boolean("ma_rule_enabled").default(true),
    ma120: decimal("ma_120", { precision: 20, scale: 4 }),
    daysAboveMa: integer("days_above_ma").default(0),
    fractionalKrwValue: decimal("fractional_krw_value", {
      precision: 20,
      scale: 4,
    }),
    fractionalAvgCost: decimal("fractional_avg_cost", {
      precision: 20,
      scale: 4,
    }),
    monthlyContribution: decimal("monthly_contribution", {
      precision: 20,
      scale: 4,
    }),
    contributionDay: integer("contribution_day"),

    createdById: varchar("created_by_id", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("assets_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    canonicalOwnerUserIdIdx: index(
      "assets_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    assetCanonicalOwnerUnique: uniqueIndex(
      "assets_id_canonical_owner_unique",
    ).on(table.id, table.canonicalOwnerUserId),
    assetAccountUnique: uniqueIndex("assets_id_account_unique").on(
      table.id,
      table.accountId,
    ),
    accountFk: foreignKey({
      name: "assets_account_fk",
      columns: [table.accountId],
      foreignColumns: [accounts.id],
    }).onDelete("restrict"),
    ownerAccountInstrumentUnique: uniqueIndex(
      "assets_owner_account_instrument_unique",
    )
      .on(
        table.canonicalOwnerUserId,
        table.accountId,
        sql`lower(btrim(${table.market}))`,
        sql`upper(btrim(${table.currency}))`,
        sql`upper(btrim(${table.ticker}))`,
      )
      .where(
        sql`${table.canonicalOwnerUserId} is not null and ${table.accountId} is not null and ${table.ticker} is not null`,
      ),
    activeAccountInstrumentIdx: index(
      "assets_active_account_instrument_idx",
    )
      .on(table.accountId, table.market, table.currency, table.ticker)
      .where(sql`${table.archivedAt} is null`),
    tenantSelectPolicy: pgPolicy("assets_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export type Asset = typeof assets.$inferSelect;
export type NewAsset = typeof assets.$inferInsert;

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),
    code: varchar("code", { length: 50 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    accountType: varchar("account_type", { length: 50 }).notNull(),
    currency: varchar("currency", { length: 10 }).default("KRW").notNull(),
    nativeState: jsonb("native_state"),
    contributionBuyHolds: jsonb("contribution_buy_holds").$type<Record<string, true>>().notNull().default({}),

    isActive: boolean("is_active").default(true).notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    nativeStateCheck: check("accounts_native_state_check", sql`${table.nativeState} is null or (${table.nativeState}->>'version' = '1' and ${table.nativeState}->>'accountId' = ${table.id}::text and octet_length(${table.nativeState}::text) <= 1000000)`),
    contributionBuyHoldsCheck: check("accounts_contribution_buy_holds_object", sql`jsonb_typeof(${table.contributionBuyHolds}) = 'object'`),
    ownerCodeUnique: uniqueIndex("accounts_owner_code_unique").on(
      table.ownerUserId,
      table.code,
    ),
    canonicalOwnerAccountUnique: uniqueIndex(
      "accounts_id_canonical_owner_unique",
    ).on(table.id, table.canonicalOwnerUserId),
    canonicalOwnerCodeUnique: uniqueIndex(
      "accounts_canonical_owner_code_unique",
    )
      .on(table.canonicalOwnerUserId, table.code)
      .where(sql`${table.canonicalOwnerUserId} is not null`),
    canonicalOwnerUserIdIdx: index(
      "accounts_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy("accounts_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const holdingOnboardingEvidence = pgTable(
  "holding_onboarding_evidence",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    accountId: uuid("account_id").notNull(),
    quantity: decimal("quantity", { precision: 20, scale: 6 }).notNull(),
    averageCost: decimal("average_cost", { precision: 20, scale: 4 }),
    currentPrice: decimal("current_price", {
      precision: 20,
      scale: 4,
    }),
    balanceDate: date("balance_date"),
    reportedReturnPct: decimal("reported_return_pct", {
      precision: 20,
      scale: 6,
    }),
    currency: varchar("currency", { length: 10 }).notNull(),
    priceSource: varchar("price_source", { length: 100 }).notNull(),
    priceAsOf: timestamp("price_as_of", { withTimezone: true }),
    policyVersion: varchar("policy_version", { length: 100 })
      .default("holding_onboarding_v1")
      .notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "holding_onboarding_evidence_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "holding_onboarding_evidence_asset_owner_fk",
      columns: [table.assetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "holding_onboarding_evidence_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "holding_onboarding_evidence_asset_account_fk",
      columns: [table.assetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    assetUnique: uniqueIndex("holding_onboarding_evidence_asset_unique").on(
      table.assetId,
    ),
    ownerUserIdIdx: index(
      "holding_onboarding_evidence_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    accountIdIdx: index("holding_onboarding_evidence_account_id_idx").on(
      table.accountId,
    ),
    quantityCheck: check(
      "holding_onboarding_evidence_quantity_check",
      sql`${table.quantity} > 0`,
    ),
    averageCostCheck: check(
      "holding_onboarding_evidence_average_cost_check",
      sql`${table.averageCost} > 0`,
    ),
    currentPriceCheck: check(
      "holding_onboarding_evidence_current_price_check",
      sql`${table.currentPrice} > 0`,
    ),
    reportedReturnCheck: check(
      "holding_onboarding_evidence_reported_return_check",
      sql`${table.reportedReturnPct} is null or ${table.reportedReturnPct} > -100`,
    ),
    currencyCheck: check(
      "holding_onboarding_evidence_currency_check",
      sql`${table.currency} = upper(btrim(${table.currency})) and char_length(${table.currency}) > 0`,
    ),
    priceSourceCheck: check(
      "holding_onboarding_evidence_price_source_check",
      sql`${table.priceSource} = btrim(${table.priceSource}) and char_length(${table.priceSource}) > 0`,
    ),
    policyVersionCheck: check(
      "holding_onboarding_evidence_policy_version_check",
      sql`${table.policyVersion} = 'holding_onboarding_v1'`,
    ),
    tenantSelectPolicy: pgPolicy(
      "holding_onboarding_evidence_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export type HoldingOnboardingEvidence =
  typeof holdingOnboardingEvidence.$inferSelect;
export type NewHoldingOnboardingEvidence =
  typeof holdingOnboardingEvidence.$inferInsert;

export const holdingStateCorrections = pgTable(
  "holding_state_corrections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    accountId: uuid("account_id").notNull(),
    previousQuantity: decimal("previous_quantity", {
      precision: 20,
      scale: 6,
    }).notNull(),
    correctedQuantity: decimal("corrected_quantity", {
      precision: 20,
      scale: 6,
    }).notNull(),
    previousAverageCost: decimal("previous_average_cost", {
      precision: 20,
      scale: 4,
    }),
    correctedAverageCost: decimal("corrected_average_cost", {
      precision: 20,
      scale: 4,
    }),
    previousAssetUpdatedAt: timestamp("previous_asset_updated_at", {
      withTimezone: true,
    }).notNull(),
    correctedAssetUpdatedAt: timestamp("corrected_asset_updated_at", {
      withTimezone: true,
    }).notNull(),
    reason: text("reason"),
    policyVersion: varchar("policy_version", { length: 100 })
      .default("holding_state_correction_v1")
      .notNull(),
    correctedAt: timestamp("corrected_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "holding_state_corrections_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "holding_state_corrections_asset_owner_fk",
      columns: [table.assetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "holding_state_corrections_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "holding_state_corrections_asset_account_fk",
      columns: [table.assetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    ownerUserIdIdx: index(
      "holding_state_corrections_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    assetCorrectedAtIdx: index(
      "holding_state_corrections_asset_corrected_at_idx",
    ).on(table.assetId, table.correctedAt),
    accountCorrectedAtIdx: index(
      "holding_state_corrections_account_corrected_at_idx",
    ).on(table.accountId, table.correctedAt),
    previousQuantityCheck: check(
      "holding_state_corrections_previous_quantity_check",
      sql`${table.previousQuantity} >= 0`,
    ),
    correctedQuantityCheck: check(
      "holding_state_corrections_corrected_quantity_check",
      sql`${table.correctedQuantity} > 0`,
    ),
    previousAverageCostCheck: check(
      "holding_state_corrections_previous_average_cost_check",
      sql`${table.previousAverageCost} is null or ${table.previousAverageCost} >= 0`,
    ),
    correctedAverageCostCheck: check(
      "holding_state_corrections_corrected_average_cost_check",
      sql`${table.correctedAverageCost} > 0`,
    ),
    timestampOrderCheck: check(
      "holding_state_corrections_timestamp_order_check",
      sql`${table.correctedAssetUpdatedAt} >= ${table.previousAssetUpdatedAt} and ${table.correctedAt} = ${table.correctedAssetUpdatedAt}`,
    ),
    reasonCheck: check(
      "holding_state_corrections_reason_check",
      sql`${table.reason} is null or (${table.reason} = btrim(${table.reason}) and char_length(${table.reason}) between 1 and 500)`,
    ),
    policyVersionCheck: check(
      "holding_state_corrections_policy_version_check",
      sql`${table.policyVersion} = 'holding_state_correction_v1'`,
    ),
    tenantSelectPolicy: pgPolicy(
      "holding_state_corrections_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export type HoldingStateCorrection =
  typeof holdingStateCorrections.$inferSelect;
export type NewHoldingStateCorrection =
  typeof holdingStateCorrections.$inferInsert;

export const holdingLifecycleEvents = pgTable(
  "holding_lifecycle_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    accountId: uuid("account_id").notNull(),
    eventType: varchar("event_type", { length: 20 }).notNull(),
    previousArchivedAt: timestamp("previous_archived_at", {
      withTimezone: true,
    }),
    resultingArchivedAt: timestamp("resulting_archived_at", {
      withTimezone: true,
    }),
    previousAssetUpdatedAt: timestamp("previous_asset_updated_at", {
      withTimezone: true,
    }).notNull(),
    resultingAssetUpdatedAt: timestamp("resulting_asset_updated_at", {
      withTimezone: true,
    }).notNull(),
    reason: text("reason"),
    policyVersion: varchar("policy_version", { length: 100 })
      .default("holding_lifecycle_v1")
      .notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "holding_lifecycle_events_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "holding_lifecycle_events_asset_owner_fk",
      columns: [table.assetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "holding_lifecycle_events_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "holding_lifecycle_events_asset_account_fk",
      columns: [table.assetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    ownerUserIdIdx: index("holding_lifecycle_events_owner_user_id_idx").on(
      table.canonicalOwnerUserId,
    ),
    assetOccurredAtIdx: index(
      "holding_lifecycle_events_asset_occurred_at_idx",
    ).on(table.assetId, table.occurredAt),
    accountOccurredAtIdx: index(
      "holding_lifecycle_events_account_occurred_at_idx",
    ).on(table.accountId, table.occurredAt),
    eventTypeCheck: check(
      "holding_lifecycle_events_event_type_check",
      sql`${table.eventType} in ('archived', 'restored')`,
    ),
    transitionShapeCheck: check(
      "holding_lifecycle_events_transition_shape_check",
      sql`(${table.eventType} = 'archived' and ${table.previousArchivedAt} is null and ${table.resultingArchivedAt} is not null) or (${table.eventType} = 'restored' and ${table.previousArchivedAt} is not null and ${table.resultingArchivedAt} is null)`,
    ),
    timestampOrderCheck: check(
      "holding_lifecycle_events_timestamp_order_check",
      sql`${table.resultingAssetUpdatedAt} >= ${table.previousAssetUpdatedAt} and ${table.occurredAt} = ${table.resultingAssetUpdatedAt}`,
    ),
    reasonCheck: check(
      "holding_lifecycle_events_reason_check",
      sql`${table.reason} is null or (${table.reason} = btrim(${table.reason}) and char_length(${table.reason}) between 1 and 500)`,
    ),
    policyVersionCheck: check(
      "holding_lifecycle_events_policy_version_check",
      sql`${table.policyVersion} = 'holding_lifecycle_v1'`,
    ),
    tenantSelectPolicy: pgPolicy("holding_lifecycle_events_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export type HoldingLifecycleEvent = typeof holdingLifecycleEvents.$inferSelect;
export type NewHoldingLifecycleEvent =
  typeof holdingLifecycleEvents.$inferInsert;

export const portfolioGroups = pgTable(
  "portfolio_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    description: text("description"),
    sortOrder: integer("sort_order").default(0).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "portfolio_groups_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    groupCanonicalOwnerUnique: uniqueIndex(
      "portfolio_groups_id_canonical_owner_unique",
    ).on(table.id, table.canonicalOwnerUserId),
    activeOwnerNameUnique: uniqueIndex(
      "portfolio_groups_active_owner_name_unique",
    )
      .on(table.canonicalOwnerUserId, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} is null`),
    canonicalOwnerUserIdIdx: index(
      "portfolio_groups_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    nameCheck: check(
      "portfolio_groups_name_check",
      sql`${table.name} = btrim(${table.name}) and char_length(${table.name}) > 0`,
    ),
    sortOrderCheck: check(
      "portfolio_groups_sort_order_check",
      sql`${table.sortOrder} >= 0`,
    ),
    archivedAtCheck: check(
      "portfolio_groups_archived_at_check",
      sql`${table.archivedAt} is null or ${table.archivedAt} >= ${table.createdAt}`,
    ),
    tenantSelectPolicy: pgPolicy("portfolio_groups_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const portfolioGroupAccountMemberships = pgTable(
  "portfolio_group_account_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    portfolioGroupId: uuid("portfolio_group_id").notNull(),
    accountId: uuid("account_id").notNull(),
    validFrom: date("valid_from").notNull(),
    validTo: date("valid_to"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "portfolio_group_account_memberships_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    groupOwnerFk: foreignKey({
      name: "portfolio_group_account_memberships_group_owner_fk",
      columns: [table.portfolioGroupId, table.canonicalOwnerUserId],
      foreignColumns: [portfolioGroups.id, portfolioGroups.canonicalOwnerUserId],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "portfolio_group_account_memberships_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    membershipStartUnique: uniqueIndex(
      "portfolio_group_account_memberships_start_unique",
    ).on(table.portfolioGroupId, table.accountId, table.validFrom),
    activeMembershipUnique: uniqueIndex(
      "portfolio_group_account_memberships_active_unique",
    )
      .on(table.portfolioGroupId, table.accountId)
      .where(sql`${table.validTo} is null`),
    ownerUserIdIdx: index(
      "portfolio_group_account_memberships_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    accountIdIdx: index(
      "portfolio_group_account_memberships_account_id_idx",
    ).on(table.accountId),
    validPeriodCheck: check(
      "portfolio_group_account_memberships_valid_period_check",
      sql`${table.validTo} is null or ${table.validTo} > ${table.validFrom}`,
    ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_group_account_memberships_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const portfolioGroupAssetMemberships = pgTable(
  "portfolio_group_asset_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    portfolioGroupId: uuid("portfolio_group_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    validFrom: date("valid_from").notNull(),
    validTo: date("valid_to"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "portfolio_group_asset_memberships_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    groupOwnerFk: foreignKey({
      name: "portfolio_group_asset_memberships_group_owner_fk",
      columns: [table.portfolioGroupId, table.canonicalOwnerUserId],
      foreignColumns: [portfolioGroups.id, portfolioGroups.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "portfolio_group_asset_memberships_asset_owner_fk",
      columns: [table.assetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    membershipStartUnique: uniqueIndex(
      "portfolio_group_asset_memberships_start_unique",
    ).on(table.portfolioGroupId, table.assetId, table.validFrom),
    activeMembershipUnique: uniqueIndex(
      "portfolio_group_asset_memberships_active_unique",
    )
      .on(table.portfolioGroupId, table.assetId)
      .where(sql`${table.validTo} is null`),
    ownerUserIdIdx: index(
      "portfolio_group_asset_memberships_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    assetIdIdx: index("portfolio_group_asset_memberships_asset_id_idx").on(
      table.assetId,
    ),
    validPeriodCheck: check(
      "portfolio_group_asset_memberships_valid_period_check",
      sql`${table.validTo} is null or ${table.validTo} > ${table.validFrom}`,
    ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_group_asset_memberships_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export type PortfolioGroup = typeof portfolioGroups.$inferSelect;
export type NewPortfolioGroup = typeof portfolioGroups.$inferInsert;
export type PortfolioGroupAccountMembership =
  typeof portfolioGroupAccountMemberships.$inferSelect;
export type NewPortfolioGroupAccountMembership =
  typeof portfolioGroupAccountMemberships.$inferInsert;
export type PortfolioGroupAssetMembership =
  typeof portfolioGroupAssetMemberships.$inferSelect;
export type NewPortfolioGroupAssetMembership =
  typeof portfolioGroupAssetMemberships.$inferInsert;

export const targetPolicyApprovalRevisions = pgTable(
  "target_policy_approval_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id").notNull(),
    accountId: uuid("account_id").notNull(),
    policyId: varchar("policy_id", { length: 100 }).notNull(),
    policyVersion: varchar("policy_version", { length: 100 }).notNull(),
    approvalRevision: integer("approval_revision").notNull(),
    effectiveServiceDate: date("effective_service_date").notNull(),
    universeHash: varchar("universe_hash", { length: 71 }).notNull(),
    vectorHash: varchar("vector_hash", { length: 71 }).notNull(),
    approvalEvidenceRef: varchar("approval_evidence_ref", {
      length: 200,
    }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
    lifecycleStatus: varchar("lifecycle_status", { length: 20 }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "target_policy_revisions_owner_user_fk",
      columns: [table.ownerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "target_policy_revisions_account_owner_fk",
      columns: [table.accountId, table.ownerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    policyIdCheck: check(
      "target_policy_revisions_policy_id_check",
      sql`${table.policyId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'`,
    ),
    policyVersionCheck: check(
      "target_policy_revisions_version_check",
      sql`${table.policyVersion} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'`,
    ),
    revisionCheck: check(
      "target_policy_revisions_revision_check",
      sql`${table.approvalRevision} > 0`,
    ),
    universeHashCheck: check(
      "target_policy_revisions_universe_hash_check",
      sql`${table.universeHash} ~ '^sha256:[0-9a-f]{64}$'`,
    ),
    vectorHashCheck: check(
      "target_policy_revisions_vector_hash_check",
      sql`${table.vectorHash} ~ '^sha256:[0-9a-f]{64}$'`,
    ),
    approvalEvidenceRefCheck: check(
      "target_policy_revisions_evidence_ref_check",
      sql`${table.approvalEvidenceRef} ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'`,
    ),
    lifecycleStatusCheck: check(
      "target_policy_revisions_status_check",
      sql`${table.lifecycleStatus} in ('approved', 'revoked', 'superseded')`,
    ),
    terminalStateCheck: check(
      "target_policy_revisions_terminal_state_check",
      sql`(${table.lifecycleStatus} = 'approved' and ${table.terminalAt} is null) or (${table.lifecycleStatus} in ('revoked', 'superseded') and ${table.terminalAt} is not null and ${table.terminalAt} >= ${table.approvedAt})`,
    ),
    identityRevisionUnique: uniqueIndex(
      "target_policy_revisions_identity_revision_unique",
    ).on(
      table.ownerUserId,
      table.accountId,
      table.policyId,
      table.policyVersion,
      table.approvalRevision,
    ),
    currentApprovedUnique: uniqueIndex(
      "target_policy_revisions_current_unique",
    )
      .on(table.ownerUserId, table.accountId, table.policyId)
      .where(sql`${table.lifecycleStatus} = 'approved'`),
    tenantSelectPolicy: pgPolicy("target_policy_revisions_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.ownerUserId),
    }),
  }),
).enableRLS();

export const targetPolicyApprovalVectorRows = pgTable(
  "target_policy_approval_vector_rows",
  {
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    ticker: varchar("ticker", { length: 50 }).notNull(),
    targetWeightBps: integer("target_weight_bps").notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: "target_policy_vector_rows_pk",
      columns: [
        table.approvalRevisionId,
        table.market,
        table.currency,
        table.ticker,
      ],
    }),
    revisionFk: foreignKey({
      name: "target_policy_vector_rows_revision_fk",
      columns: [table.approvalRevisionId],
      foreignColumns: [targetPolicyApprovalRevisions.id],
    }).onDelete("restrict"),
    marketCheck: check(
      "target_policy_vector_rows_market_check",
      sql`${table.market} = lower(btrim(${table.market})) and char_length(${table.market}) > 0`,
    ),
    currencyCheck: check(
      "target_policy_vector_rows_currency_check",
      sql`${table.currency} = upper(btrim(${table.currency})) and char_length(${table.currency}) > 0`,
    ),
    tickerCheck: check(
      "target_policy_vector_rows_ticker_check",
      sql`${table.ticker} = upper(btrim(${table.ticker})) and char_length(${table.ticker}) > 0`,
    ),
    targetWeightCheck: check(
      "target_policy_vector_rows_weight_check",
      sql`${table.targetWeightBps} between 0 and 10000`,
    ),
    tenantSelectPolicy: pgPolicy(
      "target_policy_vector_rows_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: sql`exists (
          select 1
          from ${targetPolicyApprovalRevisions}
          where ${targetPolicyApprovalRevisions.id} = ${table.approvalRevisionId}
            and ${currentTenantOwns(targetPolicyApprovalRevisions.ownerUserId)}
        )`,
      },
    ),
  }),
).enableRLS();

export const targetPolicyApprovalLifecycleEvents = pgTable(
  "target_policy_approval_lifecycle_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    eventSequence: integer("event_sequence").notNull(),
    auditVersion: varchar("audit_version", { length: 50 }).notNull(),
    transitionKind: varchar("transition_kind", { length: 32 }).notNull(),
    previousStatus: varchar("previous_status", { length: 20 }),
    resultingStatus: varchar("resulting_status", { length: 20 }).notNull(),
    transitionedAt: timestamp("transitioned_at", {
      withTimezone: true,
    }).notNull(),
    replacementRevisionId: uuid("replacement_revision_id"),
  },
  (table) => ({
    revisionFk: foreignKey({
      name: "target_policy_events_revision_fk",
      columns: [table.approvalRevisionId],
      foreignColumns: [targetPolicyApprovalRevisions.id],
    }).onDelete("restrict"),
    replacementFk: foreignKey({
      name: "target_policy_events_replacement_fk",
      columns: [table.replacementRevisionId],
      foreignColumns: [targetPolicyApprovalRevisions.id],
    }).onDelete("restrict"),
    revisionSequenceUnique: uniqueIndex(
      "target_policy_events_revision_sequence_unique",
    ).on(table.approvalRevisionId, table.eventSequence),
    replacementIdx: index("target_policy_events_replacement_idx").on(
      table.replacementRevisionId,
    ),
    sequenceCheck: check(
      "target_policy_events_sequence_check",
      sql`${table.eventSequence} in (1, 2)`,
    ),
    auditVersionCheck: check(
      "target_policy_events_audit_version_check",
      sql`${table.auditVersion} = 'target_policy_approval_audit_v1'`,
    ),
    transitionShapeCheck: check(
      "target_policy_events_transition_shape_check",
      sql`(${table.eventSequence} = 1 and ${table.transitionKind} = 'explicit_approval' and ${table.previousStatus} is null and ${table.resultingStatus} = 'approved' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'revocation' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'revoked' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'supersession' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'superseded' and ${table.replacementRevisionId} is not null and ${table.replacementRevisionId} <> ${table.approvalRevisionId})`,
    ),
    tenantSelectPolicy: pgPolicy(
      "target_policy_events_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: sql`exists (
          select 1
          from ${targetPolicyApprovalRevisions}
          where ${targetPolicyApprovalRevisions.id} = ${table.approvalRevisionId}
            and ${currentTenantOwns(targetPolicyApprovalRevisions.ownerUserId)}
        )`,
      },
    ),
  }),
).enableRLS();

export const portfolioTargetPolicyRevisions = pgTable(
  "portfolio_target_policy_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    scopeKind: varchar("scope_kind", { length: 24 }).notNull(),
    scopeAccountId: uuid("scope_account_id"),
    scopePortfolioGroupId: uuid("scope_portfolio_group_id"),
    policyVersion: varchar("policy_version", { length: 100 }).notNull(),
    approvalRevision: integer("approval_revision").notNull(),
    effectiveServiceDate: date("effective_service_date").notNull(),
    universeHash: varchar("universe_hash", { length: 71 }).notNull(),
    vectorHash: varchar("vector_hash", { length: 71 }).notNull(),
    authoritySource: varchar("authority_source", { length: 64 }).notNull(),
    lifecycleStatus: varchar("lifecycle_status", { length: 20 }).notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
  },
  (table) => ({
    ownerUserFk: foreignKey({
      name: "portfolio_target_revisions_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    scopeAccountOwnerFk: foreignKey({
      name: "portfolio_target_revisions_account_owner_fk",
      columns: [table.scopeAccountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    scopeGroupOwnerFk: foreignKey({
      name: "portfolio_target_revisions_group_owner_fk",
      columns: [table.scopePortfolioGroupId, table.canonicalOwnerUserId],
      foreignColumns: [portfolioGroups.id, portfolioGroups.canonicalOwnerUserId],
    }).onDelete("restrict"),
    revisionOwnerUnique: uniqueIndex(
      "portfolio_target_revisions_id_owner_unique",
    ).on(table.id, table.canonicalOwnerUserId),
    scopeKindCheck: check(
      "portfolio_target_revisions_scope_kind_check",
      sql`${table.scopeKind} in ('all', 'account', 'portfolio_group')`,
    ),
    scopeShapeCheck: check(
      "portfolio_target_revisions_scope_shape_check",
      sql`(${table.scopeKind} = 'all' and ${table.scopeAccountId} is null and ${table.scopePortfolioGroupId} is null) or (${table.scopeKind} = 'account' and ${table.scopeAccountId} is not null and ${table.scopePortfolioGroupId} is null) or (${table.scopeKind} = 'portfolio_group' and ${table.scopeAccountId} is null and ${table.scopePortfolioGroupId} is not null)`,
    ),
    policyVersionCheck: check(
      "portfolio_target_revisions_policy_version_check",
      sql`${table.policyVersion} in ('portfolio_target_policy_v1', 'portfolio_target_policy_v2')`,
    ),
    approvalRevisionCheck: check(
      "portfolio_target_revisions_revision_check",
      sql`${table.approvalRevision} > 0`,
    ),
    universeHashCheck: check(
      "portfolio_target_revisions_universe_hash_check",
      sql`${table.universeHash} ~ '^sha256:[0-9a-f]{64}$'`,
    ),
    vectorHashCheck: check(
      "portfolio_target_revisions_vector_hash_check",
      sql`${table.vectorHash} ~ '^sha256:[0-9a-f]{64}$'`,
    ),
    authoritySourceCheck: check(
      "portfolio_target_revisions_authority_check",
      sql`${table.authoritySource} = 'session_user_explicit_v1'`,
    ),
    lifecycleStatusCheck: check(
      "portfolio_target_revisions_status_check",
      sql`${table.lifecycleStatus} in ('approved', 'revoked', 'superseded')`,
    ),
    terminalStateCheck: check(
      "portfolio_target_revisions_terminal_state_check",
      sql`(${table.lifecycleStatus} = 'approved' and ${table.terminalAt} is null) or (${table.lifecycleStatus} in ('revoked', 'superseded') and ${table.terminalAt} is not null and ${table.terminalAt} >= ${table.approvedAt})`,
    ),
    allRevisionUnique: uniqueIndex(
      "portfolio_target_revisions_all_revision_unique",
    )
      .on(table.canonicalOwnerUserId, table.approvalRevision)
      .where(sql`${table.scopeKind} = 'all'`),
    accountRevisionUnique: uniqueIndex(
      "portfolio_target_revisions_account_revision_unique",
    )
      .on(
        table.canonicalOwnerUserId,
        table.scopeAccountId,
        table.approvalRevision,
      )
      .where(sql`${table.scopeKind} = 'account'`),
    groupRevisionUnique: uniqueIndex(
      "portfolio_target_revisions_group_revision_unique",
    )
      .on(
        table.canonicalOwnerUserId,
        table.scopePortfolioGroupId,
        table.approvalRevision,
      )
      .where(sql`${table.scopeKind} = 'portfolio_group'`),
    currentAllUnique: uniqueIndex("portfolio_target_current_all_unique")
      .on(table.canonicalOwnerUserId)
      .where(
        sql`${table.scopeKind} = 'all' and ${table.lifecycleStatus} = 'approved'`,
      ),
    currentAccountUnique: uniqueIndex(
      "portfolio_target_current_account_unique",
    )
      .on(table.canonicalOwnerUserId, table.scopeAccountId)
      .where(
        sql`${table.scopeKind} = 'account' and ${table.lifecycleStatus} = 'approved'`,
      ),
    currentGroupUnique: uniqueIndex("portfolio_target_current_group_unique")
      .on(table.canonicalOwnerUserId, table.scopePortfolioGroupId)
      .where(
        sql`${table.scopeKind} = 'portfolio_group' and ${table.lifecycleStatus} = 'approved'`,
      ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_target_policy_revisions_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const portfolioTargetPolicyRows = pgTable(
  "portfolio_target_policy_rows",
  {
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    accountId: uuid("account_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    assetName: varchar("asset_name", { length: 255 }).notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    ticker: varchar("ticker", { length: 50 }),
    buyability: varchar("buyability", { length: 32 }).notNull(),
    targetWeightBps: integer("target_weight_bps").notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: "portfolio_target_policy_rows_pk",
      columns: [table.approvalRevisionId, table.assetId],
    }),
    revisionOwnerFk: foreignKey({
      name: "portfolio_target_rows_revision_owner_fk",
      columns: [table.approvalRevisionId, table.canonicalOwnerUserId],
      foreignColumns: [
        portfolioTargetPolicyRevisions.id,
        portfolioTargetPolicyRevisions.canonicalOwnerUserId,
      ],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "portfolio_target_rows_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "portfolio_target_rows_asset_owner_fk",
      columns: [table.assetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "portfolio_target_rows_asset_account_fk",
      columns: [table.assetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    ownerIdx: index("portfolio_target_rows_owner_idx").on(
      table.canonicalOwnerUserId,
    ),
    accountIdx: index("portfolio_target_rows_account_idx").on(table.accountId),
    assetIdx: index("portfolio_target_rows_asset_idx").on(table.assetId),
    assetNameCheck: check(
      "portfolio_target_rows_asset_name_check",
      sql`${table.assetName} = btrim(${table.assetName}) and char_length(${table.assetName}) > 0`,
    ),
    marketCheck: check(
      "portfolio_target_rows_market_check",
      sql`${table.market} = lower(btrim(${table.market})) and char_length(${table.market}) > 0`,
    ),
    currencyCheck: check(
      "portfolio_target_rows_currency_check",
      sql`${table.currency} = upper(btrim(${table.currency})) and char_length(${table.currency}) > 0`,
    ),
    tickerCheck: check(
      "portfolio_target_rows_ticker_check",
      sql`${table.ticker} is null or (${table.ticker} = upper(btrim(${table.ticker})) and char_length(${table.ticker}) > 0)`,
    ),
    buyabilityCheck: check(
      "portfolio_target_rows_buyability_check",
      sql`${table.buyability} in ('buyable', 'not_buyable', 'tickerless', 'unsupported_market', 'unsupported_currency')`,
    ),
    targetWeightCheck: check(
      "portfolio_target_rows_weight_check",
      sql`${table.targetWeightBps} between 0 and 10000`,
    ),
    positiveTargetBuyabilityCheck: check(
      "portfolio_target_rows_positive_buyability_check",
      sql`${table.targetWeightBps} = 0 or ${table.buyability} = 'buyable'`,
    ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_target_policy_rows_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const portfolioTargetPlanRows = pgTable(
  "portfolio_target_plan_rows",
  {
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    accountId: uuid("account_id").notNull(),
    planRowId: uuid("plan_row_id").notNull(),
    originAssetId: uuid("origin_asset_id"),
    assetType: varchar("asset_type", { length: 30 }),
    assetName: varchar("asset_name", { length: 255 }).notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    ticker: varchar("ticker", { length: 50 }),
    buyability: varchar("buyability", { length: 32 }).notNull(),
    targetWeightBps: integer("target_weight_bps").notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: "portfolio_target_plan_rows_pk",
      columns: [table.approvalRevisionId, table.planRowId],
    }),
    revisionOwnerFk: foreignKey({
      name: "portfolio_target_plan_revision_owner_fk",
      columns: [table.approvalRevisionId, table.canonicalOwnerUserId],
      foreignColumns: [
        portfolioTargetPolicyRevisions.id,
        portfolioTargetPolicyRevisions.canonicalOwnerUserId,
      ],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "portfolio_target_plan_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetOwnerFk: foreignKey({
      name: "portfolio_target_plan_asset_owner_fk",
      columns: [table.originAssetId, table.canonicalOwnerUserId],
      foreignColumns: [assets.id, assets.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "portfolio_target_plan_asset_account_fk",
      columns: [table.originAssetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    instrumentUnique: uniqueIndex("portfolio_target_plan_instrument_unique").on(table.approvalRevisionId,table.accountId,table.market,table.currency,table.ticker).where(sql`${table.ticker} is not null`),
    candidateIdentityCheck: check("portfolio_target_plan_candidate_check",sql`${table.originAssetId} is not null or (${table.ticker} is not null and (${table.market},${table.currency}) in (('korea','KRW'),('us','USD')))`),
    ownerIdx: index("portfolio_target_plan_owner_idx").on(
      table.canonicalOwnerUserId,
    ),
    accountIdx: index("portfolio_target_plan_account_idx").on(table.accountId),
    assetIdx: index("portfolio_target_plan_asset_idx").on(table.originAssetId),
    assetNameCheck: check(
      "portfolio_target_plan_asset_name_check",
      sql`${table.assetName} = btrim(${table.assetName}) and char_length(${table.assetName}) > 0`,
    ),
    marketCheck: check(
      "portfolio_target_plan_market_check",
      sql`${table.market} = lower(btrim(${table.market})) and char_length(${table.market}) > 0`,
    ),
    currencyCheck: check(
      "portfolio_target_plan_currency_check",
      sql`${table.currency} = upper(btrim(${table.currency})) and char_length(${table.currency}) > 0`,
    ),
    tickerCheck: check(
      "portfolio_target_plan_ticker_check",
      sql`${table.ticker} is null or (${table.ticker} = upper(btrim(${table.ticker})) and char_length(${table.ticker}) > 0)`,
    ),
    buyabilityCheck: check(
      "portfolio_target_plan_buyability_check",
      sql`${table.buyability} in ('buyable', 'not_buyable', 'tickerless', 'unsupported_market', 'unsupported_currency')`,
    ),
    targetWeightCheck: check(
      "portfolio_target_plan_weight_check",
      sql`${table.targetWeightBps} between 0 and 10000`,
    ),
    positiveTargetBuyabilityCheck: check(
      "portfolio_target_plan_positive_buyability_check",
      sql`${table.targetWeightBps} = 0 or ${table.buyability} = 'buyable'`,
    ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_target_plan_rows_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const portfolioTargetPolicyLifecycleEvents = pgTable(
  "portfolio_target_policy_lifecycle_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
    approvalRevisionId: uuid("approval_revision_id").notNull(),
    eventSequence: integer("event_sequence").notNull(),
    auditVersion: varchar("audit_version", { length: 64 }).notNull(),
    transitionKind: varchar("transition_kind", { length: 32 }).notNull(),
    previousStatus: varchar("previous_status", { length: 20 }),
    resultingStatus: varchar("resulting_status", { length: 20 }).notNull(),
    transitionedAt: timestamp("transitioned_at", { withTimezone: true }).notNull(),
    replacementRevisionId: uuid("replacement_revision_id"),
  },
  (table) => ({
    revisionOwnerFk: foreignKey({
      name: "portfolio_target_events_revision_owner_fk",
      columns: [table.approvalRevisionId, table.canonicalOwnerUserId],
      foreignColumns: [
        portfolioTargetPolicyRevisions.id,
        portfolioTargetPolicyRevisions.canonicalOwnerUserId,
      ],
    }).onDelete("restrict"),
    replacementOwnerFk: foreignKey({
      name: "portfolio_target_events_replacement_owner_fk",
      columns: [table.replacementRevisionId, table.canonicalOwnerUserId],
      foreignColumns: [
        portfolioTargetPolicyRevisions.id,
        portfolioTargetPolicyRevisions.canonicalOwnerUserId,
      ],
    }).onDelete("restrict"),
    revisionSequenceUnique: uniqueIndex(
      "portfolio_target_events_revision_sequence_unique",
    ).on(table.approvalRevisionId, table.eventSequence),
    ownerIdx: index("portfolio_target_events_owner_idx").on(
      table.canonicalOwnerUserId,
    ),
    replacementIdx: index("portfolio_target_events_replacement_idx").on(
      table.replacementRevisionId,
    ),
    sequenceCheck: check(
      "portfolio_target_events_sequence_check",
      sql`${table.eventSequence} in (1, 2)`,
    ),
    auditVersionCheck: check(
      "portfolio_target_events_audit_version_check",
      sql`${table.auditVersion} = 'portfolio_target_policy_audit_v1'`,
    ),
    transitionShapeCheck: check(
      "portfolio_target_events_transition_shape_check",
      sql`(${table.eventSequence} = 1 and ${table.transitionKind} = 'explicit_approval' and ${table.previousStatus} is null and ${table.resultingStatus} = 'approved' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'revocation' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'revoked' and ${table.replacementRevisionId} is null) or (${table.eventSequence} = 2 and ${table.transitionKind} = 'supersession' and ${table.previousStatus} = 'approved' and ${table.resultingStatus} = 'superseded' and ${table.replacementRevisionId} is not null and ${table.replacementRevisionId} <> ${table.approvalRevisionId})`,
    ),
    tenantSelectPolicy: pgPolicy(
      "portfolio_target_policy_events_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const assetGroups = pgTable(
  "asset_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),
    name: varchar("name", { length: 100 }).notNull(),
    targetWeight: decimal("target_weight", { precision: 8, scale: 4 }),

    description: text("description"),
    color: varchar("color", { length: 20 }),

    isActive: boolean("is_active").default(true).notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),

    fxExempt: boolean("fx_exempt").default(false).notNull(),
    maExempt: boolean("ma_exempt").default(false).notNull(),
    executionMode: varchar("execution_mode", { length: 50 })
      .default("gap_first")
      .notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "asset_groups_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    ownerNameUnique: uniqueIndex("asset_groups_owner_name_unique").on(
      table.ownerUserId,
      table.name,
    ),
    canonicalOwnerUserIdIdx: index(
      "asset_groups_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy("asset_groups_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const assetGroupMembers = pgTable(
  "asset_group_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),
    groupId: uuid("group_id").notNull(),
    assetId: uuid("asset_id").notNull(),

    priority: integer("priority"),
    allocationRatio: decimal("allocation_ratio", { precision: 8, scale: 4 }),
    sortOrder: integer("sort_order").default(0).notNull(),
    isActive: boolean("is_active").default(true).notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    groupAssetUnique: uniqueIndex("asset_group_members_group_asset_unique").on(
      table.groupId,
      table.assetId,
    ),
    canonicalOwnerUserIdIdx: index(
      "asset_group_members_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy("asset_group_members_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const dailyValuationFx = pgTable("daily_valuation_fx", {
  id: uuid("id").defaultRandom().primaryKey(),
  serviceDate: date("service_date").notNull(),
  baseCurrency: varchar("base_currency", { length: 3 }).notNull(),
  quoteCurrency: varchar("quote_currency", { length: 3 }).notNull(),
  referenceDate: date("reference_date").notNull(),
  rate: decimal("rate", { precision: 20, scale: 6 }).notNull(),
  krwPerEur: decimal("krw_per_eur", { precision: 20, scale: 8 }).notNull(),
  usdPerEur: decimal("usd_per_eur", { precision: 20, scale: 8 }).notNull(),
  source: text("source").notNull(),
  policy: text("policy").notNull(),
  evidenceKind: text("evidence_kind").$type<"closing_reference" | "historical_reconstruction">().notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
}, t => [
  unique("daily_valuation_fx_day_pair").on(t.serviceDate, t.baseCurrency, t.quoteCurrency),
  check("daily_valuation_fx_pair", sql`${t.baseCurrency}='USD' and ${t.quoteCurrency}='KRW'`),
  check("daily_valuation_fx_reference", sql`${t.referenceDate} between ${t.serviceDate}-7 and ${t.serviceDate}-1`),
  check("daily_valuation_fx_cross", sql`${t.krwPerEur}>0 and ${t.krwPerEur}<'Infinity'::numeric and ${t.usdPerEur}>0 and ${t.usdPerEur}<'Infinity'::numeric and ${t.rate}>0 and ${t.rate}=round(${t.krwPerEur}/nullif(${t.usdPerEur},0),2)`),
  check("daily_valuation_fx_source", sql`${t.source}='ecb_eur_cross' and ${t.policy}='ecb-eur-cross-2dp-prev-market-day-v1'`),
  check("daily_valuation_fx_kind", sql`${t.evidenceKind} in ('closing_reference','historical_reconstruction')`),
  check("daily_valuation_fx_time", sql`${t.fetchedAt} >= (${t.serviceDate} + time '07:00') at time zone 'Asia/Seoul'`),
]).enableRLS();

export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    rateDate: date("date").notNull(),
    usdKrw: decimal("usdkrw", { precision: 20, scale: 6 }).notNull(),
    // Nullable for legacy records: collection time is not observation time.
    observedAt: timestamp("observed_at", { withTimezone: true }),
    rateKind: varchar("rate_kind", { length: 30 }),
    source: varchar("source", { length: 100 }),
    status: varchar("status", { length: 50 }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    isSample: boolean("is_sample").default(false).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("fx_rates_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    rateDateIdx: index("fx_rates_date_idx").on(table.rateDate),
    evidenceCheck: check("fx_rates_observation_check", sql`${table.observedAt} is null or (${table.fetchedAt} is not null and ${table.observedAt} <= ${table.fetchedAt} and ${table.rateKind} is not null and ${table.rateKind} in ('spot', 'daily_reference'))`),
  }),
);

export const assetPriceSnapshots = pgTable(
  "asset_price_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    priceDate: date("date").notNull(),
    ticker: varchar("ticker", { length: 50 }).notNull(),
    assetId: uuid("asset_id"),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    closePrice: decimal("close_price", { precision: 28, scale: 12 }).notNull(),
    adjustedClosePrice: decimal("adjusted_close_price", {
      precision: 28,
      scale: 12,
    }),
    adjustedCloseBasis: varchar("adjusted_close_basis", { length: 50 }),
    adjustedCloseProvider: varchar("adjusted_close_provider", { length: 50 }),
    adjustedCloseSource: varchar("adjusted_close_source", { length: 100 }),
    adjustedCloseFetchedAt: timestamp("adjusted_close_fetched_at", {
      withTimezone: true,
    }),
    closePriceKrw: decimal("close_price_krw", { precision: 28, scale: 12 }),
    fxRate: decimal("fx_rate", { precision: 20, scale: 6 }),
    source: varchar("source", { length: 100 }),
    providerSymbol: varchar("provider_symbol", { length: 100 }),
    providerExchange: varchar("provider_exchange", { length: 50 }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    isSample: boolean("is_sample").default(false).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "asset_price_snapshots_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    instrumentDateUnique: uniqueIndex(
      "asset_price_snapshots_instrument_date_unique",
    ).on(table.market, table.currency, table.ticker, table.priceDate),
    priceDateIdx: index("asset_price_snapshots_date_idx").on(table.priceDate),
    assetDateIdx: index("asset_price_snapshots_asset_date_idx").on(
      table.assetId,
      table.priceDate,
    ),
    normalizedInstrumentDateIdx: index(
      "asset_price_snapshots_normalized_instrument_date_idx",
    ).on(
      sql`lower(trim(${table.market}))`,
      sql`upper(trim(${table.currency}))`,
      sql`upper(trim(${table.ticker}))`,
      table.priceDate,
    ),
  }),
);

export const marketDataSyncRuns = pgTable(
  "market_data_sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    jobType: varchar("job_type", { length: 100 }).notNull(),
    mode: varchar("mode", { length: 50 }),
    status: varchar("status", { length: 50 }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    source: varchar("source", { length: 100 }),

    requestedCount: integer("requested_count"),
    successCount: integer("success_count"),
    failedCount: integer("failed_count"),
    skippedCount: integer("skipped_count"),

    metadataJson: jsonb("metadata_json"),
    error: text("error"),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    jobStartedIdx: index("market_data_sync_runs_job_started_idx").on(
      table.jobType,
      table.startedAt,
    ),
    statusStartedIdx: index("market_data_sync_runs_status_started_idx").on(
      table.status,
      table.startedAt,
    ),
  }),
);

// Server-only operational state. No tenant SELECT policy or browser grants.
export const marketCollectionJobs = pgTable("market_collection_jobs", {
  key: varchar("key", { length: 200 }).primaryKey(),
  kind: varchar("kind", { length: 10 }).notNull(),
  ticker: varchar("ticker", { length: 50 }).notNull(),
  market: varchar("market", { length: 20 }).notNull(),
  currency: varchar("currency", { length: 10 }).notNull(),
  startDate: date("start_date"), endDate: date("end_date"),
  status: varchar("status", { length: 10 }).default("pending").notNull(),
  enqueuedAt: timestamp("enqueued_at", { withTimezone: true }).defaultNow().notNull(),
  availableAt: timestamp("available_at", { withTimezone: true }).defaultNow().notNull(),
  leasedUntil: timestamp("leased_until", { withTimezone: true }),
  claimToken: uuid("claim_token"), attempts: integer("attempts").default(0).notNull(),
  requestCount: integer("request_count").default(1).notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  lastCode: varchar("last_code", { length: 50 }),
}, (table) => ({
  pendingIdx: index("market_collection_jobs_pending_idx").on(table.status, table.availableAt, table.enqueuedAt),
  stateCheck: check("market_collection_jobs_state_check", sql`${table.status} in ('pending','running','done','failed') and ${table.attempts} >= 0 and ${table.requestCount} >= 1`),
  identityCheck: check("market_collection_jobs_identity_check", sql`${table.kind} in ('live','history','fx') and ((${table.market}='korea' and ${table.currency}='KRW') or (${table.market}='us' and ${table.currency}='USD'))`),
  datesCheck: check("market_collection_jobs_dates_check", sql`(${table.kind}='history' and ${table.startDate} is not null and ${table.endDate} is not null and ${table.endDate} >= ${table.startDate}) or (${table.kind}<>'history' and ${table.startDate} is null and ${table.endDate} is null)`),
})).enableRLS();

export const marketProviderBudgets = pgTable("market_provider_budgets", {
  scopeHash: varchar("scope_hash", { length: 64 }).primaryKey(),
  provider: varchar("provider", { length: 20 }).default("kis").notNull(),
  windowCredits: integer("window_credits").default(0).notNull(),
  creditCount: bigint("credit_count", { mode: "number" }).default(0).notNull(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).defaultNow().notNull(),
  windowRequests: integer("window_requests").default(0).notNull(),
  nextAllowedAt: timestamp("next_allowed_at", { withTimezone: true }).defaultNow().notNull(),
  tokenNextAllowedAt: timestamp("token_next_allowed_at", { withTimezone: true }).defaultNow().notNull(),
  blockedUntil: timestamp("blocked_until", { withTimezone: true }).defaultNow().notNull(),
  failureCount: integer("failure_count").default(0).notNull(),
  requestCount: integer("request_count").default(0).notNull(),
  limitedCount: integer("limited_count").default(0).notNull(),
  lastCode: varchar("last_code", { length: 40 }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  countsCheck: check("market_provider_budgets_counts_check", sql`${table.windowRequests} >= 0 and ${table.failureCount} >= 0 and ${table.requestCount} >= 0 and ${table.limitedCount} >= 0`),
  creditsCheck: check("market_provider_budgets_credits_check", sql`${table.windowCredits} >= 0 and ${table.creditCount} >= 0 and ${table.provider} in ('kis','twelve_data')`),
})).enableRLS();

export const marketProviderReservations = pgTable("market_provider_reservations", {
  scopeHash: varchar("scope_hash", { length: 64 }).notNull().references(() => marketProviderBudgets.scopeHash),
  reservationId: varchar("reservation_id", { length: 64 }).notNull(),
  httpRequests: integer("http_requests").notNull(),
  apiCredits: integer("api_credits").notNull(),
  reservedAt: timestamp("reserved_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.scopeHash, table.reservationId] }),
  countsCheck: check("market_provider_reservations_counts_check", sql`${table.httpRequests} > 0 and ${table.apiCredits} > 0`),
  ageIdx: index("market_provider_reservations_age_idx").on(table.scopeHash, table.reservedAt),
})).enableRLS();

export const livePriceQuotes = pgTable(
  "live_price_quotes",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    ticker: varchar("ticker", { length: 50 }).notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    provider: varchar("provider", { length: 100 }).notNull(),
    source: varchar("source", { length: 100 }).notNull(),
    quoteType: varchar("quote_type", { length: 50 }).notNull(),
    status: varchar("status", { length: 50 }).notNull(),
    error: text("error"),

    price: decimal("price", { precision: 28, scale: 12 }).notNull(),
    priceAsOf: timestamp("price_as_of", { withTimezone: true }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    quoteIdentityUnique: uniqueIndex(
      "live_price_quotes_market_ticker_provider_unique",
    ).on(table.market, table.ticker, table.provider),
    tickerIdx: index("live_price_quotes_ticker_idx").on(table.ticker),
    fetchedAtIdx: index("live_price_quotes_fetched_at_idx").on(table.fetchedAt),
  }),
);

export const benchmarkSnapshots = pgTable(
  "benchmark_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    benchmarkDate: date("date").notNull(),
    benchmarkTicker: varchar("benchmark_ticker", { length: 50 }).notNull(),
    benchmarkName: varchar("benchmark_name", { length: 255 }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull(),
    closePrice: decimal("close_price", { precision: 28, scale: 12 }).notNull(),
    normalizedIndexValue: decimal("normalized_index_value", {
      precision: 28,
      scale: 12,
    }).notNull(),
    fxRate: decimal("fx_rate", { precision: 20, scale: 6 }),
    source: varchar("source", { length: 100 }),
    isSample: boolean("is_sample").default(false).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "benchmark_snapshots_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    tickerDateIdx: index("benchmark_snapshots_ticker_date_idx").on(
      table.benchmarkTicker,
      table.benchmarkDate,
    ),
    benchmarkDateIdx: index("benchmark_snapshots_date_idx").on(
      table.benchmarkDate,
    ),
  }),
);

export const etfMasters = pgTable(
  "etf_masters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    ticker: varchar("ticker", { length: 50 }).notNull(),
    name: text("name").notNull(),
    market: varchar("market", { length: 20 }).notNull(),
    exchange: varchar("exchange", { length: 100 }),
    currency: varchar("currency", { length: 10 }).notNull(),
    issuer: text("issuer"),
    isin: varchar("isin", { length: 50 }),
    assetClass: varchar("asset_class", { length: 100 }),
    categoryLabel: text("category_label"),
    benchmarkName: text("benchmark_name"),
    overlapGroup: varchar("overlap_group", { length: 150 }),
    riskLevel: varchar("risk_level", { length: 50 }),
    regionFocus: varchar("region_focus", { length: 100 }),
    currencyExposure: varchar("currency_exposure", { length: 50 }),
    distributionFrequency: varchar("distribution_frequency", { length: 50 }),
    etfStrategy: varchar("etf_strategy", { length: 100 }),
    listingCountry: varchar("listing_country", { length: 10 }),
    leverageType: varchar("leverage_type", { length: 50 }),
    dataSource: text("data_source"),
    officialUrl: text("official_url"),
    notes: text("notes"),

    isActive: boolean("is_active").default(true).notNull(),
    isUniversePick: boolean("is_universe_pick"),
    isCurrencyHedged: boolean("is_currency_hedged").default(false).notNull(),
    isInverse: boolean("is_inverse").default(false).notNull(),
    isLeveraged: boolean("is_leveraged").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    constituentCount: integer("constituent_count"),
    universePriority: integer("universe_priority"),
    aum: decimal("aum", { precision: 28, scale: 6 }),
    averageVolume: decimal("average_volume", { precision: 28, scale: 6 }),
    expenseRatio: decimal("expense_ratio", { precision: 20, scale: 8 }),
    dividendYield: decimal("dividend_yield", { precision: 20, scale: 8 }),
    costScore: decimal("cost_score", { precision: 20, scale: 6 }),
    liquidityScore: decimal("liquidity_score", { precision: 20, scale: 6 }),
    leverageFactor: decimal("leverage_factor", { precision: 20, scale: 6 }),
    rateSensitivity: decimal("rate_sensitivity", { precision: 20, scale: 6 }),

    accountSuitabilityJson: jsonb("account_suitability_json"),
    currencyExposureJson: jsonb("currency_exposure_json"),
    regionExposureJson: jsonb("region_exposure_json"),
    sectorExposureJson: jsonb("sector_exposure_json"),
    regionTagsJson: jsonb("region_tags_json"),
    sectorTagsJson: jsonb("sector_tags_json"),
    styleTagsJson: jsonb("style_tags_json"),
    themeTagsJson: jsonb("theme_tags_json"),
    substitutesJson: jsonb("substitutes_json"),
    top10HoldingsJson: jsonb("top10_holdings_json"),

    inceptionDate: date("inception_date"),
    exposureAsOfDate: date("exposure_as_of_date"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("etf_masters_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    tickerMarketUnique: uniqueIndex("etf_masters_ticker_market_unique").on(
      table.ticker,
      table.market,
    ),
    tickerIdx: index("etf_masters_ticker_idx").on(table.ticker),
    activeIdx: index("etf_masters_is_active_idx").on(table.isActive),
  }),
);

export const etfHoldings = pgTable(
  "etf_holdings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    etfMasterId: uuid("etf_master_id"),
    legacyEtfId: varchar("legacy_etf_id", { length: 24 }),
    etfTicker: varchar("etf_ticker", { length: 50 }).notNull(),
    etfName: text("etf_name").notNull(),
    asOfDate: date("as_of_date").notNull(),

    holdingSymbol: varchar("holding_symbol", { length: 100 }),
    holdingName: text("holding_name").notNull(),
    holdingMarket: varchar("holding_market", { length: 20 }),
    holdingCountry: varchar("holding_country", { length: 10 }),
    currency: varchar("currency", { length: 10 }),
    sector: varchar("sector", { length: 100 }),
    industry: varchar("industry", { length: 150 }),
    securityType: varchar("security_type", { length: 50 }),
    source: varchar("source", { length: 100 }),
    sourceUrl: text("source_url"),
    notes: text("notes"),
    isTop10: boolean("is_top10").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    rank: integer("rank"),
    weightPct: decimal("weight_pct", { precision: 20, scale: 8 }),
    shares: decimal("shares", { precision: 28, scale: 8 }),
    marketValue: decimal("market_value", { precision: 28, scale: 8 }),

    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("etf_holdings_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    etfTickerDateIdx: index("etf_holdings_ticker_date_idx").on(
      table.etfTicker,
      table.asOfDate,
    ),
    legacyEtfDateIdx: index("etf_holdings_legacy_etf_date_idx").on(
      table.legacyEtfId,
      table.asOfDate,
    ),
    etfMasterDateIdx: index("etf_holdings_master_date_idx").on(
      table.etfMasterId,
      table.asOfDate,
    ),
    holdingSymbolIdx: index("etf_holdings_holding_symbol_idx").on(
      table.holdingSymbol,
    ),
  }),
);

export const brokerRecoveryBatches = pgTable("broker_recovery_batches", {
  id: uuid("id").primaryKey(),
  canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull().references(() => appUsers.id, { onDelete: "restrict" }),
  accountId: uuid("account_id").notNull(),
  manifestHash: varchar("manifest_hash", { length: 64 }).notNull(),
  expectedStateHash: varchar("expected_state_hash", { length: 64 }).notNull(),
  beforeState: jsonb("before_state").notNull(),
  afterState: jsonb("after_state").notNull(),
  manifest: jsonb("manifest").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  accountOwner: foreignKey({ name: "broker_recovery_account_owner_fk", columns: [t.accountId,t.canonicalOwnerUserId], foreignColumns: [accounts.id,accounts.canonicalOwnerUserId] }).onDelete("restrict"),
  ownerAccount: uniqueIndex("broker_recovery_batch_owner_account_unique").on(t.id,t.canonicalOwnerUserId,t.accountId),
  manifestUnique: uniqueIndex("broker_recovery_manifest_unique").on(t.canonicalOwnerUserId,t.accountId,t.manifestHash),
  manifestHashCheck: check("broker_recovery_batches_manifest_hash_check", sql`${t.manifestHash} ~ '^[a-f0-9]{64}$'`),
  stateHashCheck: check("broker_recovery_batches_expected_state_hash_check", sql`${t.expectedStateHash} ~ '^[a-f0-9]{64}$'`),
  selectPolicy: pgPolicy("broker_recovery_tenant_select", { for: "select", to: tenantDatabaseRole, using: currentTenantOwns(t.canonicalOwnerUserId) }),
})).enableRLS();

export const eventLedgerEntries = pgTable(
  "event_ledger_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    eventDate: date("event_date").notNull(),
    eventType: varchar("event_type", { length: 50 }).notNull(),
    source: varchar("source", { length: 100 }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }),
    ruleVersion: varchar("rule_version", { length: 100 }),

    account: varchar("account", { length: 50 }),
    accountId: uuid("account_id"),

    assetId: uuid("asset_id"),
    legacyAssetId: varchar("legacy_asset_id", { length: 24 }),
    brokerRecoveryBatchId: uuid("broker_recovery_batch_id"),
    brokerRecoveryData: jsonb("broker_recovery_data"),
    brokerRecoveryAssetId: uuid("broker_recovery_asset_id").generatedAlwaysAs(sql`case when broker_recovery_batch_id is not null then asset_id else null end`),
    nativeData: jsonb("native_data"),
    nativeSequence: integer("native_sequence"),
    nativeOperationId: uuid("native_operation_id"),
    ticker: varchar("ticker", { length: 50 }),
    assetName: text("asset_name").notNull(),

    groupId: uuid("group_id"),
    legacyGroupId: varchar("legacy_group_id", { length: 24 }),
    groupName: text("group_name"),

    correctsEventId: uuid("corrects_event_id"),
    legacyCorrectsEventId: varchar("legacy_corrects_event_id", { length: 24 }),

    amountKrw: decimal("amount_krw", { precision: 28, scale: 8 }),
    quantityDelta: decimal("quantity_delta", { precision: 28, scale: 8 }),
    price: decimal("price", { precision: 28, scale: 12 }),
    fxRate: decimal("fx_rate", { precision: 20, scale: 6 }),

    beforeValue: text("before_value").notNull(),
    afterValue: text("after_value").notNull(),
    memo: text("memo"),
    description: text("description"),
    isSample: boolean("is_sample").default(false).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "event_ledger_entries_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    nativeSequenceUnique: uniqueIndex("event_native_sequence_unique").on(table.canonicalOwnerUserId, table.accountId, table.nativeSequence).where(sql`${table.nativeData} is not null`),
    nativeOperationUnique: uniqueIndex("event_native_operation_unique").on(table.canonicalOwnerUserId, table.accountId, table.nativeOperationId).where(sql`${table.nativeData} is not null`),
    brokerRecoveryFk: foreignKey({ name: "event_broker_recovery_batch_fk", columns: [table.brokerRecoveryBatchId,table.canonicalOwnerUserId,table.accountId], foreignColumns: [brokerRecoveryBatches.id,brokerRecoveryBatches.canonicalOwnerUserId,brokerRecoveryBatches.accountId] }).onDelete("restrict"),
    brokerRecoveryAssetOwnerFk: foreignKey({ name: "event_broker_recovery_asset_owner_fk", columns: [table.brokerRecoveryAssetId,table.canonicalOwnerUserId], foreignColumns: [assets.id,assets.canonicalOwnerUserId] }).onDelete("restrict"),
    brokerRecoveryAssetAccountFk: foreignKey({ name: "event_broker_recovery_asset_account_fk", columns: [table.brokerRecoveryAssetId,table.accountId], foreignColumns: [assets.id,assets.accountId] }).onDelete("restrict"),
    brokerRecoveryUnique: uniqueIndex("event_broker_recovery_row_unique").on(table.brokerRecoveryBatchId,sql`(${table.brokerRecoveryData}->>'rowId')`).where(sql`${table.brokerRecoveryBatchId} is not null`),
    nativeCheck: check("event_ledger_native_check", sql`(${table.brokerRecoveryBatchId} is null and ${table.brokerRecoveryData} is null and ((${table.nativeData} is null and ${table.nativeSequence} is null and ${table.nativeOperationId} is null and ${table.legacyAssetId} is not null and ${table.source} is distinct from 'broker_recovery_v1') or (${table.nativeData} is not null and ${table.nativeSequence} >= 0 and ${table.nativeOperationId} is not null and ${table.canonicalOwnerUserId} is not null and ${table.accountId} is not null and ${table.source} = 'native_ledger_v1' and not ${table.isSample}))) or coalesce((${table.brokerRecoveryBatchId} is not null and ${table.brokerRecoveryData} is not null and ${table.nativeData} is null and ${table.nativeSequence} is null and ${table.nativeOperationId} is null and ${table.canonicalOwnerUserId} is not null and ${table.accountId} is not null and ${table.assetId} is not null and ${table.source} = 'broker_recovery_v1' and ${table.ruleVersion} = 'broker_recovery_v1' and ${table.eventType} in ('buy','sell') and not ${table.isSample} and ${table.brokerRecoveryData}->>'version' = '1' and coalesce(length(${table.brokerRecoveryData}->>'rowId'),0) between 1 and 120 and ${table.brokerRecoveryData}->>'tradeDate' = ${table.eventDate}::text and octet_length(${table.brokerRecoveryData}::text) <= 32768),false)`),
    eventDateTypeIdx: index("event_ledger_entries_date_type_idx").on(
      table.eventDate,
      table.eventType,
    ),
    legacyAssetIdIdx: index("event_ledger_entries_legacy_asset_id_idx").on(
      table.legacyAssetId,
    ),
    assetDateIdx: index("event_ledger_entries_asset_date_idx").on(
      table.assetId,
      table.eventDate,
    ),
    accountDateIdx: index("event_ledger_entries_account_date_idx").on(
      table.account,
      table.eventDate,
    ),
    legacyGroupIdIdx: index("event_ledger_entries_legacy_group_id_idx").on(
      table.legacyGroupId,
    ),
    canonicalOwnerUserIdIdx: index(
      "event_ledger_entries_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    ownerAccountDateIdx: index(
      "event_ledger_entries_owner_account_date_idx",
    ).on(table.canonicalOwnerUserId, table.accountId, table.eventDate),
    tenantSelectPolicy: pgPolicy("event_ledger_entries_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const marketRegimeDaily = pgTable(
  "market_regime_daily",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    regimeDate: date("date").notNull(),
    account: varchar("account", { length: 50 }).notNull(),
    accountId: uuid("account_id"),
    label: varchar("label", { length: 100 }).notNull(),
    description: text("description"),
    driversJson: jsonb("drivers_json").notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    macroStressScore: decimal("macro_stress_score", {
      precision: 20,
      scale: 6,
    }),
    regimeScore: decimal("regime_score", { precision: 20, scale: 6 }),
    newsSentimentScore: decimal("news_sentiment_score", {
      precision: 20,
      scale: 6,
    }),
    avgCorrelation: decimal("avg_correlation", { precision: 20, scale: 6 }),
    enb: decimal("enb", { precision: 20, scale: 6 }),
    portfolioVolatility: decimal("portfolio_volatility", {
      precision: 20,
      scale: 6,
    }),
    yieldCurve: decimal("yield_curve", { precision: 20, scale: 6 }),
    rateLevel: decimal("rate_level", { precision: 20, scale: 6 }),
    stressBadgeCount: integer("stress_badge_count"),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "market_regime_daily_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    dateAccountIdx: index("market_regime_daily_date_account_idx").on(
      table.regimeDate,
      table.account,
    ),
    accountDateIdx: index("market_regime_daily_account_date_idx").on(
      table.account,
      table.regimeDate,
    ),
    canonicalOwnerUserIdIdx: index(
      "market_regime_daily_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy("market_regime_daily_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export const globalMarketFactors = pgTable(
  "global_market_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),

    factorDate: date("date").notNull(),
    factorKey: varchar("factor_key", { length: 100 }).notNull(),
    factorFamily: varchar("factor_family", { length: 100 }).notNull(),
    factorName: text("factor_name").notNull(),
    frequency: varchar("frequency", { length: 50 }).notNull(),
    source: varchar("source", { length: 100 }).notNull(),
    sourceSeriesId: varchar("source_series_id", { length: 150 }).notNull(),
    benchmarkKey: varchar("benchmark_key", { length: 100 }),
    countryCode: varchar("country_code", { length: 10 }).notNull(),
    region: varchar("region", { length: 50 }).notNull(),
    relatedCurrency: varchar("related_currency", { length: 10 }).notNull(),
    tenor: varchar("tenor", { length: 50 }).notNull(),
    description: text("description"),
    derivedMetricsJson: jsonb("derived_metrics_json").notNull(),
    isPreliminary: boolean("is_preliminary").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    value: decimal("value", { precision: 28, scale: 12 }).notNull(),
    prevValue: decimal("prev_value", { precision: 28, scale: 12 }).notNull(),
    changePct: decimal("change_pct", { precision: 20, scale: 8 }),
    change1mPct: decimal("change_1m_pct", { precision: 20, scale: 8 }),
    change3mPct: decimal("change_3m_pct", { precision: 20, scale: 8 }),
    change6mPct: decimal("change_6m_pct", { precision: 20, scale: 8 }),
    changeSpeed20d: decimal("change_speed_20d", {
      precision: 20,
      scale: 8,
    }),
    percentile1y: decimal("percentile_1y", {
      precision: 20,
      scale: 8,
    }).notNull(),
    volatility20dPct: decimal("volatility_20d_pct", {
      precision: 20,
      scale: 8,
    }).notNull(),
    volatility60dPct: decimal("volatility_60d_pct", {
      precision: 20,
      scale: 8,
    }).notNull(),
    carrySpreadValue: decimal("carry_spread_value", {
      precision: 28,
      scale: 12,
    }),

    periodEndDate: date("period_end_date").notNull(),
    releaseDate: date("release_date").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "global_market_factors_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    factorDateIdx: index("global_market_factors_factor_date_idx").on(
      table.factorKey,
      table.factorDate,
    ),
    factorDateUnique: uniqueIndex(
      "global_market_factors_factor_key_date_unique",
    ).on(table.factorKey, table.factorDate),
    dateIdx: index("global_market_factors_date_idx").on(table.factorDate),
    familyDateIdx: index("global_market_factors_family_date_idx").on(
      table.factorFamily,
      table.factorDate,
    ),
  }),
);

export const goals = pgTable(
  "goals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    title: text("title"),
    category: varchar("category", { length: 100 }).notNull(),
    targetDate: date("target_date").notNull(),
    priority: integer("priority"),
    memo: text("memo"),
    isSample: boolean("is_sample").default(false).notNull(),

    targetAmount: decimal("target_amount", { precision: 28, scale: 6 }).notNull(),
    currentAllocatedAmount: decimal("current_allocated_amount", {
      precision: 28,
      scale: 6,
    }),
    monthlyContribution: decimal("monthly_contribution", {
      precision: 28,
      scale: 6,
    }),
    expectedReturn: decimal("expected_return", { precision: 20, scale: 8 }),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("goals_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    ownerTargetDateIdx: index("goals_owner_target_date_idx").on(
      table.ownerUserId,
      table.targetDate,
    ),
    canonicalOwnerUserIdIdx: index(
      "goals_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
  }),
);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    transactionDate: date("date").notNull(),
    type: varchar("type", { length: 50 }).notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    description: text("description"),
    memo: text("memo"),
    account: varchar("account", { length: 50 }),
    accountId: uuid("account_id"),
    paymentMethod: varchar("payment_method", { length: 50 }),
    isFixed: boolean("is_fixed").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    amount: decimal("amount", { precision: 28, scale: 6 }).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("transactions_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    ownerDateIdx: index("transactions_owner_date_idx").on(
      table.ownerUserId,
      table.transactionDate,
    ),
    typeDateIdx: index("transactions_type_date_idx").on(
      table.type,
      table.transactionDate,
    ),
    accountDateIdx: index("transactions_account_date_idx").on(
      table.account,
      table.transactionDate,
    ),
    canonicalOwnerUserIdIdx: index(
      "transactions_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
  }),
);

export const fixedTransactions = pgTable(
  "fixed_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    name: text("name").notNull(),
    type: varchar("type", { length: 50 }).notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    dayOfMonth: integer("day_of_month").notNull(),
    holidayShift: varchar("holiday_shift", { length: 50 }),
    isActive: boolean("is_active").default(true).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    amount: decimal("amount", { precision: 28, scale: 6 }).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "fixed_transactions_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    ownerActiveIdx: index("fixed_transactions_owner_active_idx").on(
      table.ownerUserId,
      table.isActive,
    ),
    dayOfMonthIdx: index("fixed_transactions_day_of_month_idx").on(
      table.dayOfMonth,
    ),
    canonicalOwnerUserIdIdx: index(
      "fixed_transactions_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
  }),
);

export const monthlyIncomes = pgTable(
  "monthly_incomes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    ownerUserId: varchar("owner_user_id", { length: 255 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    year: integer("year").notNull(),
    month: integer("month").notNull(),
    payDay: integer("pay_day").notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    amount: decimal("amount", { precision: 28, scale: 6 }).notNull(),
    actualAmount: decimal("actual_amount", { precision: 28, scale: 6 }),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "monthly_incomes_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    ownerYearMonthUnique: uniqueIndex("monthly_incomes_owner_year_month_unique").on(
      table.ownerUserId,
      table.year,
      table.month,
    ),
    canonicalOwnerUserIdIdx: index(
      "monthly_incomes_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
  }),
);

export const accountBalanceSnapshots = pgTable(
  "account_balance_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    balanceDate: date("date").notNull(),
    cash: decimal("cash", { precision: 24, scale: 6 }),
    brokerage: decimal("brokerage", { precision: 24, scale: 6 }),
    isa: decimal("isa", { precision: 24, scale: 6 }),
    irp: decimal("irp", { precision: 24, scale: 6 }),
    isSample: boolean("is_sample").default(false).notNull(),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "account_balance_snapshots_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    balanceDateIdx: index("account_balance_snapshots_date_idx").on(
      table.balanceDate,
    ),
    canonicalOwnerUserIdIdx: index(
      "account_balance_snapshots_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy(
      "account_balance_snapshots_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const dailyPortfolioSnapshots = pgTable(
  "daily_portfolio_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    snapshotDate: date("snapshot_date").notNull(),
    account: varchar("account", { length: 50 }).notNull(),
    accountId: uuid("account_id"),
    source: varchar("source", { length: 100 }).default("base44_import").notNull(),
    ruleVersion: varchar("rule_version", { length: 100 }),
    nativeEvidence: jsonb("native_evidence"),
    closingPerformance: jsonb("closing_performance"),
    description: text("description"),
    isSample: boolean("is_sample").default(false).notNull(),

    cashValue: decimal("cash_value", { precision: 24, scale: 6 }),
    investedAmount: decimal("invested_amount", { precision: 24, scale: 6 }),
    totalCost: decimal("total_cost", { precision: 24, scale: 6 }),
    totalMarketValue: decimal("total_market_value", {
      precision: 24,
      scale: 6,
    }),
    totalPnl: decimal("total_pnl", { precision: 24, scale: 6 }),
    totalReturnPct: decimal("total_return_pct", { precision: 20, scale: 6 }),
    fxRate: decimal("fx_rate", { precision: 20, scale: 6 }),
    usdKrw: decimal("usdkrw", { precision: 20, scale: 6 }),
    krWeight: decimal("kr_weight", { precision: 20, scale: 6 }),
    usWeight: decimal("us_weight", { precision: 20, scale: 6 }),
    usdExposurePct: decimal("usd_exposure_pct", { precision: 20, scale: 6 }),
    thematicWeight: decimal("thematic_weight", { precision: 20, scale: 6 }),
    numAssets: integer("num_assets"),
    numGroups: integer("num_groups"),
    topHoldingName: varchar("top_holding_name", { length: 255 }),
    topHoldingWeight: decimal("top_holding_weight", { precision: 20, scale: 6 }),

    benchmarkValue: decimal("benchmark_value", { precision: 24, scale: 6 }),
    benchmarkIndexValue: decimal("benchmark_index_value", {
      precision: 24,
      scale: 6,
    }),
    kodex200Value: decimal("kodex200_value", { precision: 24, scale: 6 }),
    kospi200Value: decimal("kospi200_value", { precision: 24, scale: 6 }),
    kospi200Index: decimal("kospi200_index", { precision: 24, scale: 6 }),
    sp500Index: decimal("sp500_index", { precision: 24, scale: 6 }),
    vooValue: decimal("voo_value", { precision: 24, scale: 6 }),

    avgCorrelation: decimal("avg_correlation", { precision: 20, scale: 6 }),
    enb: decimal("enb", { precision: 20, scale: 6 }),
    portfolioVolatility: decimal("portfolio_volatility", {
      precision: 20,
      scale: 6,
    }),
    regimeLabel: varchar("regime_label", { length: 100 }),
    regimeScore: decimal("regime_score", { precision: 20, scale: 6 }),

    capturedAt: timestamp("captured_at", { withTimezone: true }),
    cycleStartAt: timestamp("cycle_start_at", { withTimezone: true }),
    cycleEndAt: timestamp("cycle_end_at", { withTimezone: true }),
    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "daily_portfolio_snapshots_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    nativeEvidenceCheck: check("snapshot_native_evidence_check", sql`${table.nativeEvidence} is null or ((${table.source} in ('native_ledger_v1','native_ledger_cutoff_v2') or ${table.source} ~ '^native_ledger_cutoff_v3:r[0-9]+$') and not ${table.isSample} and octet_length(${table.nativeEvidence}::text) <= 2000000)`),
    snapshotAccountIdx: index("daily_portfolio_snapshots_date_account_idx").on(
      table.snapshotDate,
      table.account,
    ),
    snapshotAccountSourceUnique: uniqueIndex(
      "daily_portfolio_snapshots_date_account_source_unique",
    )
      .on(
        table.canonicalOwnerUserId,
        table.snapshotDate,
        table.account,
        table.source,
      )
      .where(sql`${table.canonicalOwnerUserId} is not null`),
    canonicalOwnerUserIdIdx: index(
      "daily_portfolio_snapshots_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    ownerAccountDateIdx: index(
      "daily_portfolio_snapshots_owner_account_date_idx",
    ).on(table.canonicalOwnerUserId, table.accountId, table.snapshotDate),
    ownerUserFk: foreignKey({
      name: "daily_portfolio_snapshots_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "daily_portfolio_snapshots_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    generatedOwnerCheck: check(
      "daily_portfolio_snapshots_generated_owner_check",
      sql`${table.source} <> 'varda_manual_daily_snapshot' or (${table.canonicalOwnerUserId} is not null and ((${table.account} = 'all' and ${table.accountId} is null) or (${table.account} <> 'all' and ${table.accountId} is not null)))`,
    ),
    tenantSelectPolicy: pgPolicy(
      "daily_portfolio_snapshots_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const dailyPositionSnapshots = pgTable(
  "daily_position_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    snapshotDate: date("snapshot_date").notNull(),
    assetId: uuid("asset_id"),
    legacyAssetId: varchar("legacy_asset_id", { length: 24 }),
    ticker: varchar("ticker", { length: 50 }),
    assetName: varchar("asset_name", { length: 255 }).notNull(),
    account: varchar("account", { length: 50 }).notNull(),
    accountId: uuid("account_id"),
    source: varchar("source", { length: 100 }).default("base44_import").notNull(),
    market: varchar("market", { length: 20 }),
    currency: varchar("currency", { length: 10 }),
    assetStatus: varchar("asset_status", { length: 50 }),
    assetType: varchar("asset_type", { length: 50 }),
    category: varchar("category", { length: 100 }),
    sector: varchar("sector", { length: 100 }),
    sourceType: varchar("source_type", { length: 50 }),
    exposureType: varchar("exposure_type", { length: 50 }),
    legacyGroupId: varchar("legacy_group_id", { length: 24 }),
    groupName: varchar("group_name", { length: 100 }),
    priceSource: varchar("price_source", { length: 100 }),
    priceBasis: varchar("price_basis", { length: 100 }),
    description: text("description"),
    belowMa: boolean("below_ma").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),

    quantity: decimal("quantity", { precision: 24, scale: 8 }),
    totalQuantity: decimal("total_quantity", { precision: 24, scale: 8 }),
    estimatedFractionalQuantity: decimal("estimated_fractional_quantity", {
      precision: 24,
      scale: 8,
    }),
    avgCost: decimal("avg_cost", { precision: 24, scale: 6 }),
    currentPrice: decimal("current_price", { precision: 24, scale: 6 }),
    closePrice: decimal("close_price", { precision: 24, scale: 6 }),
    unitPrice: decimal("unit_price", { precision: 24, scale: 6 }),
    unitValueKrw: decimal("unit_value_krw", { precision: 24, scale: 6 }),
    marketValueLocal: decimal("market_value_local", {
      precision: 24,
      scale: 6,
    }),
    marketValueKrw: decimal("market_value_krw", { precision: 24, scale: 6 }),
    costKrw: decimal("cost_krw", { precision: 24, scale: 6 }),
    pnlKrw: decimal("pnl_krw", { precision: 24, scale: 6 }),
    pnlPct: decimal("pnl_pct", { precision: 20, scale: 6 }),
    currentWeight: decimal("current_weight", { precision: 20, scale: 6 }),
    targetWeight: decimal("target_weight", { precision: 20, scale: 6 }),
    targetWeightRaw: decimal("target_weight_raw", { precision: 20, scale: 6 }),
    targetWeightEffective: decimal("target_weight_effective", {
      precision: 20,
      scale: 6,
    }),
    trimTargetWeight: decimal("trim_target_weight", { precision: 20, scale: 6 }),
    driftPct: decimal("drift_pct", { precision: 20, scale: 6 }),
    fxRate: decimal("fx_rate", { precision: 20, scale: 6 }),
    previousFxRate: decimal("previous_fx_rate", { precision: 20, scale: 6 }),
    previousQuantity: decimal("previous_quantity", { precision: 24, scale: 8 }),
    previousUnitPrice: decimal("previous_unit_price", {
      precision: 24,
      scale: 6,
    }),
    previousUnitValueKrw: decimal("previous_unit_value_krw", {
      precision: 24,
      scale: 6,
    }),
    previousMarketValueKrw: decimal("previous_market_value_krw", {
      precision: 24,
      scale: 6,
    }),
    priceChangeKrw: decimal("price_change_krw", { precision: 24, scale: 6 }),
    fxChangeKrw: decimal("fx_change_krw", { precision: 24, scale: 6 }),
    marketValueChangeKrw: decimal("market_value_change_krw", {
      precision: 24,
      scale: 6,
    }),
    marketValueChangePct: decimal("market_value_change_pct", {
      precision: 20,
      scale: 6,
    }),
    unitValueChangeKrw: decimal("unit_value_change_krw", {
      precision: 24,
      scale: 6,
    }),
    unitValueChangePct: decimal("unit_value_change_pct", {
      precision: 20,
      scale: 6,
    }),
    ma120: decimal("ma_120", { precision: 24, scale: 6 }),
    fractionalKrwValue: decimal("fractional_krw_value", {
      precision: 24,
      scale: 6,
    }),
    fractionalAvgCost: decimal("fractional_avg_cost", {
      precision: 24,
      scale: 6,
    }),

    priceDate: date("price_date"),
    referenceDate: date("reference_date"),
    fxReferenceDate: date("fx_reference_date"),
    previousReferenceDate: date("previous_reference_date"),
    previousSnapshotDate: date("previous_snapshot_date"),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    cycleStartAt: timestamp("cycle_start_at", { withTimezone: true }),
    cycleEndAt: timestamp("cycle_end_at", { withTimezone: true }),
    sourceCreatedAt: timestamp("source_created_at", { withTimezone: true }),
    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex(
      "daily_position_snapshots_legacy_base44_id_unique",
    ).on(table.legacyBase44Id),
    snapshotDateIdx: index("daily_position_snapshots_date_idx").on(
      table.snapshotDate,
    ),
    legacyAssetIdIdx: index("daily_position_snapshots_legacy_asset_id_idx").on(
      table.legacyAssetId,
    ),
    snapshotAccountAssetSourceUnique: uniqueIndex(
      "daily_position_snapshots_date_account_asset_source_unique",
    )
      .on(
        table.canonicalOwnerUserId,
        table.snapshotDate,
        table.account,
        table.assetId,
        table.source,
      )
      .where(
        sql`${table.assetId} is not null and ${table.canonicalOwnerUserId} is not null`,
      ),
    canonicalOwnerUserIdIdx: index(
      "daily_position_snapshots_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    ownerAccountDateIdx: index(
      "daily_position_snapshots_owner_account_date_idx",
    ).on(table.canonicalOwnerUserId, table.accountId, table.snapshotDate),
    ownerAssetDateIdx: index(
      "daily_position_snapshots_owner_asset_date_idx",
    ).on(table.canonicalOwnerUserId, table.assetId, table.snapshotDate),
    ownerUserFk: foreignKey({
      name: "daily_position_snapshots_owner_user_fk",
      columns: [table.canonicalOwnerUserId],
      foreignColumns: [appUsers.id],
    }).onDelete("restrict"),
    accountOwnerFk: foreignKey({
      name: "daily_position_snapshots_account_owner_fk",
      columns: [table.accountId, table.canonicalOwnerUserId],
      foreignColumns: [accounts.id, accounts.canonicalOwnerUserId],
    }).onDelete("restrict"),
    assetAccountFk: foreignKey({
      name: "daily_position_snapshots_asset_account_fk",
      columns: [table.assetId, table.accountId],
      foreignColumns: [assets.id, assets.accountId],
    }).onDelete("restrict"),
    generatedOwnerCheck: check(
      "daily_position_snapshots_generated_owner_check",
      sql`${table.source} <> 'varda_manual_daily_snapshot' or (${table.canonicalOwnerUserId} is not null and ${table.accountId} is not null and ${table.assetId} is not null and ${table.account} <> 'all')`,
    ),
    assetIdentityCheck: check(
      "daily_position_snapshots_asset_identity_check",
      sql`${table.assetId} is not null or ${table.legacyAssetId} is not null`,
    ),
    tenantSelectPolicy: pgPolicy(
      "daily_position_snapshots_tenant_select_v1",
      {
        as: "permissive",
        for: "select",
        to: tenantDatabaseRole,
        using: currentTenantOwns(table.canonicalOwnerUserId),
      },
    ),
  }),
).enableRLS();

export const settings = pgTable(
  "settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    legacyBase44Id: varchar("legacy_base44_id", { length: 24 }),
    canonicalOwnerUserId: uuid("canonical_owner_user_id"),

    annualIncomeGrowth: decimal("annual_income_growth", {
      precision: 20,
      scale: 6,
    }),
    housingGoal: decimal("housing_goal", { precision: 24, scale: 6 }),
    housingGoalDate: date("housing_goal_date"),
    housingContractSigned: boolean("housing_contract_signed")
      .default(false)
      .notNull(),
    incomeCashPct: decimal("income_cash_pct", { precision: 20, scale: 6 }),
    incomeIsaPct: decimal("income_isa_pct", { precision: 20, scale: 6 }),
    incomeSecuritiesPct: decimal("income_securities_pct", {
      precision: 20,
      scale: 6,
    }),
    isaContributedThisYear: decimal("isa_contributed_this_year", {
      precision: 24,
      scale: 6,
    }),
    isaYearlyLimit: decimal("isa_yearly_limit", { precision: 24, scale: 6 }),
    minExecutionRatioPct: decimal("min_execution_ratio_pct", {
      precision: 20,
      scale: 6,
    }),
    postGoalCashCap: decimal("post_goal_cash_cap", { precision: 24, scale: 6 }),
    postGoalCashRatio: decimal("post_goal_cash_ratio", {
      precision: 20,
      scale: 6,
    }),
    postGoalEtfRatio: decimal("post_goal_etf_ratio", {
      precision: 20,
      scale: 6,
    }),
    preGoalCashCap: decimal("pre_goal_cash_cap", { precision: 24, scale: 6 }),
    preGoalCashRatio: decimal("pre_goal_cash_ratio", {
      precision: 20,
      scale: 6,
    }),
    preGoalEtfRatio: decimal("pre_goal_etf_ratio", {
      precision: 20,
      scale: 6,
    }),
    trimDriftThreshold: decimal("trim_drift_threshold", {
      precision: 20,
      scale: 6,
    }),
    usdKrwRate: decimal("usd_krw_rate", { precision: 20, scale: 6 }),
    useTrendFilter: boolean("use_trend_filter").default(false).notNull(),
    isSample: boolean("is_sample").default(false).notNull(),
    description: text("description"),

    base44CreatedAt: timestamp("base44_created_at", { withTimezone: true }),
    base44UpdatedAt: timestamp("base44_updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    legacyBase44IdUnique: uniqueIndex("settings_legacy_base44_id_unique").on(
      table.legacyBase44Id,
    ),
    canonicalOwnerUserIdIdx: index(
      "settings_canonical_owner_user_id_idx",
    ).on(table.canonicalOwnerUserId),
    tenantSelectPolicy: pgPolicy("settings_tenant_select_v1", {
      as: "permissive",
      for: "select",
      to: tenantDatabaseRole,
      using: currentTenantOwns(table.canonicalOwnerUserId),
    }),
  }),
).enableRLS();

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;

export type AppUser = typeof appUsers.$inferSelect;
export type NewAppUser = typeof appUsers.$inferInsert;

export type AuthIdentity = typeof authIdentities.$inferSelect;
export type NewAuthIdentity = typeof authIdentities.$inferInsert;

export type IdentityPairingIntent =
  typeof identityPairingIntents.$inferSelect;
export type NewIdentityPairingIntent =
  typeof identityPairingIntents.$inferInsert;

export type IdentityPairingIntentEvent =
  typeof identityPairingIntentEvents.$inferSelect;
export type NewIdentityPairingIntentEvent =
  typeof identityPairingIntentEvents.$inferInsert;

export type SimulationScenarioApprovalRevision =
  typeof simulationScenarioApprovalRevisions.$inferSelect;
export type NewSimulationScenarioApprovalRevision =
  typeof simulationScenarioApprovalRevisions.$inferInsert;

export type SimulationScenarioApprovalVectorRow =
  typeof simulationScenarioApprovalVectorRows.$inferSelect;
export type NewSimulationScenarioApprovalVectorRow =
  typeof simulationScenarioApprovalVectorRows.$inferInsert;

export type SimulationScenarioApprovalLifecycleEvent =
  typeof simulationScenarioApprovalLifecycleEvents.$inferSelect;
export type NewSimulationScenarioApprovalLifecycleEvent =
  typeof simulationScenarioApprovalLifecycleEvents.$inferInsert;

export type TargetPolicyApprovalRevision =
  typeof targetPolicyApprovalRevisions.$inferSelect;
export type NewTargetPolicyApprovalRevision =
  typeof targetPolicyApprovalRevisions.$inferInsert;

export type TargetPolicyApprovalVectorRow =
  typeof targetPolicyApprovalVectorRows.$inferSelect;
export type NewTargetPolicyApprovalVectorRow =
  typeof targetPolicyApprovalVectorRows.$inferInsert;

export type TargetPolicyApprovalLifecycleEvent =
  typeof targetPolicyApprovalLifecycleEvents.$inferSelect;
export type NewTargetPolicyApprovalLifecycleEvent =
  typeof targetPolicyApprovalLifecycleEvents.$inferInsert;

export type PortfolioTargetPolicyRevision =
  typeof portfolioTargetPolicyRevisions.$inferSelect;
export type NewPortfolioTargetPolicyRevision =
  typeof portfolioTargetPolicyRevisions.$inferInsert;

export type PortfolioTargetPolicyRow =
  typeof portfolioTargetPolicyRows.$inferSelect;
export type NewPortfolioTargetPolicyRow =
  typeof portfolioTargetPolicyRows.$inferInsert;

export type PortfolioTargetPolicyLifecycleEvent =
  typeof portfolioTargetPolicyLifecycleEvents.$inferSelect;
export type NewPortfolioTargetPolicyLifecycleEvent =
  typeof portfolioTargetPolicyLifecycleEvents.$inferInsert;

export type AssetGroup = typeof assetGroups.$inferSelect;
export type NewAssetGroup = typeof assetGroups.$inferInsert;

export type AssetGroupMember = typeof assetGroupMembers.$inferSelect;
export type NewAssetGroupMember = typeof assetGroupMembers.$inferInsert;

export type FxRate = typeof fxRates.$inferSelect;
export type NewFxRate = typeof fxRates.$inferInsert;

export type AssetPriceSnapshot = typeof assetPriceSnapshots.$inferSelect;
export type NewAssetPriceSnapshot = typeof assetPriceSnapshots.$inferInsert;

export type MarketDataSyncRun = typeof marketDataSyncRuns.$inferSelect;
export type NewMarketDataSyncRun = typeof marketDataSyncRuns.$inferInsert;

export type BenchmarkSnapshot = typeof benchmarkSnapshots.$inferSelect;
export type NewBenchmarkSnapshot = typeof benchmarkSnapshots.$inferInsert;

export type EtfMaster = typeof etfMasters.$inferSelect;
export type NewEtfMaster = typeof etfMasters.$inferInsert;

export type EtfHolding = typeof etfHoldings.$inferSelect;
export type NewEtfHolding = typeof etfHoldings.$inferInsert;

export type EventLedgerEntry = typeof eventLedgerEntries.$inferSelect;
export type NewEventLedgerEntry = typeof eventLedgerEntries.$inferInsert;

export type MarketRegimeDaily = typeof marketRegimeDaily.$inferSelect;
export type NewMarketRegimeDaily = typeof marketRegimeDaily.$inferInsert;

export type GlobalMarketFactor = typeof globalMarketFactors.$inferSelect;
export type NewGlobalMarketFactor = typeof globalMarketFactors.$inferInsert;

export type Goal = typeof goals.$inferSelect;
export type NewGoal = typeof goals.$inferInsert;

export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;

export type FixedTransaction = typeof fixedTransactions.$inferSelect;
export type NewFixedTransaction = typeof fixedTransactions.$inferInsert;

export type MonthlyIncome = typeof monthlyIncomes.$inferSelect;
export type NewMonthlyIncome = typeof monthlyIncomes.$inferInsert;

export type AccountBalanceSnapshot = typeof accountBalanceSnapshots.$inferSelect;
export type NewAccountBalanceSnapshot =
  typeof accountBalanceSnapshots.$inferInsert;

export type DailyPortfolioSnapshot = typeof dailyPortfolioSnapshots.$inferSelect;
export type NewDailyPortfolioSnapshot =
  typeof dailyPortfolioSnapshots.$inferInsert;

export type DailyPositionSnapshot = typeof dailyPositionSnapshots.$inferSelect;
export type NewDailyPositionSnapshot = typeof dailyPositionSnapshots.$inferInsert;

export type Settings = typeof settings.$inferSelect;
export type NewSettings = typeof settings.$inferInsert;

// Operational usage aggregates: intentionally inaccessible to tenant SQL roles.
export const memberActivityProfiles = pgTable("member_activity_profiles", {
  ownerUserId: uuid("owner_user_id").primaryKey().references(() => appUsers.id, { onDelete: "cascade" }),
  displayName: varchar("display_name", { length: 80 }),
  email: varchar("email", { length: 254 }),
  firstSeen: timestamp("first_seen", { withTimezone: true }).defaultNow().notNull(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).defaultNow().notNull(),
}).enableRLS();
export const memberActivityDaily = pgTable("member_activity_daily", {
  ownerUserId: uuid("owner_user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  activityDate: date("activity_date").notNull(),
  feature: varchar("feature", { length: 20 }).notNull(),
  views: integer("views").notNull(),
  visits: integer("visits").notNull(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).defaultNow().notNull(),
}, table => ({
  pk: primaryKey({ columns: [table.ownerUserId, table.activityDate, table.feature] }),
  dateIdx: index("member_activity_daily_date_idx").on(table.activityDate),
  countsCheck: check("member_activity_daily_counts", sql`${table.views} > 0 and ${table.visits} >= 0 and ${table.visits} <= ${table.views}`),
  featureCheck: check("member_activity_daily_feature", sql`${table.feature} in ('home','today','structure','contribution','lab','simulation','history','manage','plans','input')`),
})).enableRLS();

// Licensed provider evidence is readable through the server admission service only.
// Migration 0051 additionally forces RLS and revokes tenant/public grants.
export const marketProviderObservations = pgTable("market_provider_observations", {
  observationKey: varchar("observation_key", { length: 64 }).primaryKey(), scopeKey: varchar("scope_key", { length: 64 }).notNull(),
  identityKey: varchar("identity_key", { length: 64 }).notNull(), provider: varchar("provider", { length: 20 }).notNull(),
  licenseScope: varchar("license_scope", { length: 160 }).notNull(), audience: varchar("audience", { length: 24 }).notNull(),
  contractVersion: varchar("contract_version", { length: 80 }).notNull(), dataset: varchar("dataset", { length: 24 }).notNull(),
  instrumentKey: varchar("instrument_key", { length: 160 }), ticker: varchar("ticker", { length: 32 }).notNull(), micCode: varchar("mic_code", { length: 4 }),
  exchange: varchar("exchange", { length: 80 }), instrumentType: varchar("instrument_type", { length: 20 }), currency: varchar("currency", { length: 3 }).notNull(),
  quoteCurrency: varchar("quote_currency", { length: 3 }), value: decimal("value", { precision: 38, scale: 18 }).notNull(),
  priceBasis: varchar("price_basis", { length: 32 }).notNull(), adjustment: varchar("adjustment", { length: 20 }).notNull(), session: varchar("session", { length: 20 }).notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }), requestedAt: timestamp("requested_at", { withTimezone: true }), exchangeDate: date("exchange_date"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(), lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), source: varchar("source", { length: 32 }).notNull(),
  synthetic: boolean("synthetic").default(false).notNull(), status: varchar("status", { length: 12 }).default("ok").notNull(),
}, table => ({
  lookupIdx: index("market_provider_observations_lookup_idx").on(table.scopeKey, table.identityKey, table.dataset, table.observedAt, table.exchangeDate),
  expiryIdx: index("market_provider_observations_expiry_idx").on(table.expiresAt),
  historicalFxIdx: index("market_provider_observations_historical_fx_idx").on(table.scopeKey, table.identityKey, table.dataset, table.requestedAt),
  sourceCheck: check("market_provider_observations_source_check", sql`provider='twelve_data' and source='twelve_data' and not synthetic and value>0 and audience in ('internal_validation','member_display','public_demo') and status in ('ok','conflict') and fetched_at<=last_fetched_at and expires_at>fetched_at and (observed_at is null or observed_at<=fetched_at)`),
  basisCheck: check("market_provider_observations_basis_check", sql`(dataset='us_quote' and requested_at is null and currency='USD' and quote_currency is null and instrument_key is not null and mic_code is not null and exchange is not null and instrument_type in ('Common Stock','ETF') and price_basis='provider_quote_close' and adjustment='not_applicable' and session='regular' and observed_at is not null and exchange_date is null) or (dataset='us_daily_raw' and requested_at is null and currency='USD' and quote_currency is null and instrument_key is not null and mic_code is not null and exchange is not null and instrument_type in ('Common Stock','ETF') and price_basis='raw_close' and adjustment='none' and session='regular' and observed_at is null and exchange_date is not null) or (dataset='usd_krw' and requested_at is null and currency='USD' and quote_currency='KRW' and instrument_key is null and mic_code is null and exchange is null and instrument_type is null and price_basis='fx_rate' and adjustment='not_applicable' and session='not_applicable' and observed_at is not null and exchange_date is null) or (dataset='usd_krw_history' and currency='USD' and quote_currency='KRW' and instrument_key is null and mic_code is null and exchange is null and instrument_type is null and price_basis='fx_rate' and adjustment='not_applicable' and session='not_applicable' and observed_at is not null and exchange_date is null and requested_at is not null and observed_at<=requested_at and requested_at<=fetched_at)`),
})).enableRLS();

export const marketProviderActionCoverage = pgTable("market_provider_action_coverage", {
  coverageKey: varchar("coverage_key", { length: 64 }).primaryKey(), scopeKey: varchar("scope_key", { length: 64 }).notNull(), identityKey: varchar("identity_key", { length: 64 }).notNull(),
  instrumentKey: varchar("instrument_key", { length: 160 }).notNull(), ticker: varchar("ticker", { length: 32 }).notNull(), micCode: varchar("mic_code", { length: 4 }).notNull(),
  actionType: varchar("action_type", { length: 12 }).notNull(), startDate: date("start_date").notNull(), endDate: date("end_date").notNull(),
  status: varchar("status", { length: 12 }).notNull(), source: varchar("source", { length: 32 }).notNull(), sourceEndpoint: varchar("source_endpoint", { length: 20 }),
  sourceMeaning: varchar("source_meaning", { length: 40 }).notNull(), responseHash: varchar("response_hash", { length: 64 }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(), lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), synthetic: boolean("synthetic").default(false).notNull(),
}, table => ({
  lookupIdx: index("market_provider_action_coverage_lookup_idx").on(table.scopeKey, table.identityKey, table.actionType, table.startDate, table.endDate),
  expiryIdx: index("market_provider_action_coverage_expiry_idx").on(table.expiresAt),
  coverageCheck: check("market_provider_action_coverage_check", sql`action_type in ('split','dividend') and status in ('unknown','complete','conflict') and source='twelve_data' and not synthetic and start_date<=end_date and end_date-start_date<90 and fetched_at<=last_fetched_at and expires_at>fetched_at and ((status='unknown' and source_endpoint is null and source_meaning='not_collected' and response_hash is null) or (status in ('complete','conflict') and response_hash is not null and ((action_type='split' and source_endpoint='/splits' and source_meaning='provider_split_factors') or (action_type='dividend' and source_endpoint='/dividends' and source_meaning='unadjusted_cash_per_share'))))`),
})).enableRLS();

export const marketProviderCorporateActions = pgTable("market_provider_corporate_actions", {
  actionKey: varchar("action_key", { length: 64 }).primaryKey(), coverageKey: varchar("coverage_key", { length: 64 }).notNull().references(() => marketProviderActionCoverage.coverageKey, { onDelete: "cascade" }),
  eventKey: varchar("event_key", { length: 64 }).notNull(), actionType: varchar("action_type", { length: 12 }).notNull(), effectiveDate: date("effective_date").notNull(),
  fromFactor: decimal("from_factor", { precision: 38, scale: 18 }), toFactor: decimal("to_factor", { precision: 38, scale: 18 }),
  cashAmount: decimal("cash_amount", { precision: 38, scale: 18 }), currency: varchar("currency", { length: 3 }), fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
}, table => ({
  coverageIdx: index("market_provider_corporate_actions_coverage_idx").on(table.coverageKey, table.effectiveDate),
  valuesCheck: check("market_provider_corporate_actions_values_check", sql`(action_type='split' and from_factor is not null and to_factor is not null and from_factor>0 and to_factor>0 and cash_amount is null and currency is null) or (action_type='dividend' and from_factor is null and to_factor is null and cash_amount is not null and cash_amount>0 and currency is not null and currency='USD')`),
})).enableRLS();

// C-stage ephemeral execution artifacts. Trigger guards and FORCE RLS live in 0054.
const executionBytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
// Private service controls; no tenant grants. 0055 owns trigger/counter authority.
export const simulationExecutionService = pgTable("simulation_execution_service", {
  id: boolean("id").primaryKey().default(true), enabled: boolean("enabled").notNull().default(false),
  qaOnly: boolean("qa_only").notNull().default(true), qaOwners: uuid("qa_owners").array().notNull().default(sql`'{}'::uuid[]`),
  maxBytes: bigint("max_bytes", { mode: "number" }).notNull().default(134217728), maxCount: integer("max_count").notNull().default(8),
  maxCreating: integer("max_creating").notNull().default(1), maxHourly: integer("max_hourly").notNull().default(4),
  ownerIntervalSeconds: integer("owner_interval_seconds").notNull().default(60), cleanupMaxAgeSeconds: integer("cleanup_max_age_seconds").notNull().default(93600),
  backlogMaxAgeSeconds: integer("backlog_max_age_seconds").notNull().default(93600), usedBytes: bigint("used_bytes", { mode: "number" }).notNull().default(0),
  retained: integer("retained").notNull().default(0), creating: integer("creating").notNull().default(0),
  hourStartedAt: timestamp("hour_started_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`), hourly: integer("hourly").notNull().default(0),
  cleanupLease: uuid("cleanup_lease"), cleanupLeaseUntil: timestamp("cleanup_lease_until", { withTimezone: true }),
  cleanupStartedAt: timestamp("cleanup_started_at", { withTimezone: true }), cleanupSucceededAt: timestamp("cleanup_succeeded_at", { withTimezone: true }),
  cleanupFailedAt: timestamp("cleanup_failed_at", { withTimezone: true }), cleanupRemoved: integer("cleanup_removed").notNull().default(0),
  cleanupBacklog: integer("cleanup_backlog").notNull().default(0), cleanupOldestExpiredAt: timestamp("cleanup_oldest_expired_at", { withTimezone: true }),
}, t => ({
  singleton: check("simulation_execution_service_id_check",sql`${t.id}`),
  bytes: check("simulation_execution_service_max_bytes_check",sql`${t.maxBytes} between 1048576 and 536870912`),
  count: check("simulation_execution_service_max_count_check",sql`${t.maxCount} between 1 and 128`),
  concurrent: check("simulation_execution_service_max_creating_check",sql`${t.maxCreating} between 1 and 4`),
  hourlyLimit: check("simulation_execution_service_max_hourly_check",sql`${t.maxHourly} between 1 and 100`),
  interval: check("simulation_execution_service_owner_interval_seconds_check",sql`${t.ownerIntervalSeconds} between 0 and 86400`),
  cleanupAge: check("simulation_execution_service_cleanup_max_age_seconds_check",sql`${t.cleanupMaxAgeSeconds} between 60 and 93600`),
  backlogAge: check("simulation_execution_service_backlog_max_age_seconds_check",sql`${t.backlogMaxAgeSeconds} between 60 and 93600`),
  used: check("simulation_execution_service_used_bytes_check",sql`${t.usedBytes}>=0`), retained: check("simulation_execution_service_retained_check",sql`${t.retained}>=0`),
  creating: check("simulation_execution_service_creating_check",sql`${t.creating}>=0`), hourly: check("simulation_execution_service_hourly_check",sql`${t.hourly}>=0`),
}));
export const simulationExecutionFrequency = pgTable("simulation_execution_frequency", {
  ownerUserId: uuid("owner_user_id").primaryKey().references(() => appUsers.id, { onDelete: "cascade" }),
  lastAdmittedAt: timestamp("last_admitted_at", { withTimezone: true }).notNull(),
}).enableRLS();
export const simulationExecutions = pgTable("simulation_executions", {
  ownerUserId: uuid("owner_user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }), id: uuid("id").notNull(),
  binding: text("binding").notNull(), codec: text("codec").notNull(), projection: integer("projection").notNull(), model: text("model").notNull(), currency: text("currency").notNull(),
  manifest: jsonb("manifest").notNull(), commonData: executionBytea("common_data").notNull(), reservedBytes: bigint("reserved_bytes", { mode: "number" }).notNull(),
  state: text("state").default("creating").notNull(), createdAt: timestamp("created_at", { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }), expiresAt: timestamp("expires_at", { withTimezone: true }).default(sql`clock_timestamp()+interval '6 hours'`).notNull(),
}, t => ({ pk: primaryKey({ columns: [t.ownerUserId,t.id] }), expiry: index("simulation_executions_expiry").on(t.expiresAt), ownerBinding: uniqueIndex("simulation_executions_owner_binding").on(t.ownerUserId,t.binding), incomplete: index("simulation_executions_incomplete").on(t.createdAt).where(sql`${t.state}<>'ready'`),
  owner: pgPolicy("simulation_executions_owner", { to: tenantDatabaseRole, using: sql`${currentTenantOwns(t.ownerUserId)} and investment_plan_tenant_active()`, withCheck: sql`${currentTenantOwns(t.ownerUserId)} and investment_plan_tenant_active()` }),
  bindingCheck: check("simulation_executions_binding_check",sql`${t.binding} ~ '^[a-f0-9]{64}$'`), codecCheck:check("simulation_executions_codec_check",sql`length(${t.codec})<=80`),
  modelCheck:check("simulation_executions_model_check",sql`${t.model} in ('economic','bootstrap')`), currencyCheck:check("simulation_executions_currency_check",sql`${t.currency} in ('KRW','USD')`),
  manifestCheck:check("simulation_executions_manifest_check",sql`jsonb_typeof(${t.manifest})='object' and octet_length(${t.manifest}::text)<=131072`),
  dataCheck:check("simulation_executions_common_data_check",sql`octet_length(${t.commonData})<=2098176`), bytesCheck:check("simulation_executions_reserved_bytes_check",sql`${t.reservedBytes} between 1 and 100663296`), stateCheck:check("simulation_executions_state_check",sql`${t.state} in ('creating','ready','failed')`),
})).enableRLS();
export const simulationExecutionChunks=pgTable("simulation_execution_chunks", {
  ownerUserId:uuid("owner_user_id").notNull(),executionId:uuid("execution_id").notNull(),chunkIndex:integer("chunk_index").notNull(),manifest:jsonb("manifest").notNull(),data:executionBytea("data").notNull(),
}, t=>({pk:primaryKey({columns:[t.ownerUserId,t.executionId,t.chunkIndex]}),execution:foreignKey({columns:[t.ownerUserId,t.executionId],foreignColumns:[simulationExecutions.ownerUserId,simulationExecutions.id]}).onDelete("cascade"),
  owner:pgPolicy("simulation_chunks_owner",{to:tenantDatabaseRole,using:sql`${currentTenantOwns(t.ownerUserId)} and investment_plan_tenant_active()`,withCheck:sql`${currentTenantOwns(t.ownerUserId)} and investment_plan_tenant_active()`}),
  indexCheck:check("simulation_execution_chunks_chunk_index_check",sql`${t.chunkIndex} between 0 and 124`),manifestCheck:check("simulation_execution_chunks_manifest_check",sql`octet_length(${t.manifest}::text)<=1024`),dataCheck:check("simulation_execution_chunks_data_check",sql`octet_length(${t.data})<=615424`),
})).enableRLS();

// 0059 owns function/view privileges and FORCE RLS; the table shape stays in sync here.
export const tradeReliabilityRuntime = pgTable("trade_reliability_runtime", {
  singleton:boolean("singleton").primaryKey().notNull().default(true),
  mode:text("mode").notNull().default("legacy"),
  reason:text("reason").notNull().default("0059 installed; compatible release not activated"),
  changedAt:timestamp("changed_at",{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
},t=>[
  check("trade_reliability_runtime_singleton_check",sql`${t.singleton}`),
  check("trade_reliability_runtime_mode_check",sql`${t.mode} IN ('legacy','compatible','paused')`),
]).enableRLS();
export const nativeLedgerRevisions = pgTable("native_ledger_revisions", {
  id:uuid("id").defaultRandom().primaryKey(),
  canonicalOwnerUserId:uuid("canonical_owner_user_id").notNull().references(()=>appUsers.id),
  accountId:uuid("account_id").notNull().references(()=>accounts.id),
  operationId:uuid("operation_id").notNull(), markerSequence:integer("marker_sequence").notNull(),
  affectedAt:timestamp("affected_at",{withTimezone:true}).notNull(),recordedAt:timestamp("recorded_at",{withTimezone:true}).notNull().defaultNow(),
  reason:text("reason").notNull(),effectiveEntries:jsonb("effective_entries").notNull(),
},t=>[
  uniqueIndex("native_revision_owner_account_marker_unique").on(t.canonicalOwnerUserId,t.accountId,t.markerSequence),
  check("native_ledger_revisions_reason_check",sql`length(${t.reason}) BETWEEN 1 AND 300`),
  check("native_ledger_revisions_effective_entries_check",sql`jsonb_typeof(${t.effectiveEntries})='array' AND jsonb_array_length(${t.effectiveEntries}) BETWEEN 2 AND 501 AND octet_length(${t.effectiveEntries}::text)<=8000000`),
  pgPolicy("native_revision_owner",{for:"select",to:tenantDatabaseRole,using:currentTenantOwns(t.canonicalOwnerUserId)}),
]).enableRLS();
export const nativeOperationCancellations=pgTable("native_operation_cancellations",{
  canonicalOwnerUserId:uuid("canonical_owner_user_id").notNull().references(()=>appUsers.id),operationId:uuid("operation_id").notNull(),
  cancelledAt:timestamp("cancelled_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.canonicalOwnerUserId,t.operationId]}),pgPolicy("native_cancellation_owner",{for:"select",to:tenantDatabaseRole,using:currentTenantOwns(t.canonicalOwnerUserId)})]).enableRLS();
export const dailySnapshotWork=pgTable("daily_snapshot_work",{
  id:uuid("id").defaultRandom().primaryKey(),canonicalOwnerUserId:uuid("canonical_owner_user_id").notNull().references(()=>appUsers.id),
  accountId:uuid("account_id").notNull().references(()=>accounts.id),snapshotDate:date("snapshot_date").notNull(),stage:text("stage").notNull(),
  revision:integer("revision").notNull().default(0),status:text("status").notNull().default("pending"),attempts:integer("attempts").notNull().default(0),generation:integer("generation").notNull().default(0),
  leaseUntil:timestamp("lease_until",{withTimezone:true}),nextAttemptAt:timestamp("next_attempt_at",{withTimezone:true}),startedAt:timestamp("started_at",{withTimezone:true}),finishedAt:timestamp("finished_at",{withTimezone:true}),
  reason:text("reason"),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  uniqueIndex("daily_snapshot_work_cutoff_unique").on(t.accountId,t.snapshotDate,t.stage,t.revision),
  index("daily_snapshot_work_due").on(t.status,t.nextAttemptAt,t.snapshotDate),
  check("daily_snapshot_work_stage_check",sql`${t.stage} IN ('legacy','native')`),
  check("daily_snapshot_work_status_check",sql`${t.status} IN ('pending','running','completed','blocked','failed')`),
]).enableRLS();

// Only the 15-minute pre-cutoff window is retained, capped at 32 receipts per
// instrument/provider/day for 35 days. Completed snapshots own their evidence.
export const snapshotCutoffPriceObservations = pgTable("snapshot_cutoff_price_observations", {
  id: uuid("id").defaultRandom().primaryKey(), snapshotDate: date("snapshot_date").notNull(),
  ticker: varchar("ticker", { length: 50 }).notNull(), market: varchar("market", { length: 20 }).notNull(),
  currency: varchar("currency", { length: 10 }).notNull(), provider: varchar("provider", { length: 100 }).notNull(),
  source: varchar("source", { length: 100 }).notNull(), quoteType: varchar("quote_type", { length: 50 }).notNull(),
  price: decimal("price", { precision: 28, scale: 12 }).notNull(), observedAt: timestamp("observed_at", { withTimezone: true }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  storedAt: timestamp("stored_at", { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  timestampBasis: varchar("timestamp_basis", { length: 20 }).notNull(),
}, t => [
  uniqueIndex("cutoff_price_receipt_unique").on(t.snapshotDate, t.market, t.ticker, t.currency, t.provider, t.fetchedAt),
  index("cutoff_price_retention_idx").on(t.snapshotDate),
  check("cutoff_price_positive", sql`${t.price}>0`),
  check("cutoff_price_time_order", sql`${t.observedAt} is null or ${t.observedAt}<=${t.fetchedAt}`),
  check("cutoff_price_basis", sql`(${t.timestampBasis}='collection' and ${t.observedAt} is null) or (${t.timestampBasis}='provider' and ${t.observedAt} is not null)`),
  check("cutoff_price_date", sql`${t.snapshotDate}=(${t.fetchedAt} at time zone 'Asia/Seoul')::date`),
  check("cutoff_price_window", sql`(${t.fetchedAt} at time zone 'Asia/Seoul')::time between time '06:45' and time '07:00'`),
]).enableRLS();

export const snapshotCutoffFxObservations = pgTable("snapshot_cutoff_fx_observations", {
  id: uuid("id").defaultRandom().primaryKey(), snapshotDate: date("snapshot_date").notNull(),
  pair: varchar("pair", { length: 10 }).notNull(), provider: varchar("provider", { length: 100 }).notNull(),
  source: varchar("source", { length: 100 }).notNull(), rateDate: date("rate_date").notNull(),
  usdKrw: decimal("usd_krw", { precision: 20, scale: 6 }).notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }), rateKind: varchar("rate_kind", { length: 30 }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  storedAt: timestamp("stored_at", { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  timestampBasis: varchar("timestamp_basis", { length: 20 }).notNull(),
}, t => [
  uniqueIndex("cutoff_fx_receipt_unique").on(t.snapshotDate, t.pair, t.provider, t.fetchedAt),
  index("cutoff_fx_retention_idx").on(t.snapshotDate),
  check("cutoff_fx_pair", sql`${t.pair}='USD/KRW'`),
  check("cutoff_fx_positive", sql`${t.usdKrw}>0`),
  check("cutoff_fx_time_order", sql`${t.observedAt} is null or ${t.observedAt}<=${t.fetchedAt}`),
  check("cutoff_fx_basis", sql`(${t.timestampBasis}='collection' and ${t.observedAt} is null and ${t.rateKind} is null) or (${t.timestampBasis}='provider' and ${t.observedAt} is not null and ${t.rateKind} in ('spot','daily_reference'))`),
  check("cutoff_fx_date", sql`${t.snapshotDate}=(${t.fetchedAt} at time zone 'Asia/Seoul')::date`),
  check("cutoff_fx_window", sql`(${t.fetchedAt} at time zone 'Asia/Seoul')::time between time '06:45' and time '07:00'`),
]).enableRLS();

// Server-only immutable before-images; no tenant grants or public read surface.
export const holdingsSnapshotRepairArchive = pgTable("holdings_snapshot_repair_archive", {
 id:uuid("id").defaultRandom().primaryKey(),
 canonicalOwnerUserId:uuid("canonical_owner_user_id").notNull().references(()=>appUsers.id),
 accountId:uuid("account_id").references(()=>accounts.id), snapshotDate:date("snapshot_date").notNull(),
 revision:integer("revision").notNull(),portfolioId:uuid("portfolio_id").notNull(),
 portfolio:jsonb("portfolio").notNull(),positions:jsonb("positions").notNull(),
 createdAt:timestamp("created_at",{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
},t=>[uniqueIndex("holdings_snapshot_repair_archive_portfolio_id_revision_key").on(t.portfolioId,t.revision),
 check("holdings_snapshot_repair_archive_revision_check",sql`${t.revision}>0`),
 check("holdings_snapshot_repair_archive_check",sql`jsonb_typeof(${t.portfolio})='object' AND jsonb_typeof(${t.positions})='array'`)]).enableRLS();

export { instrumentCatalog } from "@/db/instrument-catalog-schema";

export const accountRealizedProfitReviews = pgTable("account_realized_profit_reviews", {
  canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
  accountId: uuid("account_id").notNull(),
  evidenceHash: varchar("evidence_hash", {length: 64}).notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  months: jsonb("months").notNull(),
  evidence: jsonb("evidence").notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).notNull().default(sql`clock_timestamp()`),
}, t => [
  primaryKey({columns: [t.accountId, t.evidenceHash]}),
  foreignKey({columns: [t.accountId, t.canonicalOwnerUserId], foreignColumns: [accounts.id, accounts.canonicalOwnerUserId]}).onDelete("cascade"),
  index("realized_review_latest").on(t.canonicalOwnerUserId, t.accountId, t.createdAt.desc(), t.evidenceHash.desc()),
  check("account_realized_profit_reviews_evidence_hash_check", sql`${t.evidenceHash} ~ '^[0-9a-f]{64}$'`),
  check("realized_review_dates", sql`${t.endDate} >= ${t.startDate}`),
  check("realized_review_months", sql`jsonb_typeof(${t.months}) = 'array' and jsonb_array_length(${t.months}) between 1 and 1200
    and jsonb_array_length(${t.months}) = (extract(year from ${t.endDate}) - extract(year from ${t.startDate}))*12
      + extract(month from ${t.endDate}) - extract(month from ${t.startDate}) + 1`),
  check("realized_review_provenance", sql`jsonb_typeof(${t.evidence}) = 'object' and ${t.evidence} @> '{"version":1,"basis":"broker_reported_realized_subtotals"}'::jsonb`),
  pgPolicy("realized_review_owner", {for:"select", to:tenantDatabaseRole, using:currentTenantOwns(t.canonicalOwnerUserId)}),
]).enableRLS();

export const accountHistoryReviews = pgTable("account_history_reviews", {
  canonicalOwnerUserId: uuid("canonical_owner_user_id").notNull(),
  accountId: uuid("account_id").notNull(),
  evidenceHash: varchar("evidence_hash", {length: 64}).notNull(),
  capturedRevision: integer("captured_revision").notNull(),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  excludedLabels: text("excluded_labels").array().notNull(),
  points: jsonb("points").notNull(),
  evidence: jsonb("evidence").notNull(),
  createdAt: timestamp("created_at", {withTimezone: true}).notNull().default(sql`clock_timestamp()`),
}, t => [
  primaryKey({columns: [t.accountId, t.evidenceHash]}),
  foreignKey({columns: [t.accountId, t.canonicalOwnerUserId], foreignColumns: [accounts.id, accounts.canonicalOwnerUserId]}).onDelete("cascade"),
  index("account_history_reviews_latest").on(t.canonicalOwnerUserId, t.accountId, t.createdAt.desc()),
  check("account_history_reviews_evidence_hash_check", sql`${t.evidenceHash} ~ '^[0-9a-f]{64}$'`),
  check("account_history_reviews_captured_revision_check", sql`${t.capturedRevision} >= 0`),
  check("account_history_reviews_dates_check", sql`${t.endDate} >= ${t.startDate} and ${t.endDate} - ${t.startDate} < 3660`),
  check("account_history_reviews_excluded_labels_check", sql`cardinality(${t.excludedLabels}) <= 100 and array_position(${t.excludedLabels}, NULL) is null`),
  check("account_history_reviews_points_check", sql`jsonb_typeof(${t.points}) = 'array' and jsonb_array_length(${t.points}) = ${t.endDate} - ${t.startDate} + 1`),
  check("account_history_reviews_evidence_check", sql`jsonb_typeof(${t.evidence}) = 'object' and ${t.evidence} @> '{"version":1,"basis":"reviewed_holdings_excluding_cash","currency":"KRW"}'::jsonb`),
  pgPolicy("account_history_reviews_owner", {for:"select", to:tenantDatabaseRole, using:currentTenantOwns(t.canonicalOwnerUserId)}),
]).enableRLS();

export const recoveredCloseValuations=pgTable('recovered_close_valuations',{
 canonicalOwnerUserId:uuid('canonical_owner_user_id').notNull().references(()=>appUsers.id),
 accountId:uuid('account_id').notNull(),revision:integer('revision').notNull(),
 valuationDate:date('valuation_date').notNull(),valueKrw:decimal('value_krw',{precision:36,scale:12}).notNull(),
 evidence:jsonb('evidence').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().default(sql`clock_timestamp()`),
},t=>[primaryKey({columns:[t.accountId,t.revision,t.valuationDate]}),
 foreignKey({columns:[t.accountId,t.canonicalOwnerUserId],foreignColumns:[accounts.id,accounts.canonicalOwnerUserId]}).onDelete('restrict'),
 check('recovered_close_valuations_revision_check',sql`${t.revision}>0`),
 check('recovered_close_valuations_value_krw_check',sql`${t.valueKrw}>0`),
 check('recovered_close_valuations_evidence_check',sql`jsonb_typeof(${t.evidence})='object'`),
 pgPolicy('recovered_close_valuations_owner',{for:'select',to:tenantDatabaseRole,using:currentTenantOwns(t.canonicalOwnerUserId)})]).enableRLS();
