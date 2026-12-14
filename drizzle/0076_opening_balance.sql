-- Historical evidence stays immutable. NULL never means a zero quote.
ALTER TABLE public.assets ALTER COLUMN current_price DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE public.holding_onboarding_evidence
  ADD COLUMN balance_date date,
  ALTER COLUMN current_price DROP NOT NULL,
  ADD CONSTRAINT opening_balance_evidence_check CHECK (
    (balance_date IS NULL OR balance_date <= (recorded_at AT TIME ZONE 'Asia/Seoul')::date)
    AND (current_price IS NOT NULL OR
      (balance_date IS NOT NULL AND price_source = 'pending_onboarding' AND price_as_of IS NULL AND reported_return_pct IS NULL))
  );
