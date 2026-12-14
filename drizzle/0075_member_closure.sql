-- Cascade triggers inherit the caller's restricted path. Resolve the parent
-- explicitly, including when a reviewed account is removed during closure.
ALTER FUNCTION public.preserve_account_history_review() SET search_path TO pg_catalog, public, pg_temp;
--> statement-breakpoint
-- Server-only, single-transaction membership cancellation. No tenant role
-- gains DELETE or EXECUTE. Never disable triggers or change replication mode.
CREATE SCHEMA cairn_profile;
REVOKE ALL ON SCHEMA cairn_profile FROM PUBLIC, varda_tenant_app;

-- Older tables were expanded with nullable canonical IDs but without FKs.
-- Protect new writes (including delayed requests) without relabelling historical rows.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY[
  'accounts','assets','asset_groups','asset_group_members','event_ledger_entries',
  'account_balance_snapshots','market_regime_daily','transactions','fixed_transactions',
  'goals','monthly_incomes','settings'
 ] LOOP
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT member_closure_owner_fk FOREIGN KEY (canonical_owner_user_id) REFERENCES public.app_users(id) NOT VALID', t);
 END LOOP;
END $$;
--> statement-breakpoint
-- The active marker cannot be set by a session GUC. It exists only within
-- close_member, and is removed before the transaction commits.
CREATE TABLE cairn_profile.erasing (
 xid xid8 PRIMARY KEY, owner_id uuid NOT NULL
);
-- A signed Naver JWT can outlive the mapping. A Neon session cookie can also
-- remain in the SDK cache. Keep only a digest for the credential lifetime.
CREATE TABLE cairn_profile.revocations (
 binding bytea PRIMARY KEY, revoked_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 receipt bytea UNIQUE NOT NULL
);
REVOKE ALL ON ALL TABLES IN SCHEMA cairn_profile FROM PUBLIC, varda_tenant_app;
ALTER TABLE cairn_profile.erasing ENABLE ROW LEVEL SECURITY;
ALTER TABLE cairn_profile.revocations ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION cairn_profile.subject_key(provider text, subject text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT sha256(convert_to(provider || ':' || subject, 'UTF8'))
$$;

-- Serialize identity re-creation as well as financial writes. A fresh Naver
-- sign-in can open a new portfolio, but a token predating closure cannot.
CREATE FUNCTION cairn_profile.guard_new_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS (SELECT FROM cairn_profile.revocations
     WHERE binding=cairn_profile.subject_key(NEW.provider,NEW.provider_subject)
       AND expires_at>clock_timestamp()
       AND (NEW.provider<>'naver' OR revoked_at >= coalesce(
         nullif(current_setting('app.naver_signin_at',true),'')::timestamptz,'-infinity'))) THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='sign_in_again';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER closed_member_signin BEFORE INSERT ON public.auth_identities
 FOR EACH ROW EXECUTE FUNCTION cairn_profile.guard_new_identity();

-- Ordinary corrections, archival writes, and broker evidence remain immutable.
-- Only rows belonging to the account being removed in this transaction qualify.
CREATE FUNCTION cairn_profile.guard_member_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target_owner uuid;
BEGIN
 IF TG_TABLE_NAME='identity_pairing_intents' THEN target_owner:=OLD.target_app_user_id;
 ELSIF TG_TABLE_NAME='identity_pairing_intent_events' THEN
  SELECT target_app_user_id INTO STRICT target_owner FROM public.identity_pairing_intents
   WHERE id=OLD.identity_pairing_intent_id;
 ELSE target_owner:=OLD.canonical_owner_user_id;
 END IF;
 IF NOT EXISTS (SELECT FROM cairn_profile.erasing e WHERE xid=pg_current_xact_id_if_assigned()
       AND e.owner_id=target_owner) THEN
  RAISE EXCEPTION USING ERRCODE='N0002', MESSAGE='member_evidence_required';
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cairn_profile FROM PUBLIC,varda_tenant_app;
--> statement-breakpoint
-- Keep the existing INSERT/UPDATE validators. Only the DELETE condition changes.
DROP TRIGGER native_account_lifecycle_guard ON public.accounts;
CREATE CONSTRAINT TRIGGER native_account_lifecycle_guard AFTER INSERT OR UPDATE ON public.accounts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_native_account_lifecycle();
CREATE TRIGGER native_member_delete_guard BEFORE DELETE ON public.accounts
 FOR EACH ROW WHEN (OLD.native_state IS NOT NULL) EXECUTE FUNCTION cairn_profile.guard_member_delete();

DROP TRIGGER holdings_snapshot_archive_immutable ON public.holdings_snapshot_repair_archive;
CREATE TRIGGER holdings_snapshot_archive_immutable BEFORE UPDATE ON public.holdings_snapshot_repair_archive
 FOR EACH ROW EXECUTE FUNCTION public.guard_holdings_snapshot_archive();
CREATE TRIGGER holdings_snapshot_archive_delete BEFORE DELETE ON public.holdings_snapshot_repair_archive
 FOR EACH ROW EXECUTE FUNCTION cairn_profile.guard_member_delete();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['identity_pairing_intents','identity_pairing_intent_events'] LOOP
  EXECUTE format('DROP TRIGGER %I ON public.%I',t || '_append_only', t);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_identity_pairing_evidence_mutation()',t || '_append_only',t);
  EXECUTE format('CREATE TRIGGER member_pairing_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION cairn_profile.guard_member_delete()',t);
 END LOOP;
 -- This optional recovery migration is not installed on all branches.
 IF to_regclass('public.recovered_close_valuations') IS NOT NULL THEN
  DROP TRIGGER recovered_close_valuations_immutable ON public.recovered_close_valuations;
  CREATE TRIGGER recovered_close_valuations_immutable BEFORE UPDATE ON public.recovered_close_valuations
    FOR EACH ROW EXECUTE FUNCTION public.reject_recovered_close_valuation_mutation();
  CREATE TRIGGER recovered_close_valuations_delete BEFORE DELETE ON public.recovered_close_valuations
    FOR EACH ROW EXECUTE FUNCTION cairn_profile.guard_member_delete();
 END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION cairn_profile.close_member(p_owner uuid,p_provider text,p_subject text,
 p_session text,p_signed_in_at timestamptz,p_receipt text) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE now_at timestamptz; marker bytea;
BEGIN
 IF p_provider IS NULL OR p_provider NOT IN ('neon_auth','naver') OR p_subject IS NULL
     OR p_receipt IS NULL OR p_receipt !~ '^[a-f0-9]{64}$'
     OR p_owner IS DISTINCT FROM nullif(current_setting('app.current_user_id',true),'')::uuid THEN
  RETURN 'unauthorized';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('varda.portfolio_mutation.v1:'||p_owner::text,0));
 PERFORM public.assert_trade_reliability_write();
 PERFORM FROM public.app_users WHERE id=p_owner AND status='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unauthorized'; END IF;
 PERFORM FROM public.auth_identities WHERE app_user_id=p_owner FOR UPDATE;
 IF NOT EXISTS (SELECT FROM public.auth_identities WHERE app_user_id=p_owner AND status='active'
     AND provider=p_provider AND provider_subject=p_subject) THEN RETURN 'unauthorized'; END IF;
 IF (SELECT count(*) FROM public.auth_identities WHERE app_user_id=p_owner)<>1 THEN
  RETURN 'linked_accounts';
 END IF;
 now_at:=clock_timestamp();
 IF p_signed_in_at IS NULL OR p_signed_in_at NOT BETWEEN now_at-interval '5 minutes' AND now_at THEN
  RETURN 'reauthenticate';
 END IF;
 marker:=cairn_profile.subject_key(p_provider,p_subject);
 IF EXISTS (SELECT FROM cairn_profile.revocations WHERE binding=marker AND revoked_at>=p_signed_in_at)
 THEN RETURN 'reauthenticate'; END IF;

 -- Neon Auth must be on the same DB branch with a live, verified session.
 -- No DDL, admin API keys or separate provider-side commit. Missing privileges,
 -- schema drift or incomplete provider cascades roll the entire request back.
 IF p_provider='neon_auth' THEN
  PERFORM FROM neon_auth."user" u JOIN neon_auth.session s ON s."userId"=u.id
   WHERE u.id::text=p_subject AND s.id::text=p_session AND u."emailVerified"
    AND s."expiresAt">now_at AND s."createdAt" BETWEEN now_at-interval '5 minutes' AND now_at
   FOR UPDATE OF u,s;
  IF NOT FOUND THEN RETURN 'reauthenticate'; END IF;
 END IF;

 INSERT INTO cairn_profile.erasing VALUES(pg_current_xact_id(),p_owner);
 DELETE FROM public.daily_snapshot_work WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.native_operation_cancellations WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.native_ledger_revisions WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.holdings_snapshot_repair_archive WHERE canonical_owner_user_id=p_owner;
 IF to_regclass('public.recovered_close_valuations') IS NOT NULL THEN
  DELETE FROM public.recovered_close_valuations WHERE canonical_owner_user_id=p_owner;
 END IF;
 DELETE FROM public.daily_position_snapshots WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.daily_portfolio_snapshots WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.account_balance_snapshots WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.market_regime_daily WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.contribution_effects WHERE owner_user_id=p_owner;
 DELETE FROM public.event_ledger_entries WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.broker_recovery_batches WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.holding_onboarding_evidence WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.holding_state_corrections WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.holding_lifecycle_events WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.simulation_scenario_approval_lifecycle_events e USING public.simulation_scenario_approval_revisions r
   WHERE e.approval_revision_id=r.id AND r.owner_user_id=p_owner;
 DELETE FROM public.simulation_scenario_approval_vector_rows v USING public.simulation_scenario_approval_revisions r
   WHERE v.approval_revision_id=r.id AND r.owner_user_id=p_owner;
 DELETE FROM public.simulation_scenario_approval_revisions WHERE owner_user_id=p_owner;
 DELETE FROM public.target_policy_approval_lifecycle_events e USING public.target_policy_approval_revisions r
   WHERE e.approval_revision_id=r.id AND r.owner_user_id=p_owner;
 DELETE FROM public.target_policy_approval_vector_rows v USING public.target_policy_approval_revisions r
   WHERE v.approval_revision_id=r.id AND r.owner_user_id=p_owner;
 DELETE FROM public.target_policy_approval_revisions WHERE owner_user_id=p_owner;
 DELETE FROM public.portfolio_target_policy_lifecycle_events WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_target_plan_rows WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_target_policy_rows WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_target_policy_revisions WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_group_account_memberships WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_group_asset_memberships WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.portfolio_groups WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.asset_group_members WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.asset_groups WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.goals WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.monthly_incomes WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.fixed_transactions WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.transactions WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.settings WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.assets WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.accounts WHERE canonical_owner_user_id=p_owner;
 DELETE FROM public.identity_pairing_intent_events e USING public.identity_pairing_intents i
    WHERE e.identity_pairing_intent_id=i.id AND i.target_app_user_id=p_owner;
 DELETE FROM public.identity_pairing_intents WHERE target_app_user_id=p_owner;
 DELETE FROM public.auth_identities WHERE app_user_id=p_owner;
 UPDATE public.simulation_execution_service SET qa_owners=array_remove(qa_owners,p_owner)
   WHERE p_owner=ANY(qa_owners);
 -- Existing ON DELETE CASCADE removes member activity, portfolio drafts,
 -- simulation executions/chunks/frequency, plans and contribution plans.
 DELETE FROM public.app_users WHERE id=p_owner;
 IF NOT FOUND THEN RAISE EXCEPTION 'member_not_removed'; END IF;

 IF p_provider='neon_auth' THEN
  DELETE FROM neon_auth."user" WHERE id::text=p_subject;
  IF NOT FOUND OR EXISTS(SELECT FROM neon_auth.session WHERE "userId"::text=p_subject)
    OR EXISTS(SELECT FROM neon_auth.account WHERE "userId"::text=p_subject) THEN
   RAISE EXCEPTION 'provider_incomplete';
  END IF;
 END IF;
 -- Start the credential fence after teardown, even when waiting on a lock.
 now_at:=clock_timestamp();
 DELETE FROM cairn_profile.revocations WHERE expires_at<=now_at;
 INSERT INTO cairn_profile.revocations VALUES(marker,now_at,now_at+
   CASE WHEN p_provider='naver' THEN interval '8 hours' ELSE interval '60 seconds' END,
   sha256(convert_to(p_receipt,'UTF8')))
   ON CONFLICT(binding) DO UPDATE SET revoked_at=excluded.revoked_at, expires_at=excluded.expires_at,
    receipt=excluded.receipt;
 DELETE FROM cairn_profile.erasing WHERE xid=pg_current_xact_id();
 RETURN 'deleted';
END $$;
REVOKE ALL ON FUNCTION cairn_profile.close_member(uuid,text,text,text,timestamptz,text) FROM PUBLIC,varda_tenant_app;
