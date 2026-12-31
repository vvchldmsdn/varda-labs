-- Owner-bound personal notebook. Never write personal inputs to cairn_forecast.
CREATE TABLE public.personal_forecasts (
  owner_user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  scope_key text NOT NULL CHECK(length(scope_key) BETWEEN 1 AND 128),
  id text NOT NULL CHECK(id ~ '^[0-9a-f]{64}$'),
  origin date NOT NULL,
  horizon integer NOT NULL CHECK(horizon IN (63,126,252)),
  lookback integer NOT NULL CHECK(lookback IN (90,252,504)),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  original jsonb NOT NULL CHECK(jsonb_typeof(original)='object' AND octet_length(original::text)<=262144
    AND original->'run'->>'id'=id AND jsonb_array_length(original->'run'->'model'->'bands')=horizon+1),
  PRIMARY KEY(owner_user_id,scope_key,id),
  UNIQUE(owner_user_id,scope_key,origin,horizon,lookback)
);
--> statement-breakpoint
ALTER TABLE public.personal_forecasts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.personal_forecasts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY personal_forecasts_tenant_v1 ON public.personal_forecasts FOR ALL TO varda_tenant_app
USING (owner_user_id=nullif(current_setting('app.current_user_id',true),'')::uuid AND public.investment_plan_tenant_active())
WITH CHECK (owner_user_id=nullif(current_setting('app.current_user_id',true),'')::uuid AND public.investment_plan_tenant_active());
--> statement-breakpoint
REVOKE ALL ON public.personal_forecasts FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.personal_forecasts TO varda_tenant_app;
