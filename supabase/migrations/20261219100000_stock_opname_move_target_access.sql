-- Move is an ordinary Barang Keluar since 20261217100000, but so_mutate still took any enabled
-- division of any workspace as a new Move destination, and so_view / so_target_catalog listed and
-- read every enabled division. A new destination now needs the same Stock Opname access as the
-- origin. A destination already saved on a Move keeps working, so its edits, cancellations and
-- Move adjustments are unchanged. Patch only these statements, as 20261217100000 does.
DO $patch$
DECLARE
 v_definition text;
 i integer;
 v_fn text[] := ARRAY['private.so_mutate(uuid,bigint,uuid,text,jsonb)','private.so_view(uuid)'];
 v_old text[] := ARRAY[
  $old$sc.enabled and dv.is_active) then raise exception 'Tujuan Move belum aktif.';$old$,
  $old$WHERE s.enabled AND dv.is_active AND s.division_id <> d;$old$
 ];
 v_new text[] := ARRAY[
  $new$sc.enabled and dv.is_active) or old_doc->>'target' is null and not private.so_allowed(target) then raise exception 'Tujuan Move belum aktif.';$new$,
  $new$WHERE s.enabled AND dv.is_active AND s.division_id <> d
 AND (private.so_allowed(s.division_id) OR st.payload->'documents' @> jsonb_build_array(jsonb_build_object('target', s.division_id)));$new$
 ];
BEGIN
 FOR i IN 1..array_length(v_fn,1) LOOP
  SELECT pg_get_functiondef(v_fn[i]::regprocedure) INTO v_definition;
  v_definition:=replace(v_definition,E'\r\n',E'\n');
  IF (length(v_definition)-length(replace(v_definition,v_old[i],'')))/length(v_old[i])<>1 THEN
   RAISE EXCEPTION 'Pola fungsi % berubah; patch tujuan Move dibatalkan.',v_fn[i];
  END IF;
  EXECUTE replace(v_definition,v_old[i],v_new[i]);
 END LOOP;
END;
$patch$;

CREATE OR REPLACE FUNCTION private.so_target_catalog(origin uuid, destination uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
 if not private.so_allowed(origin)
    or not exists(select 1 from public.stock_opname_scopes where division_id=destination and enabled)
    or not private.so_allowed(destination) and not exists(select 1 from public.stock_opname_state
       where division_id=origin and payload->'documents' @> jsonb_build_array(jsonb_build_object('target',destination)))
 then raise exception 'Tujuan tidak tersedia.';end if;
 return (select coalesce(jsonb_agg(value-'price'-'parts'),'[]') from jsonb_array_elements(private.so_catalog_rows(private.so_catalog(destination))) where left(value->>'key',2)<>'s:');
end $$;
