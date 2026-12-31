-- Optional market cache. Install in one transaction as the market service role.
-- The public Drizzle ledger and every imported price remain untouched.
CREATE SCHEMA cairn_market;
REVOKE ALL ON SCHEMA cairn_market FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
CREATE TABLE cairn_market.kis_history_pairs (
  market text NOT NULL, currency text NOT NULL, ticker text NOT NULL, date date NOT NULL,
  close_price numeric(28,12) NOT NULL CHECK(close_price > 0 AND close_price < 'Infinity'::numeric),
  adjusted_close_price numeric(28,12) NOT NULL CHECK(adjusted_close_price > 0 AND adjusted_close_price < 'Infinity'::numeric),
  provider_exchange text NOT NULL,
  fetched_at timestamptz NOT NULL, adjusted_close_fetched_at timestamptz NOT NULL,
  PRIMARY KEY (market, currency, ticker, date),
  CHECK (ticker ~ '^[A-Z0-9][A-Z0-9.-]{0,19}$'),
  CHECK ((market='korea' AND currency='KRW' AND provider_exchange='KRX') OR
         (market='us' AND currency='USD' AND provider_exchange IN ('NAS','NYS','AMS'))),
  CHECK (isfinite(fetched_at) AND isfinite(adjusted_close_fetched_at) AND
         fetched_at <= adjusted_close_fetched_at AND
         date < (fetched_at AT TIME ZONE (CASE WHEN market='us' THEN 'America/New_York' ELSE 'Asia/Seoul' END))::date)
);
REVOKE ALL ON cairn_market.kis_history_pairs FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
-- Only unbound legacy observations may have an independent research companion.
-- An updated primary source immediately supersedes its old companion.
-- This statement alone also upgrades the installed view in place. The
-- additional import labels must have no provider or adjustment provenance.
CREATE OR REPLACE VIEW cairn_market.unbound_imports AS
  SELECT market,currency,ticker,date FROM public.asset_price_snapshots
  WHERE NOT is_sample AND legacy_base44_id IS NOT NULL
    AND (source IN ('yahoo','kis') OR (adjusted_close_basis IS NULL AND (
      (market='korea' AND currency='KRW' AND source IN ('kis_backfill','naver_sise_json_backfill'))
      OR (market='us' AND currency='USD' AND source IN ('kis_backfill','kis_overseas_dailyprice'))
    )))
    AND provider_symbol IS NULL AND provider_exchange IS NULL AND fetched_at IS NULL
    AND adjusted_close_provider IS NULL AND adjusted_close_source IS NULL AND adjusted_close_fetched_at IS NULL;
REVOKE ALL ON cairn_market.unbound_imports FROM PUBLIC, varda_tenant_app;
--> statement-breakpoint
CREATE VIEW cairn_market.simulation_prices AS
  SELECT p.market,p.currency,p.ticker,p.date,p.is_sample,
    CASE WHEN k.date IS NULL THEN p.close_price ELSE k.close_price END AS close_price,
    CASE WHEN k.date IS NULL THEN p.source ELSE k.prefix||':raw_v2' END AS source,
    CASE WHEN k.date IS NULL THEN p.provider_symbol ELSE k.ticker END AS provider_symbol,
    CASE WHEN k.date IS NULL THEN p.provider_exchange ELSE k.provider_exchange END AS provider_exchange,
    CASE WHEN k.date IS NULL THEN p.fetched_at ELSE k.fetched_at END AS fetched_at,
    CASE WHEN k.date IS NULL THEN p.adjusted_close_price ELSE k.adjusted_close_price END AS adjusted_close_price,
    CASE WHEN k.date IS NULL THEN p.adjusted_close_basis ELSE 'provider_adjusted_close_v1' END AS adjusted_close_basis,
    CASE WHEN k.date IS NULL THEN p.adjusted_close_provider ELSE 'kis' END AS adjusted_close_provider,
    CASE WHEN k.date IS NULL THEN p.adjusted_close_source ELSE k.prefix||':adjusted_v1' END AS adjusted_close_source,
    CASE WHEN k.date IS NULL THEN p.adjusted_close_fetched_at ELSE k.adjusted_close_fetched_at END AS adjusted_close_fetched_at
  FROM public.asset_price_snapshots p LEFT JOIN (
    SELECT b.*, CASE WHEN b.market='korea' THEN 'kis_domestic_itemchartprice'
      ELSE 'kis_overseas_dailyprice:'||b.provider_exchange END AS prefix
    FROM cairn_market.kis_history_pairs b JOIN cairn_market.unbound_imports USING(market,currency,ticker,date)
  ) k USING(market,currency,ticker,date);
REVOKE ALL ON cairn_market.simulation_prices FROM PUBLIC, varda_tenant_app;
