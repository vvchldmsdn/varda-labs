-- Regular closing frames are before 07:00. Only actual collection is inclusive.
-- Replace the existing trigger function; do not rewrite any historic evidence.
CREATE OR REPLACE FUNCTION enqueue_holdings_snapshot_revision() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public.daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage,revision)
 SELECT NEW.canonical_owner_user_id,NEW.account_id,s.snapshot_date,'legacy',NEW.marker_sequence
 FROM public.daily_portfolio_snapshots s
 WHERE s.canonical_owner_user_id=NEW.canonical_owner_user_id AND s.account_id=NEW.account_id
   AND s.source='varda_manual_daily_snapshot' AND NOT s.is_sample
   AND (NEW.affected_at<coalesce(s.cycle_end_at,(s.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')
    OR (NEW.affected_at=coalesce(s.cycle_end_at,(s.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')
        AND (s.description like '%valuation_policy=execution_collection_v1%' OR
             s.cycle_end_at>(s.snapshot_date::timestamp AT TIME ZONE 'Asia/Seoul')+interval '7 hours')))
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION enqueue_holdings_snapshot_revision() FROM PUBLIC,varda_tenant_app;
--> statement-breakpoint
-- An approval is still immutable and must contain a point for every day.
-- Allow the same ten-year upper bound as the period-performance reader.
ALTER TABLE account_history_reviews
  DROP CONSTRAINT account_history_reviews_dates_check,
  ADD CONSTRAINT account_history_reviews_dates_check
    CHECK (end_date >= start_date AND end_date - start_date < 3660);
