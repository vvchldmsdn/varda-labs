-- Preserve immutable markers, owner lock, lifecycle, release and queue fences.
-- The opening survives even when the last effective trade is voided.
ALTER TABLE native_ledger_revisions DROP CONSTRAINT native_ledger_revisions_effective_entries_check;
ALTER TABLE native_ledger_revisions ADD CONSTRAINT native_ledger_revisions_effective_entries_check
 CHECK(jsonb_typeof(effective_entries)='array' AND jsonb_array_length(effective_entries) BETWEEN 1 AND 10001
   AND octet_length(effective_entries::text)<=8000000);

CREATE OR REPLACE FUNCTION apply_native_trade_revision(p_owner uuid,p_operation uuid,p_request jsonb,p_changes jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c jsonb; a public.accounts%ROWTYPE; existing jsonb; actual jsonb; pos jsonb; n jsonb;
BEGIN
 IF p_owner IS DISTINCT FROM nullif(current_setting('app.current_user_id',true),'')::uuid OR NOT public.investment_plan_tenant_active() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='native_owner_invalid'; END IF;
 IF (jsonb_typeof(p_changes)='array' AND jsonb_array_length(p_changes) BETWEEN 1 AND 32 AND octet_length(p_changes::text)<=16000000) IS NOT TRUE THEN RAISE EXCEPTION 'native_invalid_changes'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('varda.portfolio_mutation.v1:'||p_owner::text,0));
 IF EXISTS(SELECT 1 FROM public.native_operation_cancellations WHERE canonical_owner_user_id=p_owner AND operation_id=p_operation) THEN RETURN 'operation_cancelled'; END IF;
 SELECT native_data->'request' INTO existing FROM public.event_ledger_entries WHERE canonical_owner_user_id=p_owner AND native_operation_id=p_operation LIMIT 1;
 IF FOUND THEN RETURN CASE WHEN existing=p_request THEN 'existing' ELSE 'conflict' END; END IF;
 IF p_request->>'operationId' IS DISTINCT FROM p_operation::text
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_changes) x WHERE x->>'accountId'=p_request->>'accountId')
    OR (p_request ? 'history' AND p_request#>'{history,notInOpening}' IS DISTINCT FROM 'true'::jsonb)
    OR (CASE WHEN p_request#>'{history,void}'='true'::jsonb
        THEN p_request ? 'event' OR p_request#>>'{history,replaces}' IS NULL
        ELSE coalesce(p_request#>>'{event,type}','') NOT IN ('buy','sell') END)
 THEN RAISE EXCEPTION 'native_history_invalid'; END IF;
 IF (SELECT count(DISTINCT owned.id) FROM jsonb_array_elements(p_changes) x JOIN public.accounts owned ON owned.id=(x->>'accountId')::uuid WHERE owned.canonical_owner_user_id=p_owner AND owned.is_active)<>jsonb_array_length(p_changes) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='native_owner_invalid'; END IF;
 PERFORM 1 FROM public.accounts WHERE id IN(SELECT (value->>'accountId')::uuid FROM jsonb_array_elements(p_changes)) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.assets WHERE account_id IN(SELECT (value->>'accountId')::uuid FROM jsonb_array_elements(p_changes)) ORDER BY id FOR UPDATE;
 FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
  SELECT * INTO a FROM public.accounts WHERE id=(c->>'accountId')::uuid AND canonical_owner_user_id=p_owner;
  IF a.native_state IS NULL OR a.native_state<>c->'expectedState' THEN RETURN 'conflict'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'quantity',quantity::text,'currency',currency,'archived',archived_at IS NOT NULL,'name',name,'ticker',ticker,'market',market,'assetType',asset_type) ORDER BY id),'[]'::jsonb) INTO actual FROM public.assets WHERE account_id=a.id AND canonical_owner_user_id=p_owner;
  IF actual<>c->'expectedAssets' THEN RETURN 'conflict'; END IF;
  n:=c->'next';
  IF (n->>'sequence')::integer<>(a.native_state->>'sequence')::integer+1 OR n->>'startedAt'<>a.native_state->>'startedAt' OR n->>'accountId'<>a.id::text THEN RAISE EXCEPTION 'native_revision_invalid'; END IF;
  IF (c->'effective'->0->'data'->'event'->>'type') IS DISTINCT FROM 'opening' OR c->'effective'->0->'data'->'state'->>'startedAt'<>a.native_state->>'startedAt' THEN RAISE EXCEPTION 'native_opening_invalid'; END IF;
  IF a.id::text=p_request->>'accountId' THEN
   IF p_request->'expectedSequence' IS DISTINCT FROM a.native_state->'sequence' THEN RETURN 'conflict'; END IF;
   IF p_request#>>'{history,replaces}' IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.effective_native_ledger_entries e
      WHERE e.canonical_owner_user_id=p_owner AND e.account_id=a.id AND e.id=(p_request#>>'{history,replaces}')::uuid
      AND e.native_data#>>'{event,type}' IN ('buy','sell')
      AND (p_request#>'{history,void}'='true'::jsonb OR
         (e.native_data#>>'{event,assetId}'=p_request#>>'{event,assetId}' AND e.native_data#>>'{event,type}'=p_request#>>'{event,type}')))
    THEN RETURN 'conflict'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(c->'effective') z WHERE z->>'id'=p_request#>>'{history,replaces}')
    THEN RAISE EXCEPTION 'native_revision_invalid'; END IF;
   END IF;
   IF (SELECT count(*) FROM jsonb_array_elements(c->'effective') z
       WHERE z->>'operationId'=p_operation::text) <> (CASE WHEN p_request#>'{history,void}'='true'::jsonb THEN 0 ELSE 1 END)
   THEN RAISE EXCEPTION 'native_revision_invalid'; END IF;
  END IF;
  -- Only a new buy may introduce a new instrument. Its identity must match
  -- the request. A reactivated archived instrument already exists.
  IF c ? 'newAsset' THEN
   pos:=c->'newAsset';
   IF a.id::text IS DISTINCT FROM p_request->>'accountId' OR p_request->'newAsset' IS DISTINCT FROM pos
      OR p_request#>>'{event,type}' IS DISTINCT FROM 'buy' OR p_request#>>'{event,assetId}' IS DISTINCT FROM pos->>'id'
      OR p_request#>>'{event,currency}' IS DISTINCT FROM pos->>'currency'
      OR p_request#>>'{history,replaces}' IS NOT NULL
      OR EXISTS(SELECT 1 FROM public.assets h WHERE h.canonical_owner_user_id=p_owner AND h.account_id=a.id AND upper(h.ticker)=upper(pos->>'ticker') AND h.market=pos->>'market')
   THEN RAISE EXCEPTION 'native_instrument_identity_conflict'; END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(n->'positions') p WHERE (p->>'assetId' IS DISTINCT FROM c#>>'{newAsset,id}' OR p->>'currency' IS DISTINCT FROM c#>>'{newAsset,currency}')
    AND NOT EXISTS(SELECT 1 FROM public.assets h WHERE h.id=(p->>'assetId')::uuid AND h.account_id=a.id AND h.canonical_owner_user_id=p_owner AND h.currency=p->>'currency')) THEN RAISE EXCEPTION 'native_asset_scope_mismatch'; END IF;
 END LOOP;
 FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
  SELECT * INTO a FROM public.accounts WHERE id=(c->>'accountId')::uuid AND canonical_owner_user_id=p_owner;
  n:=c->'next';
  IF c ? 'newAsset' THEN
   pos:=c->'newAsset';
   INSERT INTO public.assets(id,canonical_owner_user_id,account_id,account,name,ticker,market,currency,asset_type,quantity,current_price,price_source,price_status)
   VALUES ((pos->>'id')::uuid,p_owner,a.id,a.code,pos->>'name',pos->>'ticker',pos->>'market',pos->>'currency',pos->>'assetType',0,0,'user_native_trade','manual');
  END IF;
  -- Assets removed from the effective history become archived zero holdings.
  UPDATE public.assets h SET quantity=coalesce((SELECT (p->>'quantity')::numeric FROM jsonb_array_elements(n->'positions') p WHERE p->>'assetId'=h.id::text),0),
   archived_at=CASE WHEN coalesce((SELECT (p->>'quantity')::numeric FROM jsonb_array_elements(n->'positions') p WHERE p->>'assetId'=h.id::text),0)=0 THEN coalesce(h.archived_at,now()) ELSE NULL END,updated_at=now()
   WHERE h.account_id=a.id AND h.canonical_owner_user_id=p_owner;
  UPDATE public.accounts SET native_state=n,updated_at=now() WHERE id=a.id AND canonical_owner_user_id=p_owner;
  INSERT INTO public.native_ledger_revisions(canonical_owner_user_id,account_id,operation_id,marker_sequence,affected_at,reason,effective_entries)
   VALUES(p_owner,a.id,p_operation,(n->>'sequence')::integer,(c->>'affectedAt')::timestamptz,coalesce(p_request->'history'->>'reason','Historical execution'),c->'effective');
  -- Preserve invalidated observations and enqueue their dates in the same commit.
  -- The reader stops exposing them immediately; bounded workers rebuild later.
  INSERT INTO public.daily_snapshot_work(canonical_owner_user_id,account_id,snapshot_date,stage,revision)
   SELECT DISTINCT p_owner,a.id,s.snapshot_date,'native',(n->>'sequence')::integer
   FROM public.daily_portfolio_snapshots s
   WHERE s.account_id=a.id AND s.canonical_owner_user_id=p_owner AND s.native_evidence IS NOT NULL
    AND ((s.native_evidence->'frame'->>'at')::timestamptz>(c->>'affectedAt')::timestamptz
      OR ((s.native_evidence->'frame'->>'at')::timestamptz=(c->>'affectedAt')::timestamptz AND coalesce(s.native_evidence->'frame'->>'boundary','inclusive')<>'before'))
   ON CONFLICT DO NOTHING;
  INSERT INTO public.event_ledger_entries(canonical_owner_user_id,event_date,event_type,source,recorded_at,rule_version,account,account_id,asset_name,before_value,after_value,native_sequence,native_operation_id,native_data)
   VALUES(p_owner,(now() AT TIME ZONE 'Asia/Seoul')::date,'native_revision','native_ledger_v1',now(),'native_revision_v1',a.code,a.id,a.name,a.native_state::text,n::text,(n->>'sequence')::integer,p_operation,jsonb_build_object('request',p_request,'event',jsonb_build_object('type','revision','at',now(),'affectedAt',c->>'affectedAt'),'effect',null,'state',n));
 END LOOP;
 SET CONSTRAINTS public.native_asset_lifecycle_guard,public.native_account_lifecycle_guard IMMEDIATE;
 SET CONSTRAINTS public.native_asset_lifecycle_guard,public.native_account_lifecycle_guard DEFERRED;
 RETURN 'created';
END $$;
REVOKE ALL ON FUNCTION apply_native_trade_revision(uuid,uuid,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION apply_native_trade_revision(uuid,uuid,jsonb,jsonb) TO varda_tenant_app;
