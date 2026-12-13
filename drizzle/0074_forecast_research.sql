-- Public-market research only. No owner, account, user input or trading authority.
CREATE SCHEMA cairn_forecast;
--> statement-breakpoint
REVOKE ALL ON SCHEMA cairn_forecast FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
CREATE TABLE cairn_forecast.observations (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 series text NOT NULL, source text NOT NULL, series_id text NOT NULL, unit text NOT NULL,
 period date NOT NULL, value double precision,
 released_at timestamptz, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 details jsonb NOT NULL CHECK (jsonb_typeof(details)='object' AND octet_length(details::text)<=8192),
 fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
 CHECK (value IS NULL OR (value > '-Infinity'::float8 AND value < 'Infinity'::float8))
);
--> statement-breakpoint
CREATE INDEX forecast_asof ON cairn_forecast.observations(series,period,received_at DESC,id DESC);
--> statement-breakpoint
CREATE TABLE cairn_forecast.series_state (
 series text PRIMARY KEY, checked_at timestamptz NOT NULL, last_success timestamptz,
 cursor_before date, repair_from date, issues text[] NOT NULL, attempts integer NOT NULL,
 calls integer NOT NULL, added integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE cairn_forecast.jobs (
 day date PRIMARY KEY, lease uuid NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz, status text NOT NULL CHECK(status IN ('running','completed','partial','failed')),
 summary jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE TABLE cairn_forecast.runs (
 version text NOT NULL, benchmark text NOT NULL, kind text NOT NULL CHECK(kind IN ('live','retro')),
 cutoff date NOT NULL, horizon smallint NOT NULL CHECK(horizon IN (21,63,126)), alternate boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), manifest jsonb NOT NULL, snapshot jsonb NOT NULL,
 scored_at timestamptz, outcome_end date, score jsonb, outcome_hash text,
 PRIMARY KEY(version,benchmark,kind,cutoff,horizon,alternate),
 CHECK ((score IS NULL AND scored_at IS NULL AND outcome_end IS NULL AND outcome_hash IS NULL) OR
   (score IS NOT NULL AND scored_at IS NOT NULL AND outcome_end IS NOT NULL AND outcome_end>cutoff AND outcome_hash IS NOT NULL)),
 CHECK (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=1048576)
);
--> statement-breakpoint
CREATE INDEX forecast_pending ON cairn_forecast.runs(cutoff) WHERE scored_at IS NULL;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA cairn_forecast FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cairn_forecast FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
ALTER TABLE cairn_forecast.observations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cairn_forecast.series_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cairn_forecast.jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cairn_forecast.runs ENABLE ROW LEVEL SECURITY;
