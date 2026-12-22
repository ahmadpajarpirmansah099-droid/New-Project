-- The unit guard covered materials only. Staff could give a WIP another yield unit after Stock Opname
-- had counted it, and 500 ML then read as 500 L. A WIP that Stock Opname uses now keeps its unit and
-- its place in the master data, like a material. Its name, recipe, yield and status stay free.
CREATE OR REPLACE FUNCTION private.guard_master_item_base_unit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $function$
DECLARE
 v_key text;
 v_name text;
 v_label text;
 v_kind text;
 v_new jsonb := NEW.payload;
BEGIN
 IF OLD.division_id IS NULL
    OR OLD.module_key<>'master_data:'||OLD.division_id::text THEN
  RETURN NEW;
 END IF;
 IF (NEW.workspace_id,NEW.division_id,NEW.module_key)
    IS DISTINCT FROM (OLD.workspace_id,OLD.division_id,OLD.module_key) THEN
  v_new:='{}'; -- the row leaves this division and takes every material and WIP with it
 END IF;
 FOR v_key,v_name,v_label,v_kind IN
  WITH units AS (
   SELECT s.is_new,k.label,k.kind,k.prefix||(x.value->>'id') AS key,x.value->>k.name_field AS name,
          upper(btrim(coalesce(x.value->>k.unit_field,''))) AS unit
   FROM (VALUES (false,OLD.payload),(true,v_new)) AS s(is_new,payload)
   CROSS JOIN (VALUES
     ('masterItems','m:','nama_barang','satuan_dasar','Satuan dasar','barang'),
     ('wips','w:','nama_wip','satuan_hasil','Satuan hasil','WIP')
    ) AS k(list,prefix,name_field,unit_field,label,kind)
   CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.payload->k.list,'[]'::jsonb)) AS x(value)
  )
  SELECT o.key,o.name,o.label,o.kind
  FROM units o LEFT JOIN units n ON n.is_new AND n.key=o.key
  WHERE NOT o.is_new AND n.unit IS DISTINCT FROM o.unit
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
   RAISE EXCEPTION '% % tidak dapat diubah karena % sudah dipakai di Stock Opname. Nonaktifkan % ini lalu buat % baru dengan satuan yang benar.',v_label,coalesce(v_name,v_key),v_kind,v_kind,v_kind;
  END IF;
 END LOOP;
 RETURN NEW;
END;
$function$;
