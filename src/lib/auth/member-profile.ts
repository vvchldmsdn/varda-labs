import "server-only";

import { createHash } from "node:crypto";
import { sqlClient } from "@/db/client";
import { runTenantReadTransaction } from "@/db/tenant-transaction-context";
import { readSharedBackendRuntime } from "@/lib/shared-backend/runtime";
import { resolveCurrentTenantContext } from "./current-tenant-context";
import { readCurrentSessionSubject } from "./current-session-subject";
import { readCurrentNeonSession } from "./current-neon-session";
import { lockName } from "./self-service-tenant-onboarding-write";

const digest = (input: string) => createHash("sha256").update(input).digest("hex");

export async function currentMember() {
  const runtime = await readSharedBackendRuntime();
  if (runtime.betaAccess !== "service" || !runtime.mutations) return null;
  const session = await readCurrentSessionSubject();
  if (session.state !== "authenticated") return null;
  const tenant = await resolveCurrentTenantContext();
  if (!tenant.ok) return null;
  const owner = tenant.tenantContext.ownerUserId;
  const { provider, providerSubject: subject } = session;
  let signedInAt = session.signedInAt;
  let sessionId: string | null = null;
  if (provider === "neon_auth") {
    const neon = await readCurrentNeonSession(true);
    if (neon.state !== "read" || neon.data.user.id !== subject || !neon.data.session?.id ||
        neon.data.session.userId !== subject || !neon.data.user.emailVerified) return null;
    sessionId = neon.data.session.id;
    signedInAt = new Date(neon.data.session.createdAt).toISOString();
  }
  if (!signedInAt || !Number.isFinite(Date.parse(signedInAt))) return null;
  const binding = digest(JSON.stringify(["member-v1", provider, subject, owner, sessionId, signedInAt]));
  return { owner, provider, subject, sessionId, signedInAt, binding };
}

type Member = NonNullable<Awaited<ReturnType<typeof currentMember>>>;
const EVENTS = `
 native as (
   select id,account_id,native_sequence,recorded_at,native_data->'event' as event,
    case when native_data#>>'{event,type}'='opening' then native_data->'state' end as opening
   from public.effective_native_ledger_entries
   where canonical_owner_user_id=$1::uuid and native_data#>>'{event,type}' in ('opening','buy','sell')
 ), legacy as (
   select id,account_id,asset_id,event_date,event_type,recorded_at,ticker,asset_name,
     amount_krw::text,quantity_delta::text,price::text,fx_rate::text,corrects_event_id
   from public.event_ledger_entries
   where canonical_owner_user_id=$1::uuid and native_data is null and not is_sample and event_type in ('buy','sell')
 )`;

export async function readMemberSummary(member: Member) {
  const [[row]] = await runTenantReadTransaction(member.owner, tx => [tx.query(`
    with ${EVENTS}
    select
      (select count(*)::int from public.assets where canonical_owner_user_id=$1::uuid and archived_at is null and quantity>0) holdings,
      ((select count(*) from native where event->>'type' in ('buy','sell'))+(select count(*) from legacy))::int trades
  `, [member.owner])]);
  if (!row || typeof row.holdings !== "number" || typeof row.trades !== "number") throw Error("Invalid summary");
  return { holdings: row.holdings, trades: row.trades, binding: member.binding,
    signedInAt: member.signedInAt,
    storage: {
      ledger: digest(`native-ledger\0${member.provider}\0${member.subject}`),
      holding: digest(`holding-draft:${member.owner}`),
      allocation: digest(["contribution-effect", member.provider, member.subject, member.owner].join("\0")),
    },
  };
}

export type MemberSummary = Awaited<ReturnType<typeof readMemberSummary>>;

// One RLS-scoped statement keeps corrections and positions on the same snapshot.
// Explicit projections only. Numeric SQL columns are text, including missing costs.
// Never export the request payload, credentials, raw broker evidence or settings.
export async function exportMemberRecords(member: Member) {
  const [[row]] = await runTenantReadTransaction(member.owner, tx => [tx.query(`
  with ${EVENTS},
  instruments as (
    select id,account_id,name,ticker,market,currency,quantity::text,average_cost::text,target_weight::text,archived_at
    from public.assets where canonical_owner_user_id=$1::uuid
  ), initial as (
    select account_id,asset_id,quantity::text,average_cost::text,currency,balance_date,price_as_of,recorded_at
    from public.holding_onboarding_evidence where canonical_owner_user_id=$1::uuid
  ), policies as (
    select id,scope_kind,scope_account_id,scope_portfolio_group_id,effective_service_date,lifecycle_status,approved_at
    from public.portfolio_target_policy_revisions where canonical_owner_user_id=$1::uuid
  ), targets as (
    select approval_revision_id,account_id,asset_id,ticker,currency,target_weight_bps
    from public.portfolio_target_policy_rows where canonical_owner_user_id=$1::uuid
  ), planned as (
    select approval_revision_id,account_id,plan_row_id,asset_name,ticker,currency,target_weight_bps
    from public.portfolio_target_plan_rows where canonical_owner_user_id=$1::uuid
  ), accounts_export as (
    select id,name,currency,is_active from public.accounts where canonical_owner_user_id=$1::uuid
  )
  select jsonb_build_object(
    'version',1,'exportedAt',statement_timestamp(),
    'accounts',coalesce((select jsonb_agg(a order by id) from accounts_export a),'[]'),
    'assets',coalesce((select jsonb_agg(i order by id) from instruments i),'[]'),
    'initialHoldings',coalesce((select jsonb_agg(i order by recorded_at,asset_id) from initial i),'[]'),
    'openings',coalesce((select jsonb_agg(opening order by account_id) from native where opening is not null),'[]'),
    'trades',coalesce((select jsonb_agg(to_jsonb(n)-'opening' order by account_id,native_sequence)
        from native n where event->>'type' in ('buy','sell')),'[]'),
    'legacyTradeRecords',coalesce((select jsonb_agg(l order by event_date,recorded_at,id) from legacy l),'[]'),
    'targetPolicies',coalesce((select jsonb_agg(p order by approved_at,id) from policies p),'[]'),
    'targets',coalesce((select jsonb_agg(t order by approval_revision_id,asset_id) from targets t),'[]'),
    'plannedTargets',coalesce((select jsonb_agg(p order by approval_revision_id,plan_row_id) from planned p),'[]')
  )::text as document`,[member.owner])]);
  if (!row || typeof row.document !== "string") throw Error("Export failed");
  return row.document;
}

export async function closeMember(member: Member, receipt: string) {
  const results = await sqlClient.transaction(tx => [
    tx.query("set local lock_timeout='3s'"),
    tx.query("set local statement_timeout='15s'"),
    tx.query("select set_config('app.current_user_id',$1,true),set_config('app.trade_reliability_version','0059',true)",[member.owner]),
    tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[lockName(member.provider,member.subject)]),
    tx.query("select cairn_profile.close_member($1::uuid,$2,$3,$4,$5::timestamptz,$6) as result",
      [member.owner,member.provider,member.subject,member.sessionId,member.signedInAt,receipt]),
  ]);
  return results.at(-1)?.[0]?.result;
}

// The caller supplies an unpredictable, single-use receipt. A lost response
// can be checked even after the corresponding session has been removed.
export async function closureCommitted(receipt: string) {
  const rows = await sqlClient.query(
    "select 1 from cairn_profile.revocations where receipt=sha256(convert_to($1,'UTF8')) and expires_at>clock_timestamp()",
    [receipt]);
  return rows.length === 1;
}
