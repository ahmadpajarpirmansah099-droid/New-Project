-- A deactivated item never left Stock Opname: every close asked for its count and copied it into the next
-- month, even at 0. It now leaves at once, leftover stock included. It stays in a month only when the page
-- sends a count for it: the correction of a month that recorded it, or a page opened before the deactivation.
-- Patch only these statements.
DO $patch$
DECLARE
 v_definition text;
 i integer;
 v_fn text[] := ARRAY[
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_reset_opening(uuid,bigint,uuid,text,jsonb)'
 ];
 v_old text[] := ARRAY[
  $old$rows:=coalesce(p->'catalog',private.so_catalog_rows(c));$old$,
  $old$
    fresh_rows:=private.so_catalog_rows(c);$old$,
  $old$-- Keep opening items and snapshot-only items even when a catalog item is disabled.$old$,
  $old$   for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
    if item ? 'error' then raise exception '%',item->>'error';end if;$old$,
  $old$if left(item->>'key',2)<>'s:' and not exists($old$
 ];
 v_new text[] := ARRAY[
  $new$fresh_rows:=private.so_catalog_rows(c);rows:=coalesce(p->'catalog',fresh_rows);$new$,
  $new$$new$,
  $new$-- Deactivated items from the opening list and the transactions. The step after these loops drops the uncounted ones.$new$,
  $new$   select coalesce(jsonb_agg(v.value order by v.ordinality),'[]') into rows from jsonb_array_elements(rows) with ordinality v
   where input->'counts' ? (v.value->>'key') or exists(select 1 from jsonb_array_elements(fresh_rows) f where f->>'key'=v.value->>'key');
   for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
    if item ? 'error' then raise exception '%',item->>'error';end if;$new$,
  $new$if left(item->>'key',2)<>'s:' and input->'counts' ? (item->>'key') and not exists($new$
 ];
BEGIN
 FOR i IN 1..array_length(v_fn,1) LOOP
  SELECT pg_get_functiondef(v_fn[i]::regprocedure) INTO v_definition;
  v_definition:=replace(v_definition,E'\r\n',E'\n');
  IF (length(v_definition)-length(replace(v_definition,v_old[i],'')))/length(v_old[i])<>1 THEN
   RAISE EXCEPTION 'Pola fungsi % berubah pada bagian %; patch barang nonaktif dibatalkan.',v_fn[i],i;
  END IF;
  EXECUTE replace(v_definition,v_old[i],v_new[i]);
 END LOOP;
END;
$patch$;
