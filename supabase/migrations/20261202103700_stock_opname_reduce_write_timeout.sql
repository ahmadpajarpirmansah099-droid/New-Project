-- The source ledger already has separate arrays for periods and documents.
-- Keep them separate until normalizing a physical count taken in the next month.
CREATE OR REPLACE FUNCTION private.so_refresh_opening(ps jsonb, docs jsonb, m date)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path TO ''
AS $function$
DECLARE
 idx int := private.so_month_index(ps,m);
 p jsonb;
 prev jsonb;
 cnt date;
 op jsonb;
BEGIN
 IF idx IS NULL THEN RAISE EXCEPTION 'Bulan Stock Opname tidak ditemukan.'; END IF;
 p := ps->idx;
 SELECT value INTO prev
 FROM jsonb_array_elements(ps) value
 WHERE (value->>'start')::date < m
 ORDER BY (value->>'start')::date DESC LIMIT 1;
 IF prev IS NOT NULL AND prev->>'status' = 'closed' AND prev->'physical' IS NOT NULL THEN
  cnt := coalesce((prev->>'counted_at')::date,(prev->>'end')::date);
  IF cnt >= m THEN
   op := private.so_month_normalized_opening(jsonb_build_object('documents',docs),prev->'physical',m,cnt);
  ELSE
   op := prev->'physical';
  END IF;
  p := p || jsonb_build_object(
   'opening',op,'opening_source','previous_close',
   'opening_catalog',coalesce(prev->'catalog',p->'opening_catalog')
  );
 END IF;
 RETURN p;
END;
$function$;

REVOKE ALL ON FUNCTION private.so_refresh_opening(jsonb,jsonb,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.so_refresh_opening(jsonb,jsonb,date) TO authenticated;

CREATE OR REPLACE FUNCTION private.so_refresh_opening(s jsonb, m date) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path TO ''
AS $function$
 SELECT private.so_refresh_opening(s->'periods',s->'documents',m);
$function$;

-- Keep the existing access checks, revision checks, and ledger rules in place.
DO $patch$
DECLARE
 signatures regprocedure[] := ARRAY[
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)'::regprocedure,
  'private.so_view(uuid)'::regprocedure
 ];
 before text[] := ARRAY[
  $old$p:=private.so_refresh_opening(jsonb_build_object('periods',ps,'documents',docs),m);$old$,
  $old$private.so_balances(coalesce(st.payload,'{}'),coalesce(p,'{}'))$old$
 ];
 after text[] := ARRAY[
  $new$p:=private.so_refresh_opening(ps,docs,m);$new$,
  -- The response retains the identical postings, period IDs, dates and void flags.
  $new$private.so_balances(response_state,coalesce(p,'{}'))$new$
 ];
 definition text;
BEGIN
 FOR i IN 1..array_length(signatures,1) LOOP
  definition := pg_get_functiondef(signatures[i]);
  IF (length(definition)-length(replace(definition,before[i],''))) <> length(before[i]) THEN
   RAISE EXCEPTION 'Pola fungsi Stock Opname berubah pada %; patch dibatalkan.',signatures[i];
  END IF;
  EXECUTE replace(definition,before[i],after[i]);
 END LOOP;
END;
$patch$;
