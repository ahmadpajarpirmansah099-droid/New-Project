-- The base-unit guard compared only the items present before and after one UPDATE. Staff could remove
-- an item that Stock Opname already uses, or delete the row or move it to another division, and then
-- add the item back with another unit. A used item now has to stay in its division's master data.
-- The app itself only deactivates items and never deletes the row.
REVOKE DELETE ON public.workspace_module_state FROM authenticated;

CREATE OR REPLACE FUNCTION private.guard_master_item_base_unit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $function$
DECLARE
 v_key text;
 v_name text;
 v_items jsonb := coalesce(NEW.payload->'masterItems','[]'::jsonb);
BEGIN
 IF OLD.division_id IS NULL
    OR OLD.module_key<>'master_data:'||OLD.division_id::text THEN
  RETURN NEW;
 END IF;
 IF (NEW.workspace_id,NEW.division_id,NEW.module_key)
    IS DISTINCT FROM (OLD.workspace_id,OLD.division_id,OLD.module_key) THEN
  v_items:='[]'::jsonb; -- the row leaves this division and takes every item with it
 ELSIF v_items IS NOT DISTINCT FROM OLD.payload->'masterItems' THEN
  RETURN NEW;
 END IF;
 FOR v_key,v_name IN
  SELECT 'm:'||(o.value->>'id'),o.value->>'nama_barang'
  FROM jsonb_array_elements(coalesce(OLD.payload->'masterItems','[]'::jsonb)) AS o(value)
  LEFT JOIN jsonb_array_elements(v_items) AS n(value)
    ON n.value->>'id'=o.value->>'id'
  WHERE n.value IS NULL
     OR upper(btrim(coalesce(o.value->>'satuan_dasar','')))
        IS DISTINCT FROM upper(btrim(coalesce(n.value->>'satuan_dasar','')))
 LOOP
  -- Same lock as private.so_mutate, so a unit change cannot race a new stock reference.
  PERFORM pg_advisory_xact_lock(193722,hashtext(OLD.division_id::text));
  IF EXISTS (
   SELECT 1 FROM public.stock_opname_state st
   WHERE st.division_id=OLD.division_id AND (
    EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(st.payload->'periods','[]'::jsonb)) AS p(value)
            WHERE p.value->'opening' ? v_key OR p.value->'physical' ? v_key OR p.value->'normalized' ? v_key)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(st.payload->'periods','[]'::jsonb)) AS p(value)
               CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.value->'result','[]'::jsonb)) AS r(value)
               WHERE r.value->>'key'=v_key)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(st.payload->'documents','[]'::jsonb)) AS d(value)
               CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.value->'lines','[]'::jsonb)) AS l(value)
               WHERE l.value->>'key'=v_key)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(st.payload->'documents','[]'::jsonb)) AS d(value)
               CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.value->'postings','[]'::jsonb)) AS p(value)
               WHERE p.value->>'key'=v_key)
   )
  ) THEN
   RAISE EXCEPTION 'Satuan dasar % tidak dapat diubah karena barang sudah dipakai di Stock Opname. Nonaktifkan barang ini lalu buat barang baru dengan satuan yang benar.',coalesce(v_name,v_key);
  END IF;
 END LOOP;
 RETURN NEW;
END;
$function$;

-- Every UPDATE, not only one of payload: moving the row to another division skipped the guard.
CREATE OR REPLACE TRIGGER guard_master_item_base_unit
BEFORE UPDATE ON public.workspace_module_state
FOR EACH ROW EXECUTE FUNCTION private.guard_master_item_base_unit();
