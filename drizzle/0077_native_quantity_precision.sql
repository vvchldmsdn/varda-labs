-- Keep the existing 14 integer places while widening fractional shares.
ALTER TABLE public.assets ALTER COLUMN quantity TYPE numeric(22, 8);
--> statement-breakpoint
ALTER TABLE public.holding_onboarding_evidence ALTER COLUMN quantity TYPE numeric(22, 8);
--> statement-breakpoint
ALTER TABLE public.holding_state_corrections
  ALTER COLUMN previous_quantity TYPE numeric(22, 8),
  ALTER COLUMN corrected_quantity TYPE numeric(22, 8);
