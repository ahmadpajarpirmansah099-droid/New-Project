


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "private";


ALTER SCHEMA "private" OWNER TO "postgres";


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE OR REPLACE FUNCTION "private"."auto_close_unresolved_guest_waitlist"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare jakarta_today date; affected integer;
begin
  jakarta_today := (pg_catalog.now() at time zone 'Asia/Jakarta')::date;
  perform pg_catalog.set_config('app.guestops_auto_close', 'true', true);
  update public.guests
  set status = 'missed',
      resolved_at = coalesce(resolved_at, pg_catalog.now()),
      updated_at = pg_catalog.now()
  where service_date < jakarta_today
    and status in ('waiting', 'called');
  get diagnostics affected = row_count;
  return affected;
end;
$$;


ALTER FUNCTION "private"."auto_close_unresolved_guest_waitlist"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_guest_audit_actor"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.changed_by := auth.uid();
  NEW.changed_at := COALESCE(NEW.changed_at, clock_timestamp());
  RETURN NEW;
END;
$$;


ALTER FUNCTION "private"."enforce_guest_audit_actor"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enforce_guest_record_identity"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare actor_id uuid := auth.uid();
begin
  if new.status = 'missed'
     and (tg_op = 'INSERT' or old.status is distinct from 'missed')
     and pg_catalog.current_setting('app.guestops_auto_close', true) is distinct from 'true' then
    raise exception using errcode = '42501',
      message = 'Status Lupa diselesaikan hanya boleh ditetapkan oleh reset otomatis.';
  end if;
  if tg_op = 'INSERT' then
    if actor_id is not null then new.created_by := actor_id; end if;
  else
    if new.id is distinct from old.id then
      raise exception using errcode = '42501', message = 'Guest Operations record IDs cannot be changed.';
    end if;
    if new.created_by is distinct from old.created_by then
      raise exception using errcode = '42501', message = 'The original creator identity cannot be changed.';
    end if;
    if new.workspace_id is distinct from old.workspace_id then
      raise exception using errcode = '42501', message = 'A Guest Operations record cannot be moved to another workspace.';
    end if;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."enforce_guest_record_identity"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."guard_master_item_base_unit"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
 v_key text;
 v_name text;
BEGIN
 IF NEW.division_id IS NULL
    OR NEW.module_key<>'master_data:'||NEW.division_id::text THEN
  RETURN NEW;
 END IF;
 IF NEW.payload->'masterItems' IS NOT DISTINCT FROM OLD.payload->'masterItems' THEN
  RETURN NEW;
 END IF;
 FOR v_key,v_name IN
  SELECT 'm:'||(n.value->>'id'),n.value->>'nama_barang'
  FROM jsonb_array_elements(coalesce(NEW.payload->'masterItems','[]'::jsonb)) AS n(value)
  JOIN jsonb_array_elements(coalesce(OLD.payload->'masterItems','[]'::jsonb)) AS o(value)
    ON o.value->>'id'=n.value->>'id'
  WHERE upper(btrim(coalesce(o.value->>'satuan_dasar','')))
    IS DISTINCT FROM upper(btrim(coalesce(n.value->>'satuan_dasar','')))
 LOOP
  -- Same lock as private.so_mutate, so a unit change cannot race a new stock reference.
  PERFORM pg_advisory_xact_lock(193722,1);
  IF EXISTS (
   SELECT 1 FROM public.stock_opname_state st
   WHERE st.division_id=NEW.division_id AND (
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
$$;


ALTER FUNCTION "private"."guard_master_item_base_unit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."guard_reservation_pack_limit"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.pack = OLD.pack THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Jumlah pack reservasi harus antara 1 dan 100.' USING ERRCODE = '23514';
END;
$$;


ALTER FUNCTION "private"."guard_reservation_pack_limit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."has_division_access"("target_workspace_id" "uuid", "target_division_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select public.is_current_user_developer()
    or exists (
      select 1
      from public.workspace_division_memberships m
      where m.workspace_id = target_workspace_id
        and m.division_id = target_division_id
        and m.user_id = (select auth.uid())
    );
$$;


ALTER FUNCTION "private"."has_division_access"("target_workspace_id" "uuid", "target_division_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prevent_duplicate_reservation_guest"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NEW.reservation_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.reservation_id IS NOT DISTINCT FROM OLD.reservation_id
       AND NEW.workspace_id IS NOT DISTINCT FROM OLD.workspace_id THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Lock the parent reservation so inserts from every client path serialize.
  PERFORM 1
  FROM public.reservations AS r
  WHERE r.id = NEW.reservation_id
    AND r.workspace_id = NEW.workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '23503',
      MESSAGE = 'Reservasi tidak ditemukan pada workspace aktif.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.guests AS g
    WHERE g.workspace_id = NEW.workspace_id
      AND g.reservation_id = NEW.reservation_id
      AND g.id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23505',
      MESSAGE = 'Reservasi ini sudah memiliki data tamu. Tidak ada data baru yang dibuat.';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "private"."prevent_duplicate_reservation_guest"() OWNER TO "postgres";


COMMENT ON FUNCTION "private"."prevent_duplicate_reservation_guest"() IS 'Serializes Guest Operations reservation links on the parent reservation row and blocks a second guest link without modifying historical duplicates.';



CREATE OR REPLACE FUNCTION "private"."so_add_period"("ps" "jsonb", "p" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
 select coalesce(jsonb_agg(value order by (value->>'start')::date,ord),'[]'::jsonb)
 from (
  select value,0 as ord from jsonb_array_elements(coalesce(ps,'[]'::jsonb))
  union all select p,1
 ) x
$$;


ALTER FUNCTION "private"."so_add_period"("ps" "jsonb", "p" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_add_period"("ps" "jsonb", "p" "jsonb") IS 'Adds a period and keeps the periods array sorted by calendar month.';



CREATE OR REPLACE FUNCTION "private"."so_allowed"("d" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select auth.uid() is not null and exists (
  select 1 from public.stock_opname_scopes s
  join public.divisions dv on dv.id=s.division_id and dv.workspace_id=s.workspace_id
  join public.workspace_memberships m on m.workspace_id=s.workspace_id and m.user_id=auth.uid()
  join public.profiles p on p.id=m.user_id
  where s.division_id=d and s.enabled and dv.is_active and p.role='admin' and m.role='division_admin'
  and exists(select 1 from public.workspace_division_memberships dm where dm.workspace_id=s.workspace_id and dm.division_id=d and dm.user_id=auth.uid())
 );
$$;


ALTER FUNCTION "private"."so_allowed"("d" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_balances"("s" "jsonb", "p" "jsonb", "cutoff" "date" DEFAULT NULL::"date") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
 b jsonb := coalesce(p->'opening','{}');
 doc jsonb;
 l jsonb;
 k text;
 n numeric;
BEGIN
 FOR doc IN
  SELECT value
  FROM jsonb_array_elements(coalesce(s->'documents','[]'))
  WHERE (
    value->>'period_id'=p->>'id'
    OR coalesce(p->'legacy_period_ids','[]'::jsonb) ? (value->>'period_id')
  )
  AND coalesce(value->>'void','false')<>'true'
 LOOP
  IF cutoff IS NOT NULL AND (doc->>'end')::date>cutoff THEN CONTINUE; END IF;
  FOR l IN SELECT value FROM jsonb_array_elements(doc->'postings') LOOP
   k:=l->>'key';
   n:=coalesce((b->>k)::numeric,0)+(l->>'qty')::numeric;
   b:=jsonb_set(b,array[k],to_jsonb(n),true);
  END LOOP;
 END LOOP;
 RETURN b;
END;
$$;


ALTER FUNCTION "private"."so_balances"("s" "jsonb", "p" "jsonb", "cutoff" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_catalog"("d" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare c jsonb;
begin
 select m.payload into c from public.workspace_module_state m join public.divisions dv on dv.id=d and m.workspace_id=dv.workspace_id where m.division_id=d and m.module_key='master_data:'||d;
 return coalesce(c,'{"masterItems":[],"wips":[],"menus":[],"wipRecipeLines":[],"menuRecipeLines":[]}');
end $$;


ALTER FUNCTION "private"."so_catalog"("d" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_catalog_rows"("c" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
declare r jsonb; k text; item jsonb; rows jsonb:='[]';
begin
 for r in select value||jsonb_build_object('kind_prefix','m:') from jsonb_array_elements(coalesce(c->'masterItems','[]')) union all select value||jsonb_build_object('kind_prefix','w:') from jsonb_array_elements(coalesce(c->'wips','[]')) union all select value||jsonb_build_object('kind_prefix','s:') from jsonb_array_elements(coalesce(c->'menus','[]'))
 loop
  if r->>'status'<>'active' or r->>'scope_id' is distinct from c->>'active_scope_id' then continue; end if;
  k:=(r->>'kind_prefix')||(r->>'id');
  begin item:=private.so_item(c,k); exception when others then item:=jsonb_build_object('key',k,'name',coalesce(r->>'nama_barang',r->>'nama_wip',r->>'nama_menu'),'error',sqlerrm); end;
  rows:=rows||jsonb_build_array(item);
 end loop;
 return rows;
end $$;


ALTER FUNCTION "private"."so_catalog_rows"("c" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_catalog_snapshot"("doc" "jsonb", "snapshots" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  snapshot jsonb;
BEGIN
  IF NOT coalesce(doc ? 'catalog_snapshot_ref', false) THEN
    RETURN doc->'catalog_snapshot';
  END IF;
  snapshot := snapshots->(doc->>'catalog_snapshot_ref');
  IF jsonb_typeof(snapshot) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Referensi katalog historis Stock Opname tidak ditemukan.';
  END IF;
  RETURN snapshot;
END;
$$;


ALTER FUNCTION "private"."so_catalog_snapshot"("doc" "jsonb", "snapshots" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_configure"("d" "uuid", "on_off" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
 if auth.uid() is null or not public.is_current_user_developer() then raise exception 'Hanya Developer yang dapat mengaktifkan fitur.';end if;
 insert into public.stock_opname_scopes(division_id,workspace_id,enabled) select id,workspace_id,on_off from public.divisions where id=d and is_active on conflict(division_id) do update set enabled=excluded.enabled,updated_at=now();
end $$;


ALTER FUNCTION "private"."so_configure"("d" "uuid", "on_off" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_dashboard_view"("d" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare st public.stock_opname_state%rowtype; c jsonb; dashboard_state jsonb; snapshots jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.stock_opname_scopes s
    join public.divisions dv on dv.id=s.division_id and dv.workspace_id=s.workspace_id
    where s.division_id=d and s.enabled and dv.is_active
      and (public.is_current_user_developer() or private.so_allowed(d))
  ) then
    raise exception 'Akses Dashboard Stock Opname ditolak.' using errcode = '42501';
  end if;
  select * into st from public.stock_opname_state where division_id=d;
  c := private.so_catalog(d);
  snapshots := st.payload->'catalog_snapshots';
  dashboard_state := coalesce(st.payload - 'catalog_snapshots','{"periods":[],"documents":[]}'::jsonb);
  -- Only Sales needs the saved menu names, prices and recipe ordering.
  dashboard_state := jsonb_set(dashboard_state,'{documents}',(
    select coalesce(jsonb_agg(
      (doc-'catalog_snapshot'-'catalog_snapshot_ref') || case when doc->>'type'='sales' then
        jsonb_build_object('catalog_snapshot',jsonb_build_object(
          'menus',coalesce(saved.catalog->'menus','[]'::jsonb),
          'menuRecipeLines',coalesce(saved.catalog->'menuRecipeLines','[]'::jsonb)
        )) else '{}'::jsonb end
      order by ordinality
    ),'[]'::jsonb)
    from jsonb_array_elements(coalesce(dashboard_state->'documents','[]'::jsonb)) with ordinality as entries(doc,ordinality)
    CROSS JOIN LATERAL (SELECT CASE WHEN doc->>'type'='sales'
      THEN private.so_catalog_snapshot(doc, snapshots) END AS catalog) saved
  ));
  return jsonb_build_object(
    'state',dashboard_state,
    'revision',coalesce(st.revision,0),
    'catalog',private.so_catalog_rows(c)
  );
end;
$$;


ALTER FUNCTION "private"."so_dashboard_view"("d" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_expand_catalog_snapshots"("state" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO ''
    AS $$
  SELECT CASE WHEN state ? 'catalog_snapshots' THEN
    jsonb_set(state - 'catalog_snapshots', '{documents}', (
      SELECT coalesce(jsonb_agg(
        CASE WHEN doc ? 'catalog_snapshot_ref' THEN (doc - 'catalog_snapshot_ref') ||
          jsonb_build_object('catalog_snapshot', private.so_catalog_snapshot(doc, state->'catalog_snapshots'))
        ELSE doc END ORDER BY ord
      ), '[]'::jsonb)
      FROM jsonb_array_elements(state->'documents') WITH ORDINALITY AS entries(doc, ord)
    ))
  ELSE state END;
$$;


ALTER FUNCTION "private"."so_expand_catalog_snapshots"("state" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_item"("c" "jsonb", "k" "text", "trail" "text"[] DEFAULT '{}'::"text"[]) RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
declare x jsonb; l jsonb; part jsonb; qty numeric; cost numeric:=0; parts jsonb:='[]'; unit text; f numeric; price numeric;
begin
 if k=any(trail) or cardinality(trail)>20 then raise exception 'Siklus resep WIP.'; end if;
 if left(k,2)='m:' then
  select value into x from jsonb_array_elements(coalesce(c->'masterItems','[]')) where value->>'id'=substr(k,3) and value->>'status'='active' and value->>'scope_id'=c->>'active_scope_id';
  if x is null then raise exception 'Bahan tidak tersedia/nonaktif: %',k; end if;
  price:=private.so_number(coalesce(x->>'harga_beli_terakhir_per_satuan_dasar',x->>'harga_per_satuan_dasar'));
  return jsonb_build_object('key',k,'name',x->>'nama_barang','unit',x->>'satuan_dasar','units',x->'konversi_satuan','price',price,'kind','material','is_supply',coalesce((x->>'is_supply')::boolean,false),'parts','[]'::jsonb);
 end if;
 if left(k,2)='w:' then
  select value into x from jsonb_array_elements(coalesce(c->'wips','[]')) where value->>'id'=substr(k,3) and value->>'status'='active' and value->>'scope_id'=c->>'active_scope_id';
 else
  select value into x from jsonb_array_elements(coalesce(c->'menus','[]')) where value->>'id'=substr(k,3) and value->>'status'='active' and value->>'scope_id'=c->>'active_scope_id';
 end if;
 if x is null then raise exception 'Menu/WIP tidak tersedia: %',k; end if;
 for l in select value from jsonb_array_elements(case when left(k,2)='w:' then coalesce(c->'wipRecipeLines','[]') else coalesce(c->'menuRecipeLines','[]') end) where value->>(case when left(k,2)='w:' then 'wip_id' else 'menu_id' end)=substr(k,3)
 loop
  part:=private.so_item(c,case when l->>'component_type'='material' then 'm:'||(l->>'item_id') else 'w:'||(l->>'component_wip_id') end,trail||k);
  select (value->>'factor')::numeric into f from jsonb_array_elements(part->'units') where upper(value->>'unit')=upper(l->>'unit_input');
  if f is null or f<=0 then raise exception 'Satuan resep tidak valid: %',part->>'name'; end if;
  qty:=private.so_number(l->>'qty_input',true)*f;
  parts:=parts||jsonb_build_array(part||jsonb_build_object('qty',qty));
  cost:=cost+qty*(part->>'price')::numeric;
 end loop;
 if jsonb_array_length(parts)=0 then raise exception 'Resep % belum lengkap.',coalesce(x->>'nama_wip',x->>'nama_menu'); end if;
 if left(k,2)='w:' then
  qty:=private.so_number(x->>'hasil_per_batch',true);unit:=x->>'satuan_hasil';
  return jsonb_build_object('key',k,'name',x->>'nama_wip','unit',unit,'units',jsonb_build_array(jsonb_build_object('unit',unit,'factor',1)),'price',cost/qty,'kind','wip','yield',qty,'parts',parts);
 end if;
 return jsonb_build_object('key',k,'name',x->>'nama_menu','kind','menu','price',cost,'parts',parts);
end $$;


ALTER FUNCTION "private"."so_item"("c" "jsonb", "k" "text", "trail" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_month_count"("ps" "jsonb", "m" "date") RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
 select count(*)::int
 from jsonb_array_elements(coalesce(ps,'[]'::jsonb)) value
 where date_trunc('month',(value->>'start')::date)::date=m
$$;


ALTER FUNCTION "private"."so_month_count"("ps" "jsonb", "m" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_month_index"("ps" "jsonb", "m" "date") RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
 select max(ordinality::int-1)
 from jsonb_array_elements(coalesce(ps,'[]'::jsonb)) with ordinality
 where date_trunc('month',(value->>'start')::date)::date=m
$$;


ALTER FUNCTION "private"."so_month_index"("ps" "jsonb", "m" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_month_index"("ps" "jsonb", "m" "date") IS 'Index of the calendar-month period containing a month start, or null.';



CREATE OR REPLACE FUNCTION "private"."so_month_movements"("s" "jsonb", "month_start" "date", "cutoff" "date" DEFAULT NULL::"date") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_cutoff date := coalesce(cutoff, (month_start + interval '1 month - 1 day')::date);
  v_result jsonb;
BEGIN
  IF month_start IS NULL OR month_start<>date_trunc('month',month_start)::date
     OR v_cutoff<month_start
     OR v_cutoff>=(month_start + interval '1 month')::date THEN
    RAISE EXCEPTION 'Batas bulan Stock Opname tidak valid.';
  END IF;

  -- A legacy document that straddles a calendar boundary cannot be
  -- assigned to one month's ledger without silently losing or double-counting
  -- part of its postings. Stop and require explicit correction instead.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(s->'documents','[]'::jsonb)) AS docs(doc)
    WHERE coalesce(doc->>'void','false')<>'true'
      AND (doc->>'start')::date<=(v_cutoff)
      AND (doc->>'end')::date>=month_start
      AND (
        (doc->>'start')::date<month_start
        OR (doc->>'end')::date>=(month_start + interval '1 month')::date
      )
  ) THEN
    RAISE EXCEPTION 'Ada transaksi lama yang melewati batas bulan. Perbaiki rentang tanggal sebelum menghitung Stock Awal.';
  END IF;

  SELECT coalesce(jsonb_object_agg(t.key,to_jsonb(t.qty)),'{}'::jsonb)
    INTO v_result
  FROM (
    SELECT posting->>'key' AS key, sum((posting->>'qty')::numeric) AS qty
    FROM jsonb_array_elements(coalesce(s->'documents','[]'::jsonb)) AS docs(doc)
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(doc->'postings','[]'::jsonb)) AS postings(posting)
    WHERE coalesce(doc->>'void','false')<>'true'
      AND (doc->>'start')::date>=month_start
      AND (doc->>'end')::date<=v_cutoff
      AND (doc->>'end')::date>=(doc->>'start')::date
    GROUP BY posting->>'key'
  ) AS t;
  RETURN v_result;
END;
$$;


ALTER FUNCTION "private"."so_month_movements"("s" "jsonb", "month_start" "date", "cutoff" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_month_movements"("s" "jsonb", "month_start" "date", "cutoff" "date") IS 'Net non-void postings owned by a calendar month through an inclusive cutoff date.';



CREATE OR REPLACE FUNCTION "private"."so_month_normalized_opening"("s" "jsonb", "physical" "jsonb", "next_month_start" "date", "physical_count_date" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_movements jsonb;
  v_result jsonb;
  v_key text;
  v_qty numeric;
BEGIN
  IF next_month_start IS NULL
     OR next_month_start<>date_trunc('month',next_month_start)::date
     OR physical_count_date IS NULL
     OR physical_count_date<next_month_start
     OR physical_count_date>=(next_month_start + interval '1 month')::date THEN
    RAISE EXCEPTION 'Tanggal hitung fisik untuk normalisasi Stock Awal tidak valid.';
  END IF;

  v_movements:=private.so_month_movements(s,next_month_start,physical_count_date);
  v_result:='{}'::jsonb;
  -- Union both key sets. A new item may have movements in the next month
  -- even though it did not exist in the previous month's count snapshot.
  FOR v_key IN
    SELECT key FROM jsonb_object_keys(coalesce(physical,'{}'::jsonb)) AS keys(key)
    UNION
    SELECT key FROM jsonb_object_keys(coalesce(v_movements,'{}'::jsonb)) AS keys(key)
  LOOP
    v_qty:=coalesce((physical->>v_key)::numeric,0);
    v_result:=jsonb_set(
      v_result,
      ARRAY[v_key],
      to_jsonb(v_qty-coalesce((v_movements->>v_key)::numeric,0)),
      true
    );
  END LOOP;
  RETURN v_result;
END;
$$;


ALTER FUNCTION "private"."so_month_normalized_opening"("s" "jsonb", "physical" "jsonb", "next_month_start" "date", "physical_count_date" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_month_normalized_opening"("s" "jsonb", "physical" "jsonb", "next_month_start" "date", "physical_count_date" "date") IS 'Derives a calendar-month opening from physical count by subtracting movements through the physical count date.';



CREATE OR REPLACE FUNCTION "private"."so_month_period"("s" "jsonb", "m" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
 ps jsonb:=coalesce(s->'periods','[]'::jsonb);
 p jsonb;
 prev jsonb;
 cnt date;
 op jsonb;
 month_end date:=(m+interval '1 month - 1 day')::date;
BEGIN
 IF m IS NULL OR m<>date_trunc('month',m)::date THEN
  RAISE EXCEPTION 'Bulan Stock Opname tidak valid.';
 END IF;
 p:=ps->private.so_month_index(ps,m);
 IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT value INTO prev
 FROM jsonb_array_elements(ps) value
 WHERE (value->>'start')::date<m
 ORDER BY (value->>'start')::date DESC LIMIT 1;
 IF prev IS NOT NULL AND prev->>'status'='closed' AND prev->'physical' IS NOT NULL THEN
  cnt:=coalesce((prev->>'counted_at')::date,(prev->>'end')::date);
  IF cnt>=m THEN
   op:=private.so_month_normalized_opening(s,prev->'physical',m,cnt);
  ELSE
   op:=prev->'physical';
  END IF;
  RETURN jsonb_build_object(
   'id',gen_random_uuid(),'start',m,'month',to_char(m,'YYYY-MM'),'end',month_end,
   'status','active','opening',op,'opening_source','previous_close',
   'opening_catalog',coalesce(prev->'catalog','[]'::jsonb),'previous_id',prev->>'id','created_at',now()
  );
 END IF;
 RETURN jsonb_build_object(
  'id',gen_random_uuid(),'start',m,'month',to_char(m,'YYYY-MM'),'end',month_end,
  'status','active','opening','{}'::jsonb,'opening_source','provisional',
  'opening_catalog','[]'::jsonb,'previous_id',prev->>'id','created_at',now()
 );
END $$;


ALTER FUNCTION "private"."so_month_period"("s" "jsonb", "m" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_month_period"("s" "jsonb", "m" "date") IS 'Stored or new calendar-month period with provisional or derived opening.';



CREATE OR REPLACE FUNCTION "private"."so_mutate"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
#variable_conflict use_variable
declare
 st public.stock_opname_state%rowtype; s jsonb; ps jsonb; docs jsonb; c jsonb; rows jsonb; fresh_rows jsonb;
 item jsonb; r jsonb; l jsonb; doc jsonb; old_doc jsonb; postings jsonb:='[]'; counts jsonb:='{}'; result jsonb:='[]';
 b jsonb; movements jsonb; k text; qty numeric; factor numeric; price numeric; total numeric; idx int; pi int; p_idx int; j int;
 start_date date; end_date date; pid text; docid text; typ text; target uuid; target_st public.stock_opname_state%rowtype;
 target_s jsonb; target_p jsonb; target_item jsonb; target_posts jsonb:='[]'; target_doc jsonb; p jsonb; normalized jsonb;
 snapshot_ref text; snapshot jsonb; snapshots jsonb; m date; nm date; nidx int; nextp jsonb; cnt_date date; op jsonb; month_end date; target_m date; target_idx int;
begin
 if not private.so_allowed(d) then raise exception 'Akses Stock Opname ditolak.'; end if;
 -- One lock orders multi-division transfers and avoids deadlocks. This is deliberately
 -- conservative for the initial rollout. Narrow locks only after measuring contention.
 perform pg_advisory_xact_lock(193722,1);
 if exists(select 1 from public.stock_opname_requests q where q.request_id=request) then
  if not exists(select 1 from public.stock_opname_requests q where q.request_id=request and q.actor_id=auth.uid() and q.division_id=d and q.action=action and q.payload_hash=md5(input::text)) then raise exception 'ID permintaan tidak cocok.'; end if;
  return private.so_write_result(d, input->'_ack_only'='true'::jsonb);
 end if;
 insert into public.stock_opname_state(division_id) values(d) on conflict do nothing;
 select * into st from public.stock_opname_state where division_id=d for update;
 if not (action='save' and nullif(input->>'id','') is not null) and st.revision<>expected_revision then raise exception 'Data berubah di perangkat lain. Muat ulang sebelum menyimpan; draft tetap tersedia.'; end if;
 s:=st.payload; snapshots:=s->'catalog_snapshots'; ps:=coalesce(s->'periods','[]'::jsonb); docs:=coalesce(s->'documents','[]'::jsonb); c:=private.so_catalog(d);
 if action='initial' then
  if jsonb_array_length(ps)>0 then raise exception 'Stock Awal pertama sudah diisi.'; end if;
  start_date:=(input->>'date')::date;
  if start_date is null or start_date>(now() at time zone 'Asia/Jakarta')::date then raise exception 'Tanggal awal tidak valid.'; end if;
  m:=date_trunc('month',start_date)::date;month_end:=(m+interval '1 month - 1 day')::date;
  rows:=private.so_catalog_rows(c);
  if jsonb_array_length(rows)=0 then raise exception 'Lengkapi Master Barang terlebih dahulu.'; end if;
  for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
   k:=item->>'key';if item ? 'error' then raise exception '%',item->>'error'; end if;
   r:=input->'counts'->k;qty:=private.so_number(r->>'qty');
   select (value->>'factor')::numeric into factor from jsonb_array_elements(item->'units') where value->>'unit'=r->>'unit';
   if factor is null or factor<=0 then raise exception 'Satuan % tidak valid.',item->>'name'; end if;
   counts:=jsonb_set(counts,array[k],to_jsonb(qty*factor),true);
  end loop;
  if counts='{}' then raise exception 'Belum ada barang untuk dihitung.'; end if;
  ps:=jsonb_build_array(jsonb_build_object(
   'id',request,'start',start_date,'month',to_char(m,'YYYY-MM'),'end',month_end,
   'status','active','opening',counts,'opening_source','initial','opening_catalog',rows,'created_at',now()
  ));
 elsif action='activate' then
  -- Legacy manual activation. New traffic creates the following calendar month
  -- automatically at close, so this stays available only for old clients.
  select value into p from jsonb_array_elements(ps) value order by (value->>'start')::date desc limit 1;
  if p is null then raise exception 'Selesaikan opname terlebih dahulu.'; end if;
  -- The requested next month already exists from a calendar close: no-op.
  if p->>'status'<>'closed' and p->>'opening_source'='previous_close' then return private.so_write_result(d, input->'_ack_only'='true'::jsonb); end if;
  if p->>'status'<>'closed' then raise exception 'Selesaikan opname terlebih dahulu.'; end if;
  m:=(date_trunc('month',(p->>'start')::date)+interval '1 month')::date;
  if private.so_month_index(ps,m) is not null then raise exception 'Bulan berikutnya sudah tersedia.'; end if;
  ps:=private.so_add_period(ps,private.so_month_period(jsonb_build_object('periods',ps,'documents',docs),m));
 elsif action='reopen' then
  m:=nullif(input->>'month','')::date;
  if m is null then
   select date_trunc('month',(value->>'start')::date)::date into m
   from jsonb_array_elements(ps) value
   where value->>'status'='closed'
   order by (value->>'start')::date desc limit 1;
  end if;
  p_idx:=private.so_month_index(ps,m);
  if p_idx is null then raise exception 'Tidak ada opname terakhir untuk dibuka kembali.'; end if;
  p:=ps->p_idx;
  if p->>'status'<>'closed' then raise exception 'Tidak ada opname terakhir untuk dibuka kembali.'; end if;
  nidx:=private.so_month_index(ps,(m+interval '1 month')::date);
  if nidx is not null and ps->nidx->>'status'='closed' then
   raise exception 'Bulan berikutnya sudah ditutup. Buka kembali bulan itu terlebih dahulu.';
  end if;
  p:=p||jsonb_build_object('status','reopened');
  ps:=jsonb_set(ps,array[p_idx::text],p);
  if nidx is not null then
   -- The following month becomes provisional again until this correction closes.
   nextp:=ps->nidx||jsonb_build_object('opening','{}'::jsonb,'opening_source','provisional','status','held');
   ps:=jsonb_set(ps,array[nidx::text],nextp);
  end if;
 elsif action='reactivate' then
  select value into p from jsonb_array_elements(ps) value order by (value->>'start')::date desc limit 1;
  if p is null or p->>'status'<>'held' then raise exception 'Selesaikan koreksi opname terlebih dahulu.'; end if;
  p:=p||jsonb_build_object('status','active');
  ps:=jsonb_set(ps,array[(jsonb_array_length(ps)-1)::text],p);
 elsif action in ('save','void','close','adjust_move') then
  if action='close' then
   m:=nullif(input->>'month','')::date;
   if m is null then
    -- Backward compatibility: the oldest unfinished month is the one being closed.
    select date_trunc('month',(value->>'start')::date)::date into m
    from jsonb_array_elements(ps) value
    where value->>'status' in ('active','reopened','held')
    order by (value->>'start')::date limit 1;
   end if;
   if m is null then m:=date_trunc('month',(input->>'date')::date)::date; end if;
   if m is null or m<>date_trunc('month',m)::date then raise exception 'Bulan opname tidak valid.'; end if;
   p_idx:=private.so_month_index(ps,m);
   if p_idx is null then raise exception 'Bulan opname tidak ditemukan.'; end if;
   if private.so_month_count(ps,m)>1 then raise exception 'Ada lebih dari satu periode pada bulan ini. Rapikan data lama terlebih dahulu.'; end if;
   p:=ps->p_idx;
   if p->>'status' not in ('active','reopened') then raise exception 'Bulan ini belum dapat ditutup.'; end if;
   pid:=p->>'id';
   cnt_date:=(input->>'date')::date;
   month_end:=(m+interval '1 month - 1 day')::date;
   if cnt_date is null or cnt_date<greatest(m,(p->>'start')::date) or cnt_date>(now() at time zone 'Asia/Jakarta')::date or cnt_date>=(m+interval '2 months')::date then raise exception 'Tanggal opname tidak valid.'; end if;
   if exists(select 1 from jsonb_array_elements(docs) v where coalesce(v->>'void','false')<>'true' and date_trunc('month',(v->>'end')::date)::date=m and v->>'period_id'<>p->>'id' and not (coalesce(p->'legacy_period_ids','[]'::jsonb) ? (v->>'period_id'))) then raise exception 'Ada transaksi bulan ini yang belum terhubung ke periode. Rapikan data lama terlebih dahulu.'; end if;
   if exists(select 1 from jsonb_array_elements(docs) v where coalesce(v->>'void','false')<>'true' and v->>'period_id'=p->>'id' and v->>'type'='sales' and (v->>'start')::date<=cnt_date and (v->>'end')::date>cnt_date) then raise exception 'Rentang Sales melewati batas opname. Perbaiki rentang terlebih dahulu.'; end if;
   if exists(select 1 from jsonb_array_elements(docs) v where coalesce(v->>'void','false')<>'true' and v->>'period_id'=p->>'id' and (v->>'end')::date>cnt_date) then raise exception 'Ada transaksi setelah tanggal opname. Koreksi tanggal atau transaksi dahulu.'; end if;
   b:=private.so_balances(s,p,cnt_date);rows:=coalesce(p->'catalog',private.so_catalog_rows(c));
   -- Reclosing an explicitly reopened period refreshes material valuation from
   -- the latest Master Barang price while preserving its historical catalog
   -- structure, conversions, and WIP/menu recipe snapshots.
   if p->>'status'='reopened' and jsonb_array_length(rows)>0 then
    fresh_rows:=private.so_catalog_rows(c);
    for j in 0..jsonb_array_length(rows)-1 loop
     item:=rows->j;
     if left(item->>'key',2)='m:' then
      select value into r from jsonb_array_elements(fresh_rows) where value->>'key'=item->>'key' and not (value ? 'error');
      if r is not null then rows:=jsonb_set(rows,array[j::text],item||jsonb_build_object('price',r->'price'));end if;
     end if;
    end loop;
   end if;
   -- Keep opening items and snapshot-only items even when a catalog item is disabled.
   for item in select value from jsonb_array_elements(coalesce(p->'opening_catalog','[]')) loop
    if not exists(select 1 from jsonb_array_elements(rows) v where v->>'key'=item->>'key') then rows:=rows||jsonb_build_array(item);end if;
   end loop;
   for doc in select value from jsonb_array_elements(docs) where (value->>'period_id'=p->>'id' or coalesce(p->'legacy_period_ids','[]'::jsonb) ? (value->>'period_id')) and coalesce(value->>'void','false')<>'true' loop
    for item in select value from jsonb_array_elements(doc->'postings') loop
     if not exists(select 1 from jsonb_array_elements(rows) v where v->>'key'=item->>'key') then rows:=rows||jsonb_build_array(item);end if;
    end loop;
   end loop;
   for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
    if item ? 'error' then raise exception '%',item->>'error';end if;
    k:=item->>'key';r:=input->'counts'->k;qty:=private.so_number(r->>'qty');
    select (value->>'factor')::numeric into factor from jsonb_array_elements(item->'units') where value->>'unit'=r->>'unit';
    if factor is null or factor<=0 then raise exception 'Satuan % tidak valid.',item->>'name';end if;
    counts:=jsonb_set(counts,array[k],to_jsonb(qty*factor),true);
   end loop;
   if counts='{}' then raise exception 'Tidak ada barang untuk opname.';end if;
   nm:=(m+interval '1 month')::date;
   -- A count performed in the following month still closes this month. Remove
   -- the following month's movements through the count date so the close and
   -- the derived opening describe the same end-of-month quantity.
   if cnt_date>=nm then
    normalized:=private.so_month_normalized_opening(jsonb_build_object('periods',ps,'documents',docs),counts,nm,cnt_date);
   else
    normalized:=counts;
   end if;
   for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
    k:=item->>'key';qty:=coalesce((normalized->>k)::numeric,0);price:=(item->>'price')::numeric;
    select coalesce(jsonb_object_agg(kind,amount),'{}') into movements from (select case when v->>'type'='expense' then coalesce(v->>'category','expense') else v->>'type' end as kind,sum((z->>'qty')::numeric) amount from jsonb_array_elements(docs) v cross join lateral jsonb_array_elements(v->'postings') z where (v->>'period_id'=pid or coalesce(p->'legacy_period_ids','[]'::jsonb) ? (v->>'period_id')) and coalesce(v->>'void','false')<>'true' and z->>'key'=k group by 1) totals;
    result:=result||jsonb_build_array(item||jsonb_build_object('movements',movements,'opening',coalesce((p->'opening'->>k)::numeric,0),'system',coalesce((b->>k)::numeric,0),'physical',qty,'variance',qty-coalesce((b->>k)::numeric,0),'variance_value',(qty-coalesce((b->>k)::numeric,0))*price));
   end loop;
   p:=p||jsonb_build_object('status','closed','end',month_end,'counted_at',cnt_date,'physical',counts,'normalized',normalized,'result',result,'catalog',rows,'closed_at',now(),'closed_by',auth.uid());
   ps:=jsonb_set(ps,array[p_idx::text],p);
   -- The next calendar month's opening is derived now, atomically with this close.
   op:=normalized;
   nidx:=private.so_month_index(ps,nm);
   if nidx is null then
    ps:=private.so_add_period(ps,jsonb_build_object(
     'id',gen_random_uuid(),'start',nm,'month',to_char(nm,'YYYY-MM'),'end',(nm+interval '1 month - 1 day')::date,
     'status','active','opening',op,'opening_source','previous_close','opening_catalog',rows,
     'previous_id',p->>'id','created_at',now()
    ));
   else
    nextp:=ps->nidx;
    if nextp->>'status'='closed' then raise exception 'Bulan berikutnya sudah ditutup. Buka kembali dulu sebelum mengubah Stock Awal.'; end if;
    nextp:=nextp||jsonb_build_object('opening',op,'opening_source','previous_close','opening_catalog',rows,'previous_id',p->>'id');
    if nextp->>'status' in ('held','opening_pending') then nextp:=nextp||jsonb_build_object('status','active'); end if;
    ps:=jsonb_set(ps,array[nidx::text],nextp);
   end if;
  else
   docid:=coalesce(nullif(input->>'id',''),request::text);
   select value,ordinality::int-1 into old_doc,idx from jsonb_array_elements(docs) with ordinality where value->>'id'=docid;
    if old_doc ? 'catalog_snapshot_ref' then
      old_doc:=(old_doc-'catalog_snapshot_ref')||jsonb_build_object('catalog_snapshot',private.so_catalog_snapshot(old_doc,snapshots));
    end if;
   if action='save' and (old_doc is not null or nullif(input->>'id','') is not null) then
    if old_doc is null or nullif(input->>'id','') is null or coalesce(old_doc->>'void','false')='true'
     or input->>'edit_version' is distinct from coalesce(old_doc->>'edit_version','0') then
     raise exception using errcode='SO001', message='Draft tetap tersedia. Tinjau transaksi terbaru sebelum melanjutkan edit.';
    end if;
   end if;
   if action='void' then
    if old_doc is null then raise exception 'Transaksi tidak ditemukan.'; end if;
    m:=date_trunc('month',(old_doc->>'end')::date)::date;
   else
    start_date:=coalesce((input->>'start')::date,(old_doc->>'start')::date);end_date:=coalesce((input->>'end')::date,(old_doc->>'end')::date);
    if start_date is null or end_date is null or end_date<start_date then raise exception 'Tanggal transaksi tidak valid.'; end if;
    m:=date_trunc('month',end_date)::date;
   end if;
   p_idx:=private.so_month_index(ps,m);
   if p_idx is null then
    if jsonb_array_length(ps)=0 then raise exception 'Isi Stock Awal terlebih dahulu.'; end if;
    if m<(select min(date_trunc('month',(value->>'start')::date)::date) from jsonb_array_elements(ps) value) then raise exception 'Tidak dapat mencatat transaksi sebelum Stock Awal pertama.'; end if;
    ps:=private.so_add_period(ps,private.so_month_period(jsonb_build_object('periods',ps,'documents',docs),m));
    p_idx:=private.so_month_index(ps,m);
   end if;
   if private.so_month_count(ps,m)>1 then raise exception 'Ada lebih dari satu periode pada bulan ini. Rapikan data lama terlebih dahulu.'; end if;
   p:=ps->p_idx;
   if coalesce((old_doc->>'void')::boolean,false) then raise exception 'Transaksi sudah dibatalkan dan tidak dapat dikoreksi atau disesuaikan lagi.';end if;
   if p->>'status'='closed' then raise exception 'Bulan ini sudah ditutup. Buka kembali opname bulan ini untuk mengoreksi.'; end if;
   if p->>'status' not in ('active','reopened','held') then raise exception 'Stock Awal bulan ini belum siap. Periksa opname sebelumnya.'; end if;
   if p->>'status'='held' then p:=p||jsonb_build_object('status','active'); end if;
   pid:=p->>'id';
   if old_doc is not null and old_doc->>'type' in ('move_in','adjustment_in','adjustment') then raise exception 'Koreksi dilakukan dari transaksi asal.';end if;
   if old_doc is not null and action<>'adjust_move' and exists(select 1 from jsonb_array_elements(docs) v where v->>'adjusts'=docid) then raise exception 'Move sudah disesuaikan; transaksi asal terkunci.';end if;
   if action='adjust_move' then
    if p->>'status'<>'active' then raise exception 'Penyesuaian Move hanya boleh di periode aktif kedua divisi.';end if;
    if old_doc is null or old_doc->>'type' is distinct from 'expense' or old_doc->>'category' is distinct from 'Move' then raise exception 'Pilih transaksi Move asal.';end if;
    if exists(select 1 from jsonb_array_elements(docs) v where v->>'adjusts'=docid) then raise exception 'Move sudah memiliki penyesuaian.';end if;
    -- Reverse old transfer in both active periods. A corrected new Move is separate.
    postings:='[]';for l in select value from jsonb_array_elements(old_doc->'postings') loop postings:=postings||jsonb_build_array(l||jsonb_build_object('qty',-(l->>'qty')::numeric));end loop;
    target:=(old_doc->>'target')::uuid;
    doc:=jsonb_build_object('id',request,'period_id',pid,'type','adjustment','category','Move','target',target,'adjusts',docid,'start',old_doc->>'start','end',old_doc->>'end','postings',postings,'created_at',now(),'actor',auth.uid());
   else
    if action='void' then
     doc:=old_doc||jsonb_build_object('void',true,'updated_at',now());
    else
     typ:=input->>'type';
     if typ not in ('receipt','expense','production','sales') or typ is null then raise exception 'Jenis transaksi tidak valid.'; end if;
     if start_date<greatest(m,coalesce((p->>'start')::date,m)) or end_date>=(m+interval '1 month')::date or end_date>(now() at time zone 'Asia/Jakarta')::date then raise exception 'Tanggal transaksi di luar periode aktif.'; end if;
     if p->>'status'='reopened' and end_date>coalesce((p->>'counted_at')::date,(p->>'end')::date) then raise exception 'Koreksi harus tetap di periode opname lama.'; end if;
     if typ<>'sales' and start_date<>end_date then raise exception 'Transaksi harian hanya satu tanggal.'; end if;
     if typ='sales' then
      if date_trunc('month',start_date)<>date_trunc('month',end_date) then raise exception 'Rentang Sales tidak boleh melewati pergantian bulan. Pisahkan menjadi dua transaksi.'; end if;
      if coalesce(input->>'confirm_overlap','false')<>'true' and exists(select 1 from jsonb_array_elements(docs) v where v->>'period_id'=pid and v->>'type'='sales' and v->>'id'<>docid and coalesce(v->>'void','false')<>'true' and (v->>'start')::date<=end_date and (v->>'end')::date>=start_date) then raise exception 'SALES_OVERLAP: Konfirmasi tambahan Sales untuk rentang yang bertumpuk.'; end if;
     end if;
     if old_doc is not null and old_doc->>'type'<>typ then raise exception 'Jenis transaksi tidak dapat diubah.'; end if;
     if old_doc is not null and date_trunc('month',(old_doc->>'end')::date)<>date_trunc('month',end_date) then raise exception 'Tanggal transaksi tidak boleh pindah bulan. Batalkan lalu buat transaksi baru.'; end if;
     if typ='expense' and coalesce(input->>'category','') not in ('Kalibrasi','RnD','QC','Suplies','Move','Waste','Lainnya') then raise exception 'Pilih kategori pengeluaran.'; end if;
     -- Corrections reuse the saved recipe and prices. New transactions read current catalog.
     if old_doc is not null then c:=old_doc->'catalog_snapshot';end if;
     for r in select value from jsonb_array_elements(coalesce(input->'lines','[]')) loop
      qty:=private.so_number(r->>'qty',true);k:=r->>'key';item:=private.so_item(c,k);
      if typ='sales' and left(k,2)<>'s:' or typ='production' and left(k,2)<>'w:' or typ='receipt' and left(k,2)<>'m:' or typ='expense' and left(k,2) not in ('m:','w:') then raise exception 'Barang tidak cocok untuk transaksi ini.';end if;
      if typ in ('sales','production') then
       for l in select value from jsonb_array_elements(item->'parts') loop postings:=postings||jsonb_build_array((l-'parts')||jsonb_build_object('qty',-(l->>'qty')::numeric*qty));end loop;
       if typ='production' then postings:=postings||jsonb_build_array((item-'parts')||jsonb_build_object('qty',(item->>'yield')::numeric*qty));end if;
      else
       select (value->>'factor')::numeric into factor from jsonb_array_elements(item->'units') where value->>'unit'=r->>'unit';
       if factor is null or factor<=0 then raise exception 'Satuan barang tidak valid.';end if;
       qty:=qty*factor;
       if typ='receipt' and nullif(r->>'invoice_total','') is not null then
        price:=private.so_number(r->>'invoice_total')/qty;
        item:=item||jsonb_build_object('price',price);
        -- Lock and update only the purchased item in the latest catalog, not the old snapshot.
        perform 1 from public.workspace_module_state where division_id=d and module_key='master_data:'||d for update;
        select payload into b from public.workspace_module_state where division_id=d and module_key='master_data:'||d;
        select ordinality::int-1 into j from jsonb_array_elements(b->'masterItems') with ordinality where value->>'id'=substr(k,3);
        if j is null then raise exception 'Barang invoice tidak lagi tersedia.';end if;
        b:=jsonb_set(b,array['masterItems',j::text],(b->'masterItems'->j)||jsonb_build_object('harga_beli_terakhir_per_satuan_dasar',price,'harga_per_satuan_dasar',price,'harga_referensi',price,'satuan_harga',item->>'unit','updated_at',now()));
        update public.workspace_module_state set payload=b,updated_at=now() where division_id=d and module_key='master_data:'||d;
       end if;
       postings:=postings||jsonb_build_array((item-'parts')||jsonb_build_object('qty',qty*case when typ='expense' then -1 else 1 end));
      end if;
     end loop;
     if jsonb_array_length(postings)=0 then raise exception 'Isi minimal satu barang/menu.';end if;
     doc:=jsonb_build_object('id',docid,'period_id',pid,'type',typ,'category',case when typ='expense' then input->>'category' else null end,'start',start_date,'end',end_date,'lines',input->'lines','postings',postings,'catalog_snapshot',c,'created_at',coalesce(old_doc->>'created_at',now()::text),'updated_at',now(),'actor',auth.uid());
    end if;
    if doc->>'category'='Move' then target:=coalesce((input->>'target')::uuid,(old_doc->>'target')::uuid);end if;
   end if;
   if doc->>'category'='Move' and target is null then raise exception 'Pilih tujuan Move yang sudah aktif.';end if;
   if target is not null then
    if target=d or not exists(select 1 from public.stock_opname_scopes sc join public.divisions dv on dv.id=sc.division_id where sc.division_id=target and sc.enabled and dv.is_active) then raise exception 'Tujuan Move belum aktif.';end if;
    if old_doc ? 'target' and old_doc->>'target'<>target::text then raise exception 'Tujuan Move tidak dapat diganti. Batalkan lalu buat baru.';end if;
    select * into target_st from public.stock_opname_state where division_id=target for update;
    if target_st.payload is null then raise exception 'Stock Awal tujuan belum aktif.'; end if;
    target_s:=target_st.payload;target_m:=date_trunc('month',(doc->>'end')::date)::date;
    target_idx:=private.so_month_index(target_s->'periods',target_m);
    if target_idx is null then
     if jsonb_array_length(coalesce(target_s->'periods','[]'::jsonb))=0 then raise exception 'Stock Awal tujuan belum aktif.'; end if;
     target_p:=private.so_month_period(target_s,target_m);
     target_s:=jsonb_set(target_s,'{periods}',private.so_add_period(target_s->'periods',target_p));
     target_idx:=private.so_month_index(target_s->'periods',target_m);
    else
     target_p:=target_s->'periods'->target_idx;
    end if;
    if target_p->>'status'='closed' then raise exception 'Opname tujuan sudah ditutup. Gunakan penyesuaian Move.'; end if;
    if target_p->>'status' not in ('active','reopened','held') then raise exception 'Stock Awal tujuan belum aktif.'; end if;
    if old_doc is not null then
     select value into target_doc from jsonb_array_elements(target_s->'documents') where value->>'source_id'=docid;
     if action='adjust_move' and old_doc->>'period_id'=pid and target_doc->>'period_id'=target_p->>'id' then raise exception 'Kedua periode masih aktif. Gunakan edit atau batalkan Move.'; end if;
     if action<>'adjust_move' and target_doc->>'period_id'<>target_p->>'id' then raise exception 'Opname tujuan sudah ditutup. Gunakan penyesuaian Move.'; end if;
    end if;
    for l in select value from jsonb_array_elements(doc->'postings') loop
     -- Explicit destination identity mapping; never assume IDs match across divisions.
     select value into r from jsonb_array_elements(coalesce(input->'mapping','[]')) where value->>'source'=l->>'key';
     if r is null and target_doc is not null then select value into target_item from jsonb_array_elements(target_doc->'postings') where value->>'source_key'=l->>'key';
     elsif r is not null then target_item:=private.so_item(private.so_catalog(target),r->>'target');
     else raise exception 'Pilih padanan barang di tujuan Move.'; end if;
     if target_item is null or target_item->>'unit'<>l->>'unit' then raise exception 'Satuan dasar barang tujuan harus sama.'; end if;
     target_posts:=target_posts||jsonb_build_array((target_item-'parts')||jsonb_build_object('source_key',l->>'key','qty',-(l->>'qty')::numeric));
    end loop;
    doc:=doc||jsonb_build_object('target',target);
    target_doc:=jsonb_build_object('id','move:'||(doc->>'id'),'source_id',doc->>'id','source_division',d,'period_id',target_p->>'id','type',case when action='adjust_move' then 'adjustment_in' else 'move_in' end,'start',doc->>'start','end',doc->>'end','void',coalesce((doc->>'void')::boolean,false),'postings',target_posts,'created_at',now());
    if (target_doc->>'start')::date<target_m then raise exception 'Tanggal Move lebih lama dari periode tujuan.'; end if;
    select coalesce(jsonb_agg(value),'[]') into b from jsonb_array_elements(target_s->'documents') where value->>'source_id'<>doc->>'id' or value->>'source_id' is null;
    target_s:=jsonb_set(target_s,'{documents}',b||jsonb_build_array(target_doc));
    target_p:=private.so_refresh_opening(target_s,target_m);
    target_s:=jsonb_set(target_s,array[target_idx::text],target_p);
    update public.stock_opname_state set payload=target_s,revision=revision+1,updated_at=now() where division_id=target;
   elsif old_doc->>'category'='Move' then raise exception 'Kategori Move tidak dapat diubah.';
   end if;
   if action in ('save','void') then doc:=doc||jsonb_build_object('edit_version',request); end if;
   if jsonb_typeof(doc->'catalog_snapshot')='object' then
      snapshot:=doc->'catalog_snapshot';
      snapshot_ref:=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
      if snapshots->snapshot_ref is null then
        snapshots:=coalesce(snapshots,'{}')||jsonb_build_object(snapshot_ref,snapshot);
      elsif snapshots->snapshot_ref is distinct from snapshot then
        raise exception 'Referensi katalog historis Stock Opname bentrok.';
      end if;
      doc:=(doc-'catalog_snapshot')||jsonb_build_object('catalog_snapshot_ref',snapshot_ref);
    end if;
    if old_doc is not null and action<>'adjust_move' then docs:=jsonb_set(docs,array[idx::text],doc);else docs:=docs||jsonb_build_array(doc);end if;
   -- Invoice corrections/voids recalculate the latest surviving invoice for each
   -- affected item. Historical document/opname snapshots are never rewritten.
   if doc->>'type'='receipt' then
    for k in select distinct v->>'key' from jsonb_array_elements(coalesce(doc->'lines','[]')||coalesce(old_doc->'lines','[]')) v loop
     select v into r from jsonb_array_elements(docs) v where v->>'type'='receipt' and coalesce(v->>'void','false')<>'true'
       and exists(select 1 from jsonb_array_elements(v->'lines') z where z->>'key'=k and nullif(z->>'invoice_total','') is not null)
       order by v->>'end' desc,v->>'created_at' desc limit 1;
     if r is not null then
      select (z->>'price')::numeric into price from jsonb_array_elements(r->'postings') z where z->>'key'=k limit 1;
     elsif old_doc is not null then
      select v into r from jsonb_array_elements(old_doc->'catalog_snapshot'->'masterItems') v where v->>'id'=substr(k,3);
      price:=coalesce((r->>'harga_beli_terakhir_per_satuan_dasar')::numeric,(r->>'harga_per_satuan_dasar')::numeric);
     else continue;
     end if;
     if price is not null then
      perform 1 from public.workspace_module_state where division_id=d and module_key='master_data:'||d for update;
      select payload into b from public.workspace_module_state where division_id=d and module_key='master_data:'||d;
      select ordinality::int-1 into j from jsonb_array_elements(b->'masterItems') with ordinality where value->>'id'=substr(k,3);
      if j is not null then
       b:=jsonb_set(b,array['masterItems',j::text],(b->'masterItems'->j)||jsonb_build_object('harga_beli_terakhir_per_satuan_dasar',price,'harga_per_satuan_dasar',price,'harga_referensi',price,'satuan_harga',b->'masterItems'->j->>'satuan_dasar','updated_at',now()));
       update public.workspace_module_state set payload=b,updated_at=now() where division_id=d and module_key='master_data:'||d;
      end if;
     end if;
    end loop;
   end if;
   -- A late count date means this month's opening must follow the edited ledger.
   p:=private.so_refresh_opening(ps,docs,m);
   ps:=jsonb_set(ps,array[p_idx::text],p);
  end if;
 else raise exception 'Aksi tidak dikenal.';
 end if;
 s:=jsonb_build_object('periods',ps,'documents',docs);
 if snapshots is not null then s:=s||jsonb_build_object('catalog_snapshots',snapshots); end if;
 update public.stock_opname_state set payload=s,revision=revision+1,updated_at=now() where division_id=d;
 insert into public.stock_opname_requests(request_id,actor_id,division_id,action,payload_hash) values(request,auth.uid(),d,action,md5(input::text));
 return private.so_write_result(d, input->'_ack_only'='true'::jsonb);
end $$;


ALTER FUNCTION "private"."so_mutate"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_number"("v" "text", "positive" boolean DEFAULT false) RETURNS numeric
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
declare n numeric;
begin
 if v is null or v !~ '^[0-9]+([.][0-9]+)?$' then raise exception 'Jumlah/harga harus berupa angka nonnegatif.'; end if;
 n:=v::numeric;
 if n>1000000000000 or (positive and n<=0) then raise exception 'Jumlah di luar batas.'; end if;
 return n;
end $_$;


ALTER FUNCTION "private"."so_number"("v" "text", "positive" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_patch_catalog_snapshot_storage"("install" boolean) RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $_$
DECLARE
  entry record;
  signature regprocedure;
  definition text;
  needle text;
  replacement text;
  expected_count int;
BEGIN
  FOR signature IN SELECT unnest(ARRAY[
    'private.so_mutate(uuid,bigint,uuid,text,jsonb)'::regprocedure,
    'private.so_view(uuid)'::regprocedure,
    'private.so_dashboard_view(uuid)'::regprocedure
  ]) LOOP
    definition := pg_get_functiondef(signature);
    FOR entry IN SELECT * FROM (VALUES
      ('so_mutate', 1, 1,
        $old$m date; nm date;$old$,
        $new$snapshot_ref text; snapshot jsonb; snapshots jsonb; m date; nm date;$new$),
      ('so_mutate', 2, 1,
        $old$into old_doc,idx from jsonb_array_elements(docs) with ordinality where value->>'id'=docid;$old$,
        $new$into old_doc,idx from jsonb_array_elements(docs) with ordinality where value->>'id'=docid;
    if old_doc ? 'catalog_snapshot_ref' then
      old_doc:=(old_doc-'catalog_snapshot_ref')||jsonb_build_object('catalog_snapshot',private.so_catalog_snapshot(old_doc,snapshots));
    end if;$new$),
      ('so_mutate', 3, 1,
        $old$if old_doc is not null and action<>'adjust_move' then docs:=jsonb_set(docs,array[idx::text],doc);else docs:=docs||jsonb_build_array(doc);end if;$old$,
        $new$if jsonb_typeof(doc->'catalog_snapshot')='object' then
      snapshot:=doc->'catalog_snapshot';
      snapshot_ref:=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
      if snapshots->snapshot_ref is null then
        snapshots:=coalesce(snapshots,'{}')||jsonb_build_object(snapshot_ref,snapshot);
      elsif snapshots->snapshot_ref is distinct from snapshot then
        raise exception 'Referensi katalog historis Stock Opname bentrok.';
      end if;
      doc:=(doc-'catalog_snapshot')||jsonb_build_object('catalog_snapshot_ref',snapshot_ref);
    end if;
    if old_doc is not null and action<>'adjust_move' then docs:=jsonb_set(docs,array[idx::text],doc);else docs:=docs||jsonb_build_array(doc);end if;$new$),
      -- The invoice baseline migration scans other receipts for historical prices.
      ('so_mutate', 4, 0,
        $old$v->'catalog_snapshot'->'masterItems'$old$,
        $new$private.so_catalog_snapshot(v,snapshots)->'masterItems'$new$),
      ('so_mutate', 5, 1,
        $old$s:=st.payload;$old$,
        $new$s:=st.payload; snapshots:=s->'catalog_snapshots';$new$),
      ('so_mutate', 6, 1,
        $old$update public.stock_opname_state set payload=s,revision=revision+1,updated_at=now() where division_id=d;$old$,
        $new$if snapshots is not null then s:=s||jsonb_build_object('catalog_snapshots',snapshots); end if;
 update public.stock_opname_state set payload=s,revision=revision+1,updated_at=now() where division_id=d;$new$),
      ('so_view', 1, 1,
        $old$response_documents jsonb;$old$,
        $new$response_documents jsonb;
 snapshots jsonb;$new$),
      ('so_view', 2, 1,
        $old$response_state := coalesce(st.payload,$old$,
        $new$snapshots := st.payload->'catalog_snapshots';
 response_state := coalesce(st.payload - 'catalog_snapshots',$new$),
      ('so_view', 3, 1,
        $old$(doc - 'catalog_snapshot')$old$,
        $new$(doc - 'catalog_snapshot' - 'catalog_snapshot_ref')$new$),
      ('so_view', 4, 3,
        $old$doc->'catalog_snapshot'$old$,
        $new$saved.catalog$new$),
      ('so_view', 5, 1,
        $old$AS history(doc, doc_order);$old$,
        $new$AS history(doc, doc_order)
  CROSS JOIN LATERAL (SELECT CASE WHEN doc->>'type' = 'sales'
    THEN private.so_catalog_snapshot(doc, snapshots) END AS catalog) saved;$new$),
      ('so_dashboard_view', 1, 1,
        $old$c jsonb; dashboard_state jsonb;$old$,
        $new$c jsonb; dashboard_state jsonb; snapshots jsonb;$new$),
      ('so_dashboard_view', 2, 1,
        $old$dashboard_state := coalesce(st.payload,$old$,
        $new$snapshots := st.payload->'catalog_snapshots';
  dashboard_state := coalesce(st.payload - 'catalog_snapshots',$new$),
      ('so_dashboard_view', 3, 1,
        $old$(doc-'catalog_snapshot')$old$,
        $new$(doc-'catalog_snapshot'-'catalog_snapshot_ref')$new$),
      ('so_dashboard_view', 4, 2,
        $old$doc->'catalog_snapshot'$old$,
        $new$saved.catalog$new$),
      ('so_dashboard_view', 5, 1,
        $old$as entries(doc,ordinality)$old$,
        $new$as entries(doc,ordinality)
    CROSS JOIN LATERAL (SELECT CASE WHEN doc->>'type'='sales'
      THEN private.so_catalog_snapshot(doc, snapshots) END AS catalog) saved$new$)
    ) AS patches(function_name, position, occurrences, before, after)
    WHERE function_name = (SELECT proname FROM pg_proc WHERE oid = signature)
    ORDER BY CASE WHEN install THEN position ELSE -position END
    LOOP
      needle := CASE WHEN install THEN entry.before ELSE entry.after END;
      replacement := CASE WHEN install THEN entry.after ELSE entry.before END;
      expected_count := (length(definition) - length(replace(definition, needle, ''))) / length(needle);
      -- Optional anchor exists only on installations with the invoice baseline migration.
      IF entry.occurrences = 0 AND expected_count = 0 THEN CONTINUE; END IF;
      IF expected_count <> greatest(entry.occurrences, 1) THEN
        RAISE EXCEPTION 'Pola fungsi Stock Opname berubah pada % (bagian %).', signature, entry.position;
      END IF;
      definition := replace(definition, needle, replacement);
    END LOOP;
    EXECUTE definition;
  END LOOP;
END;
$_$;


ALTER FUNCTION "private"."so_patch_catalog_snapshot_storage"("install" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_refresh_opening"("s" "jsonb", "m" "date") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
 SELECT private.so_refresh_opening(s->'periods',s->'documents',m);
$$;


ALTER FUNCTION "private"."so_refresh_opening"("s" "jsonb", "m" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_refresh_opening"("s" "jsonb", "m" "date") IS 'Recomputes a month opening from the previous saved physical count.';



CREATE OR REPLACE FUNCTION "private"."so_refresh_opening"("ps" "jsonb", "docs" "jsonb", "m" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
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
$$;


ALTER FUNCTION "private"."so_refresh_opening"("ps" "jsonb", "docs" "jsonb", "m" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_reset_opening"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare st public.stock_opname_state%rowtype; s jsonb; p jsonb; c jsonb; rows jsonb; item jsonb; r jsonb; counts jsonb:='{}'::jsonb; k text; qty numeric; factor numeric;
begin
 if not private.so_allowed(d) then raise exception 'Akses Stock Opname ditolak.'; end if;
 if action not in ('reset','confirm') or request is null then raise exception 'Aksi Stock Awal tidak valid.'; end if;
 perform pg_advisory_xact_lock(193722,1);
 if exists(select 1 from public.stock_opname_requests q where q.request_id=request) then
  if not exists(select 1 from public.stock_opname_requests q where q.request_id=request and q.actor_id=auth.uid() and q.division_id=d and q.action='opening_'||so_reset_opening.action and q.payload_hash=md5(input::text)) then raise exception 'ID permintaan tidak cocok.';end if;
  return private.so_write_result(d, input->'_ack_only'='true'::jsonb);
 end if;
 select * into st from public.stock_opname_state where division_id=d for update;
 if not found or st.revision<>expected_revision then raise exception 'Data berubah. Muat ulang sebelum menyimpan; draft tetap tersedia.';end if;
 s:=st.payload;
 if jsonb_array_length(coalesce(s->'periods','[]'::jsonb))<>1 then raise exception 'Stock Awal ini hanya dapat diulang sebelum periode berikutnya aktif.';end if;
 p:=s->'periods'->0;
 if action='reset' then
  if p->>'status'<>'reopened' then raise exception 'Buka kembali opname terakhir sebelum mengulang Stock Awal.';end if;
  -- Old variance is invalid as soon as its opening changes. Keep physical counts for recount.
  p:=(p-'result'-'catalog'-'closed_at'-'closed_by')||jsonb_build_object('opening','{}'::jsonb,'status','opening_pending','opening_reset_at',now(),'opening_reset_by',auth.uid());
 else
  if p->>'status'<>'opening_pending' then raise exception 'Stock Awal belum dikosongkan.';end if;
  c:=private.so_catalog(d); rows:=private.so_catalog_rows(c);
  for item in select value from jsonb_array_elements(coalesce(p->'opening_catalog','[]'::jsonb)) loop
   if left(item->>'key',2)<>'s:' and not exists(select 1 from jsonb_array_elements(rows) v where v->>'key'=item->>'key') then rows:=rows||jsonb_build_array(item);end if;
  end loop;
  if jsonb_array_length(rows)=0 then raise exception 'Lengkapi Master Barang terlebih dahulu.';end if;
  for item in select value from jsonb_array_elements(rows) where left(value->>'key',2)<>'s:' loop
   if item ? 'error' then raise exception '%',item->>'error';end if;
   k:=item->>'key';r:=input->'counts'->k;qty:=private.so_number(r->>'qty');
   select (value->>'factor')::numeric into factor from jsonb_array_elements(item->'units') where value->>'unit'=r->>'unit';
   if factor is null or factor<=0 then raise exception 'Satuan % tidak valid.',item->>'name';end if;
   counts:=jsonb_set(counts,array[k],to_jsonb(qty*factor),true);
  end loop;
  if counts='{}'::jsonb then raise exception 'Belum ada barang untuk dihitung.';end if;
  if (select count(*) from jsonb_object_keys(coalesce(input->'counts','{}'::jsonb)))<>(select count(*) from jsonb_object_keys(counts)) then raise exception 'Daftar Stock Awal tidak cocok dengan master.';end if;
  p:=p||jsonb_build_object('opening',counts,'opening_catalog',rows,'status','reopened','opening_confirmed_at',now(),'opening_confirmed_by',auth.uid());
 end if;
 s:=jsonb_set(s,'{periods,0}',p);
 update public.stock_opname_state set payload=s,revision=revision+1,updated_at=now() where division_id=d;
 insert into public.stock_opname_requests(request_id,actor_id,division_id,action,payload_hash) values(request,auth.uid(),d,'opening_'||action,md5(input::text));
 return private.so_write_result(d, input->'_ack_only'='true'::jsonb);
end $$;


ALTER FUNCTION "private"."so_reset_opening"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_target_catalog"("origin" "uuid", "destination" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
 if not private.so_allowed(origin) or not exists(select 1 from public.stock_opname_scopes where division_id=destination and enabled) then raise exception 'Tujuan tidak tersedia.';end if;
 return (select coalesce(jsonb_agg(value-'price'-'parts'),'[]') from jsonb_array_elements(private.so_catalog_rows(private.so_catalog(destination))) where left(value->>'key',2)<>'s:');
end $$;


ALTER FUNCTION "private"."so_target_catalog"("origin" "uuid", "destination" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."so_view"("d" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
 st public.stock_opname_state%ROWTYPE;
 c jsonb;
 p jsonb;
 targets jsonb;
 months jsonb;
 response_state jsonb;
 response_documents jsonb;
 snapshots jsonb;
BEGIN
 IF NOT private.so_allowed(d) THEN RAISE EXCEPTION 'Akses Stock Opname ditolak.'; END IF;
 SELECT * INTO st FROM public.stock_opname_state WHERE division_id = d;
 c := private.so_catalog(d);

 SELECT value INTO p FROM jsonb_array_elements(coalesce(st.payload->'periods','[]')) value
 WHERE value->>'status' IN ('active','reopened','held','opening_pending')
 ORDER BY (value->>'start')::date LIMIT 1;
 IF p IS NULL THEN
  SELECT value INTO p FROM jsonb_array_elements(coalesce(st.payload->'periods','[]')) value
  ORDER BY (value->>'start')::date DESC LIMIT 1;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',value->>'id','month',to_char((value->>'start')::date,'YYYY-MM'),
  'start',value->>'start','end',value->>'end','status',value->>'status',
  'counted_at',value->>'counted_at','opening_source',value->>'opening_source',
  'has_result',(value ? 'result')
 ) ORDER BY (value->>'start')::date),'[]'::jsonb) INTO months
 FROM jsonb_array_elements(coalesce(st.payload->'periods','[]')) value;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.division_id,'name',w.name||' · '||dv.name)),'[]') INTO targets
 FROM public.stock_opname_scopes s JOIN public.divisions dv ON dv.id = s.division_id
 JOIN public.workspaces w ON w.id = s.workspace_id WHERE s.enabled AND dv.is_active AND s.division_id <> d;

 snapshots := st.payload->'catalog_snapshots';
 response_state := coalesce(st.payload - 'catalog_snapshots','{"periods":[],"documents":[]}');
 IF jsonb_typeof(response_state->'documents') = 'array' THEN
  SELECT coalesce(jsonb_agg(
   (doc - 'catalog_snapshot' - 'catalog_snapshot_ref') ||
   CASE WHEN doc->>'type' = 'sales' AND jsonb_typeof(saved.catalog) = 'object' THEN
    jsonb_build_object('catalog_snapshot', jsonb_build_object(
     'menus', coalesce(saved.catalog->'menus', '[]'::jsonb),
     'menuRecipeLines', coalesce(saved.catalog->'menuRecipeLines', '[]'::jsonb)
    ))
   ELSE '{}'::jsonb END
   ORDER BY doc_order
  ), '[]'::jsonb) INTO response_documents
  FROM jsonb_array_elements(response_state->'documents') WITH ORDINALITY AS history(doc, doc_order)
  CROSS JOIN LATERAL (SELECT CASE WHEN doc->>'type' = 'sales'
    THEN private.so_catalog_snapshot(doc, snapshots) END AS catalog) saved;

  response_state := jsonb_set(response_state, '{documents}', response_documents);
 END IF;

 RETURN jsonb_build_object(
  'state',response_state,'revision',coalesce(st.revision,0),
  'catalog',private.so_catalog_rows(c),
  'balance',private.so_balances(response_state,coalesce(p,'{}')),
  'targets',targets,
  'month',case when p is null then null else to_char((p->>'start')::date,'YYYY-MM') end,
  'months',months
 );
END;
$$;


ALTER FUNCTION "private"."so_view"("d" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "private"."so_view"("d" "uuid") IS 'Stock Opname view with calendar-month selector and oldest-unfinished default.';



CREATE OR REPLACE FUNCTION "private"."so_write_result"("d" "uuid", "ack_only" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
BEGIN
 IF ack_only THEN
  RETURN (SELECT jsonb_build_object('write_confirmed',true,'revision',s.revision)
   FROM public.stock_opname_state s WHERE s.division_id=d);
 END IF;
 RETURN private.so_view(d);
END;
$$;


ALTER FUNCTION "private"."so_write_result"("d" "uuid", "ack_only" boolean) OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."vouchers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "batch_id" "uuid" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "short_code_hash" "bytea" NOT NULL,
    "short_code_ciphertext" "bytea" NOT NULL,
    "short_code_tail" "text" NOT NULL,
    "token_hash" "bytea" NOT NULL,
    "token_ciphertext" "bytea" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "valid_from" timestamp with time zone NOT NULL,
    "valid_until" timestamp with time zone NOT NULL,
    "bound_reservation_id" "uuid",
    "bound_at" timestamp with time zone,
    "redeemed_guest_id" "uuid",
    "redeemed_at" timestamp with time zone,
    "redeemed_by" "uuid",
    "voided_at" timestamp with time zone,
    "voided_by" "uuid",
    "void_reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "vouchers_check" CHECK (("valid_until" > "valid_from")),
    CONSTRAINT "vouchers_check1" CHECK ((("status" <> 'bound'::"text") OR ("bound_reservation_id" IS NOT NULL))),
    CONSTRAINT "vouchers_check2" CHECK ((("status" <> 'redeemed'::"text") OR (("redeemed_guest_id" IS NOT NULL) AND ("redeemed_at" IS NOT NULL)))),
    CONSTRAINT "vouchers_short_code_tail_check" CHECK (("length"("short_code_tail") = 4)),
    CONSTRAINT "vouchers_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'bound'::"text", 'redeemed'::"text", 'voided'::"text"])))
);


ALTER TABLE "public"."vouchers" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_block_reason"("v" "public"."vouchers", "p_workspace_id" "uuid") RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT CASE
    WHEN v.workspace_id <> p_workspace_id THEN 'OTHER_OUTLET'
    WHEN v.status = 'voided' THEN 'VOIDED'
    WHEN v.status = 'redeemed' THEN 'ALREADY_USED'
    WHEN now() >= v.valid_until THEN 'EXPIRED'
    WHEN v.status = 'bound' THEN 'BOUND_ELSEWHERE'
    WHEN now() < v.valid_from THEN 'NOT_YET_ACTIVE'
    ELSE NULL
  END
$$;


ALTER FUNCTION "private"."voucher_block_reason"("v" "public"."vouchers", "p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_can_redeem"("p_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT public.is_current_user_developer()
    OR (
      EXISTS (SELECT 1 FROM public.workspace_memberships AS m
              WHERE m.workspace_id = p_workspace_id AND m.user_id = auth.uid() AND m.role = 'service')
      AND EXISTS (SELECT 1 FROM public.workspace_division_memberships AS dm
                  JOIN public.divisions AS d ON d.id = dm.division_id AND d.workspace_id = dm.workspace_id
                  WHERE dm.workspace_id = p_workspace_id AND dm.user_id = auth.uid()
                    AND d.is_active AND lower(btrim(d.name)) = 'service')
    )
$$;


ALTER FUNCTION "private"."voucher_can_redeem"("p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_claim"("p_request_id" "uuid", "p_action" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  existing public.voucher_requests%ROWTYPE;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan wajib diisi.';
  END IF;
  -- A parallel duplicate waits here on the unique key until the first one commits, then reads its answer.
  INSERT INTO public.voucher_requests (request_id, actor_id, action) VALUES (p_request_id, auth.uid(), p_action)
  ON CONFLICT (request_id) DO NOTHING;
  IF FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO existing FROM public.voucher_requests WHERE request_id = p_request_id;
  IF existing.actor_id <> auth.uid() OR existing.action <> p_action THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan sudah dipakai untuk aksi lain.';
  END IF;
  RETURN coalesce(existing.response, jsonb_build_object('result', 'PENDING'));
END
$$;


ALTER FUNCTION "private"."voucher_claim"("p_request_id" "uuid", "p_action" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_decrypt"("p_value" "bytea") RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT extensions.pgp_sym_decrypt(p_value, private.voucher_secret('voucher_enc_key'))
$$;


ALTER FUNCTION "private"."voucher_decrypt"("p_value" "bytea") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_display_status"("v" "public"."vouchers") RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT CASE
    WHEN v.status = 'voided' THEN 'voided'
    WHEN v.status = 'redeemed' THEN 'redeemed'
    WHEN now() >= v.valid_until THEN 'expired'
    ELSE v.status
  END
$$;


ALTER FUNCTION "private"."voucher_display_status"("v" "public"."vouchers") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_encrypt"("p_value" "text") RETURNS "bytea"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  SELECT extensions.pgp_sym_encrypt(p_value, private.voucher_secret('voucher_enc_key'), 'cipher-algo=aes256, s2k-mode=1')
$$;


ALTER FUNCTION "private"."voucher_encrypt"("p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_event"("p_workspace_id" "uuid", "p_voucher_id" "uuid", "p_type" "text", "p_result" "text", "p_guest_id" "uuid", "p_reservation_id" "uuid", "p_device_id" "uuid", "p_metadata" "jsonb") RETURNS "void"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  INSERT INTO public.voucher_events (workspace_id, voucher_id, event_type, result_code, guest_id, reservation_id, actor_id, device_id, metadata)
  VALUES (p_workspace_id, p_voucher_id, p_type, p_result, p_guest_id, p_reservation_id, auth.uid(), p_device_id, coalesce(p_metadata, '{}'::jsonb))
$$;


ALTER FUNCTION "private"."voucher_event"("p_workspace_id" "uuid", "p_voucher_id" "uuid", "p_type" "text", "p_result" "text", "p_guest_id" "uuid", "p_reservation_id" "uuid", "p_device_id" "uuid", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_finish"("p_request_id" "uuid", "p_response" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  UPDATE public.voucher_requests SET response = p_response WHERE request_id = p_request_id;
  SELECT p_response;
$$;


ALTER FUNCTION "private"."voucher_finish"("p_request_id" "uuid", "p_response" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_fix_b32"("p_value" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT translate(p_value, 'OIL', '011')
$$;


ALTER FUNCTION "private"."voucher_fix_b32"("p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_hash"("p_kind" "text", "p_value" "text") RETURNS "bytea"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT extensions.hmac(p_kind || ':' || p_value, private.voucher_secret('voucher_hmac_key'), 'sha256')
$$;


ALTER FUNCTION "private"."voucher_hash"("p_kind" "text", "p_value" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_batches" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "template_version_id" "uuid" NOT NULL,
    "quantity" integer NOT NULL,
    "valid_from" timestamp with time zone NOT NULL,
    "valid_until" timestamp with time zone NOT NULL,
    "idempotency_key" "uuid" NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "cancelled_at" timestamp with time zone,
    "cancelled_by" "uuid",
    "cancel_reason" "text",
    CONSTRAINT "voucher_batches_check" CHECK (("valid_until" > "valid_from")),
    CONSTRAINT "voucher_batches_quantity_check" CHECK ((("quantity" >= 1) AND ("quantity" <= 500)))
);


ALTER TABLE "public"."voucher_batches" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_issue"("p_batch" "public"."voucher_batches", "p_category_prefix" "text") RETURNS integer
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  token text;
  short_body text;
  made integer := 0;
  tries integer;
BEGIN
  FOR i IN 1 .. p_batch.quantity LOOP
    tries := 0;
    LOOP
      tries := tries + 1;
      token := 'BV1' || private.voucher_random_b32(26);
      short_body := private.voucher_random_b32(8);
      BEGIN
        INSERT INTO public.vouchers (workspace_id, batch_id, category_id, short_code_hash, short_code_ciphertext,
          short_code_tail, token_hash, token_ciphertext, valid_from, valid_until)
        VALUES (p_batch.workspace_id, p_batch.id, p_batch.category_id,
          private.voucher_hash('s', p_category_prefix || short_body), private.voucher_encrypt(p_category_prefix || '-' || short_body),
          right(short_body, 4), private.voucher_hash('t', token), private.voucher_encrypt(token),
          p_batch.valid_from, p_batch.valid_until);
        made := made + 1;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- A 128-bit collision is practically impossible; retry with fresh randomness anyway.
        IF tries >= 5 THEN RAISE; END IF;
      END;
    END LOOP;
  END LOOP;
  INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, actor_id)
  SELECT v.workspace_id, v.id, v.batch_id, 'created', auth.uid() FROM public.vouchers AS v WHERE v.batch_id = p_batch.id;
  RETURN made;
END
$$;


ALTER FUNCTION "private"."voucher_issue"("p_batch" "public"."voucher_batches", "p_category_prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_lookup"("p_code" "text", "p_prefix" "text") RETURNS "public"."vouchers"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_parsed jsonb := private.voucher_parse(p_code, p_prefix);
  v_match public.vouchers;
BEGIN
  IF v_parsed IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_parsed->>'kind' = 'token' THEN
    SELECT * INTO v_match FROM public.vouchers WHERE token_hash = decode(v_parsed->>'hash', 'hex');
  ELSE
    SELECT * INTO v_match FROM public.vouchers WHERE short_code_hash = decode(v_parsed->>'hash', 'hex');
  END IF;
  RETURN v_match;
END
$$;


ALTER FUNCTION "private"."voucher_lookup"("p_code" "text", "p_prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_on_guest_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v public.vouchers;
BEGIN
  BEGIN
    UPDATE public.vouchers
    SET status = 'redeemed', redeemed_guest_id = NEW.id, redeemed_at = clock_timestamp(), redeemed_by = auth.uid()
    WHERE bound_reservation_id = NEW.reservation_id AND workspace_id = NEW.workspace_id AND status = 'bound'
      AND now() < valid_until
    RETURNING * INTO v;
    IF FOUND THEN
      INSERT INTO public.voucher_redemptions (voucher_id, workspace_id, guest_id, reservation_id, redeemed_at, redeemed_by)
      VALUES (v.id, v.workspace_id, NEW.id, NEW.reservation_id, v.redeemed_at, auth.uid());
      PERFORM private.voucher_event(v.workspace_id, v.id, 'redeemed', 'OK', NEW.id, NEW.reservation_id, NULL, '{"source":"reservation"}');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.voucher_events (workspace_id, event_type, result_code, guest_id, reservation_id, actor_id, metadata)
    VALUES (NEW.workspace_id, 'redeem_rejected', 'ERROR', NEW.id, NEW.reservation_id, auth.uid(), jsonb_build_object('source', 'reservation', 'error', SQLERRM));
  END;
  RETURN NULL;
END
$$;


ALTER FUNCTION "private"."voucher_on_guest_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_on_reservation_arrived"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v public.vouchers;
BEGIN
  FOR v IN
    UPDATE public.vouchers
    SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(),
        void_reason = 'Reservasi ditandai datang, tidak didudukkan lewat app'
    WHERE bound_reservation_id = NEW.id AND status = 'bound'
    RETURNING *
  LOOP
    PERFORM private.voucher_event(v.workspace_id, v.id, 'voided', NULL, NULL, NEW.id, NULL,
      jsonb_build_object('reason', v.void_reason, 'source', 'reservation_arrived'));
  END LOOP;
  RETURN NULL;
END
$$;


ALTER FUNCTION "private"."voucher_on_reservation_arrived"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_on_reservation_release"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v public.vouchers;
BEGIN
  FOR v IN
    UPDATE public.vouchers SET status = 'active', bound_reservation_id = NULL, bound_at = NULL
    WHERE bound_reservation_id = OLD.id AND status = 'bound'
    RETURNING *
  LOOP
    PERFORM private.voucher_event(v.workspace_id, v.id, 'unbound', NULL, NULL, OLD.id, NULL,
      jsonb_build_object('source', CASE
        WHEN TG_OP = 'DELETE' THEN 'reservation_deleted'
        WHEN NEW.status = 'no_show' THEN 'reservation_no_show'
        ELSE 'reservation_cancelled' END));
  END LOOP;
  RETURN NULL;
END
$$;


ALTER FUNCTION "private"."voucher_on_reservation_release"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_parse"("p_code" "text", "p_prefix" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_raw text := upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'));
  v_prefix text := upper(btrim(coalesce(p_prefix, '')));
  v_body text;
BEGIN
  IF v_raw ~ '^BV1[0-9A-Z]{26}$' THEN
    v_body := private.voucher_fix_b32(substr(v_raw, 4));
    RETURN jsonb_build_object('kind', 'token', 'hash', encode(private.voucher_hash('t', 'BV1' || v_body), 'hex'));
  END IF;
  -- Manual entry: the staff member picks a prefix and may type only the 8 characters after it.
  IF v_prefix <> '' AND v_raw ~ '^[0-9A-Z]{8}$' THEN
    v_raw := v_prefix || v_raw;
  END IF;
  IF length(v_raw) < 10 OR length(v_raw) > 14 THEN
    RETURN NULL;
  END IF;
  -- A typed code that does not start with the chosen prefix is UNKNOWN (PRD 4.6).
  IF v_prefix <> '' AND left(v_raw, length(v_raw) - 8) <> v_prefix THEN
    RETURN NULL;
  END IF;
  v_body := private.voucher_fix_b32(right(v_raw, 8));
  RETURN jsonb_build_object('kind', 'short', 'hash', encode(private.voucher_hash('s', left(v_raw, length(v_raw) - 8) || v_body), 'hex'));
END
$_$;


ALTER FUNCTION "private"."voucher_parse"("p_code" "text", "p_prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_public_view"("v" "public"."vouchers") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT jsonb_build_object(
    'category', c.name,
    'code_hint', c.prefix || '-····' || v.short_code_tail,
    'valid_from', v.valid_from,
    'valid_until', v.valid_until,
    'outlet', w.name,
    'used_at', v.redeemed_at,
    'used_outlet', CASE WHEN v.redeemed_at IS NOT NULL THEN w.name END)
  FROM public.voucher_categories AS c, public.workspaces AS w
  WHERE c.id = v.category_id AND w.id = v.workspace_id
$$;


ALTER FUNCTION "private"."voucher_public_view"("v" "public"."vouchers") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_random_b32"("p_chars" integer) RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes((p_chars * 5 + 7) / 8);
  result text := '';
  v integer;
BEGIN
  FOR i IN 0 .. p_chars - 1 LOOP
    v := 0;
    FOR j IN 0 .. 4 LOOP
      v := v * 2 + get_bit(bytes, i * 5 + j);
    END LOOP;
    result := result || substr(alphabet, v + 1, 1);
  END LOOP;
  RETURN result;
END
$$;


ALTER FUNCTION "private"."voucher_random_b32"("p_chars" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_require_developer"() RETURNS "void"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_current_user_developer() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Hanya developer yang bisa mengelola voucher.';
  END IF;
END
$$;


ALTER FUNCTION "private"."voucher_require_developer"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_secret"("p_name" "text") RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT s.decrypted_secret FROM vault.decrypted_secrets AS s WHERE s.name = p_name
$$;


ALTER FUNCTION "private"."voucher_secret"("p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_take_rate"() RETURNS boolean
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  v_hits integer;
  v_bucket timestamptz := date_trunc('minute', clock_timestamp());
BEGIN
  DELETE FROM public.voucher_rate_limits WHERE actor_id = auth.uid() AND window_start < v_bucket - interval '10 minutes';
  INSERT INTO public.voucher_rate_limits AS r (actor_id, window_start, hits) VALUES (auth.uid(), v_bucket, 1)
  ON CONFLICT (actor_id, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= 30;
END
$$;


ALTER FUNCTION "private"."voucher_take_rate"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."voucher_valid_phone"("p_phone" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  -- Same rule as the reservation form (assets/js/guestops-reservations.js).
  SELECT coalesce(regexp_replace(p_phone, '[\s-]', '', 'g') ~ '^(\+?62|0)[0-9]{8,13}$', false)
$_$;


ALTER FUNCTION "private"."voucher_valid_phone"("p_phone" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."calculate_menu_recipe_cost"("p_menu_id" "uuid") RETURNS numeric
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare
  v_total numeric(18,6) := 0;
  v_line record;
  v_factor numeric(18,6);
  v_unit_price numeric(18,6);
  v_child_yield numeric(18,6);
  v_child_cost numeric(18,6);
begin
  if not exists (
    select 1 from public.menus m
    where m.id = p_menu_id and m.is_active = true
  ) then
    raise exception 'Menu is missing or inactive.';
  end if;

  if not exists (
    select 1 from public.menu_recipe_lines l
    where l.menu_id = p_menu_id
  ) then
    raise exception 'Menu recipe has no components.';
  end if;

  for v_line in
    select * from public.menu_recipe_lines l
    where l.menu_id = p_menu_id
    order by l.sort_order, l.id
  loop
    if v_line.component_type = 'item' then
      select c.factor_to_base, i.base_unit_price
        into v_factor, v_unit_price
      from public.item_unit_conversions c
      join public.items i on i.id = c.item_id
      where c.item_id = v_line.item_id
        and c.unit_id = v_line.unit_id
        and i.is_active = true;

      if not found or v_unit_price is null then
        raise exception 'Menu recipe component item has no valid base-unit price or conversion.';
      end if;

      v_total := v_total + (v_line.quantity * v_factor * v_unit_price);
    else
      select r.yield_quantity into v_child_yield
      from public.wip_recipes r
      where r.id = v_line.wip_recipe_id and r.is_active = true;

      if not found or v_child_yield <= 0 then
        raise exception 'Menu WIP component is missing, inactive, or has invalid yield.';
      end if;

      v_child_cost := public.calculate_wip_recipe_cost(v_line.wip_recipe_id);
      v_total := v_total + (v_line.quantity * (v_child_cost / v_child_yield));
    end if;
  end loop;

  return v_total;
end;
$$;


ALTER FUNCTION "public"."calculate_menu_recipe_cost"("p_menu_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."calculate_wip_recipe_cost"("p_wip_recipe_id" "uuid", "p_path" "uuid"[] DEFAULT ARRAY[]::"uuid"[]) RETURNS numeric
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare
  v_yield numeric(18,6);
  v_total numeric(18,6) := 0;
  v_line record;
  v_factor numeric(18,6);
  v_unit_price numeric(18,6);
  v_child_yield numeric(18,6);
  v_child_cost numeric(18,6);
begin
  if p_wip_recipe_id = any(p_path) then
    raise exception 'Circular WIP recipe dependency detected during cost calculation.';
  end if;

  select r.yield_quantity into v_yield
  from public.wip_recipes r
  where r.id = p_wip_recipe_id and r.is_active = true;

  if not found then
    raise exception 'WIP recipe is missing or inactive.';
  end if;

  if not exists (
    select 1 from public.wip_recipe_lines l
    where l.wip_recipe_id = p_wip_recipe_id
  ) then
    raise exception 'WIP recipe has no components.';
  end if;

  for v_line in
    select * from public.wip_recipe_lines l
    where l.wip_recipe_id = p_wip_recipe_id
    order by l.sort_order, l.id
  loop
    if v_line.component_type = 'item' then
      select c.factor_to_base, i.base_unit_price
        into v_factor, v_unit_price
      from public.item_unit_conversions c
      join public.items i on i.id = c.item_id
      where c.item_id = v_line.item_id
        and c.unit_id = v_line.unit_id
        and i.is_active = true;

      if not found or v_unit_price is null then
        raise exception 'WIP recipe component item has no valid base-unit price or conversion.';
      end if;

      v_total := v_total + (v_line.quantity * v_factor * v_unit_price);
    else
      select r.yield_quantity into v_child_yield
      from public.wip_recipes r
      where r.id = v_line.component_wip_id and r.is_active = true;

      if not found or v_child_yield <= 0 then
        raise exception 'Nested WIP component is missing, inactive, or has invalid yield.';
      end if;

      v_child_cost := public.calculate_wip_recipe_cost(
        v_line.component_wip_id,
        p_path || p_wip_recipe_id
      );

      v_total := v_total + (v_line.quantity * (v_child_cost / v_child_yield));
    end if;
  end loop;

  return v_total;
end;
$$;


ALTER FUNCTION "public"."calculate_wip_recipe_cost"("p_wip_recipe_id" "uuid", "p_path" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  v_reason text := NULLIF(btrim(p_reason), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sesi akun tidak valid.' USING ERRCODE = '42501';
  END IF;

  IF v_reason IS NULL OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Alasan koreksi wajib diisi (maksimal 500 karakter).' USING ERRCODE = '22023';
  END IF;

  IF p_guest_name IS NULL OR btrim(p_guest_name) = '' THEN
    RAISE EXCEPTION 'Nama tamu wajib diisi.' USING ERRCODE = '22023';
  END IF;

  IF p_pack IS NULL OR p_pack < 1 OR p_pack > 100 THEN
    RAISE EXCEPTION 'Jumlah pack harus antara 1 dan 100.' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.guest_audit_reason', v_reason, true);

  UPDATE public.guests
  SET guest_name = btrim(p_guest_name),
      pack = p_pack,
      phone = NULLIF(btrim(COALESCE(p_phone, '')), ''),
      updated_at = clock_timestamp()
  WHERE id = p_guest_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tamu tidak ditemukan atau akses ditolak.' USING ERRCODE = '42501';
  END IF;
END;
$$;


ALTER FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") IS 'Updates guest correction fields under caller RLS and attaches a required reason to the database audit trigger.';



CREATE OR REPLACE FUNCTION "public"."default_workspace_id"() RETURNS "uuid"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select id from public.workspaces order by created_at, id limit 1
$$;


ALTER FUNCTION "public"."default_workspace_id"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."end_user_monitoring_session"() RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_session public.user_monitoring_sessions%rowtype;
begin
  if auth.uid() is null or v_auth_session_id is null then
    return false;
  end if;

  update public.user_monitoring_sessions
  set status = 'logged_out', ended_at = now(), last_seen_at = now(), last_active_at = now()
  where auth_session_id = v_auth_session_id
    and user_id = auth.uid()
    and status <> 'logged_out'
  returning * into v_session;

  if not found then
    return false;
  end if;

  insert into public.user_monitoring_activity (
    event_type, user_id, actor_email, actor_name, actor_role,
    auth_session_id, workspace_id, workspace_name, source
  ) values (
    'logout', v_session.user_id, v_session.user_email, v_session.display_name,
    v_session.role, v_session.auth_session_id, v_session.workspace_id,
    v_session.workspace_name, 'password'
  );

  return true;
end;
$$;


ALTER FUNCTION "public"."end_user_monitoring_session"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ensure_item_base_unit_conversion"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'INSERT' then
    insert into public.item_unit_conversions (
      item_id, unit_id, factor_to_base, is_base_unit
    )
    values (new.id, new.base_unit_id, 1, true)
    on conflict (item_id, unit_id)
    do update set factor_to_base = 1, is_base_unit = true;
    return new;
  end if;

  if new.base_unit_id is distinct from old.base_unit_id then
    if exists (
      select 1
      from public.item_unit_conversions c
      where c.item_id = old.id
    ) then
      raise exception 'Base unit cannot be changed after unit conversions are configured. Use a controlled conversion migration.';
    end if;

    insert into public.item_unit_conversions (
      item_id, unit_id, factor_to_base, is_base_unit
    )
    values (new.id, new.base_unit_id, 1, true)
    on conflict (item_id, unit_id)
    do update set factor_to_base = 1, is_base_unit = true;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."ensure_item_base_unit_conversion"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."has_workspace_role"("target_workspace_id" "uuid", "allowed_roles" "text"[]) RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select public.is_current_user_developer()
    or exists (
      select 1 from public.workspace_memberships m
      where m.workspace_id = target_workspace_id
        and m.user_id = (select auth.uid())
        and m.role = any(allowed_roles)
    );
$$;


ALTER FUNCTION "public"."has_workspace_role"("target_workspace_id" "uuid", "allowed_roles" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_current_user_developer"() RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'developer'
  );
$$;


ALTER FUNCTION "public"."is_current_user_developer"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_workspace_member"("target_workspace_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
  select public.is_current_user_developer()
    or exists (
      select 1 from public.workspace_memberships m
      where m.workspace_id = target_workspace_id
        and m.user_id = (select auth.uid())
    );
$$;


ALTER FUNCTION "public"."is_workspace_member"("target_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_guest_status_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_changes text[] := ARRAY[]::text[];
  v_reason text := NULLIF(btrim(current_setting('app.guest_audit_reason', true)), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.guest_status_history
      (workspace_id, guest_id, status, label, detail, changed_by, changed_at)
    VALUES
      (NEW.workspace_id, NEW.id, NEW.status, 'Terdaftar',
       NEW.pack::text || ' pack', auth.uid(), clock_timestamp());

    IF NEW.status = 'seated' THEN
      INSERT INTO public.guest_status_history
        (workspace_id, guest_id, status, label, detail, changed_by, changed_at)
      VALUES
        (NEW.workspace_id, NEW.id, NEW.status, 'Langsung Duduk',
         'Meja ' || COALESCE(NULLIF(btrim(NEW.table_label), ''), 'Belum ditentukan'),
         auth.uid(), clock_timestamp());
    END IF;
  ELSE
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      INSERT INTO public.guest_status_history
        (workspace_id, guest_id, status, label, detail, reason, changed_by, changed_at)
      VALUES (
        NEW.workspace_id, NEW.id, NEW.status,
        CASE NEW.status
          WHEN 'called' THEN 'Dipanggil'
          WHEN 'seated' THEN 'Duduk'
          WHEN 'done' THEN 'Selesai'
          WHEN 'missed' THEN 'Lupa diselesaikan'
          WHEN 'cancelled' THEN 'Dibatalkan'
          ELSE 'Menunggu'
        END,
        CASE
          WHEN NEW.status = 'seated' THEN
            'Meja ' || COALESCE(NULLIF(btrim(NEW.table_label), ''), 'Belum ditentukan')
          WHEN NEW.status = 'missed' THEN
            'Otomatis ditutup saat reset operasional 00:00 WIB'
          ELSE NULL
        END,
        CASE WHEN NEW.status = 'missed'
          THEN 'Antrean belum diselesaikan sampai pergantian tanggal.'
          ELSE NULL
        END,
        auth.uid(), clock_timestamp()
      );
    END IF;

    IF OLD.status = 'seated' AND NEW.status = 'seated'
       AND OLD.table_label IS DISTINCT FROM NEW.table_label THEN
      INSERT INTO public.guest_status_history
        (workspace_id, guest_id, status, label, detail, changed_by, changed_at)
      VALUES (
        NEW.workspace_id, NEW.id, NEW.status, 'Pindah Meja',
        'Meja ' || COALESCE(NULLIF(btrim(OLD.table_label), ''), '—')
          || ' → Meja ' || COALESCE(NULLIF(btrim(NEW.table_label), ''), '—'),
        auth.uid(), clock_timestamp()
      );
    END IF;

    IF OLD.ticket IS DISTINCT FROM NEW.ticket THEN
      v_changes := array_append(v_changes, format('Nomor antrean: %s → %s', OLD.ticket, NEW.ticket));
    END IF;
    IF OLD.service_date IS DISTINCT FROM NEW.service_date THEN
      v_changes := array_append(v_changes, format('Tanggal layanan: %s → %s', OLD.service_date, NEW.service_date));
    END IF;
    IF OLD.guest_name IS DISTINCT FROM NEW.guest_name THEN
      v_changes := array_append(v_changes, format('Nama: %s → %s', OLD.guest_name, NEW.guest_name));
    END IF;
    IF OLD.pack IS DISTINCT FROM NEW.pack THEN
      v_changes := array_append(v_changes, format('Jumlah pack: %s → %s', OLD.pack, NEW.pack));
    END IF;
    IF OLD.phone IS DISTINCT FROM NEW.phone THEN
      v_changes := array_append(v_changes,
        format('WhatsApp: %s → %s', COALESCE(OLD.phone, '(kosong)'), COALESCE(NEW.phone, '(kosong)')));
    END IF;
    IF OLD.smoking IS DISTINCT FROM NEW.smoking THEN
      v_changes := array_append(v_changes,
        'Area merokok: '
        || CASE OLD.smoking WHEN true THEN 'Smoking' WHEN false THEN 'Non Smoking' ELSE 'Belum diisi' END
        || ' → '
        || CASE NEW.smoking WHEN true THEN 'Smoking' WHEN false THEN 'Non Smoking' ELSE 'Belum diisi' END);
    END IF;
    IF OLD.reservation_id IS DISTINCT FROM NEW.reservation_id THEN
      v_changes := array_append(v_changes, 'Tautan reservasi diperbarui');
    END IF;

    IF cardinality(v_changes) > 0 OR v_reason IS NOT NULL THEN
      INSERT INTO public.guest_status_history
        (workspace_id, guest_id, status, label, detail, reason, changed_by, changed_at)
      VALUES
        (NEW.workspace_id, NEW.id, NEW.status, 'Koreksi Data',
         CASE WHEN cardinality(v_changes) > 0
           THEN array_to_string(v_changes, '; ')
           ELSE 'Data dikonfirmasi tanpa perubahan nilai.'
         END,
         v_reason, auth.uid(), clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."log_guest_status_change"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."log_guest_status_change"() IS 'Internal AFTER trigger. Writes registration, status, seating, table-move, and guest-correction history from row changes.';



CREATE OR REPLACE FUNCTION "public"."log_reservation_edit"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare old_data jsonb; new_data jsonb;
begin
 old_data:=jsonb_build_object('guest_name',old.guest_name,'pack',old.pack,'reservation_date',old.reservation_date,'reservation_time',old.reservation_time,'phone',old.phone,'smoking',old.smoking,'note',old.note);
 new_data:=jsonb_build_object('guest_name',new.guest_name,'pack',new.pack,'reservation_date',new.reservation_date,'reservation_time',new.reservation_time,'phone',new.phone,'smoking',new.smoking,'note',new.note);
 if old_data is distinct from new_data then
  insert into public.reservation_edit_history(workspace_id,reservation_id,before_data,after_data,edited_by,edited_at)
  values(new.workspace_id,new.id,old_data,new_data,auth.uid(),clock_timestamp());
 end if;
 return new;
end;
$$;


ALTER FUNCTION "public"."log_reservation_edit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_reservation_status_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'INSERT' then
    insert into public.reservation_status_history(workspace_id,reservation_id,status,label,changed_by)
    values (new.workspace_id,new.id,new.status,'Reservasi dibuat',auth.uid());
  elsif old.status is distinct from new.status then
    insert into public.reservation_status_history(workspace_id,reservation_id,status,label,changed_by)
    values (
      new.workspace_id,new.id,new.status,
      case new.status
        when 'confirmed' then 'Dikonfirmasi'
        when 'arrived' then 'Tiba'
        when 'seated' then 'Duduk'
        when 'cancelled' then 'Dibatalkan'
        when 'no_show' then 'Tidak hadir'
        else 'Menunggu konfirmasi'
      end,
      auth.uid()
    );
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."log_reservation_status_change"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."log_reservation_status_change"() IS 'Internal AFTER trigger. Runs as owner with an empty search_path so authenticated users cannot insert fabricated history rows directly.';



CREATE OR REPLACE FUNCTION "public"."next_guest_ticket"("p_workspace_id" "uuid", "p_service_date" "date") RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  next_no integer;
begin
  if not public.has_workspace_role(p_workspace_id, array['service']) then
    raise exception 'Akses workspace ditolak';
  end if;

  insert into public.guest_counters(workspace_id, service_date, last_number)
  values (p_workspace_id, p_service_date, 1)
  on conflict (workspace_id, service_date)
  do update set last_number = public.guest_counters.last_number + 1
  returning last_number into next_no;

  return 'WL-' || lpad(next_no::text, 3, '0');
end;
$$;


ALTER FUNCTION "public"."next_guest_ticket"("p_workspace_id" "uuid", "p_service_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."next_reservation_code"("p_workspace_id" "uuid", "p_service_date" "date") RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  next_no integer;
begin
  if not public.has_workspace_role(p_workspace_id, array['service']) then
    raise exception 'Akses workspace ditolak';
  end if;

  insert into public.reservation_counters(workspace_id, service_date, last_number)
  values (p_workspace_id, p_service_date, 1)
  on conflict (workspace_id, service_date)
  do update set last_number = public.reservation_counters.last_number + 1
  returning last_number into next_no;

  return 'RSV-' || lpad(next_no::text, 3, '0');
end;
$$;


ALTER FUNCTION "public"."next_reservation_code"("p_workspace_id" "uuid", "p_service_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_base_conversion_delete"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if old.is_base_unit then
    raise exception 'The base unit conversion cannot be deleted.';
  end if;
  return old;
end;
$$;


ALTER FUNCTION "public"."prevent_base_conversion_delete"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_workspace_id" "uuid" DEFAULT NULL::"uuid") RETURNS "uuid"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select public.register_user_monitoring_session(
    p_device_type,
    p_browser,
    p_operating_system,
    gen_random_uuid(),
    p_workspace_id
  );
$$;


ALTER FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_device_id" "uuid", "p_workspace_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_user_id uuid := auth.uid();
  v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_email text;
  v_display_name text;
  v_role text;
  v_workspace_id uuid := p_workspace_id;
  v_workspace_name text;
  v_session_id uuid;
  v_is_new boolean := false;
begin
  if v_user_id is null or v_auth_session_id is null then
    raise exception 'Authenticated session is required';
  end if;

  if p_device_id is null
    or p_device_type not in ('mobile','tablet','desktop')
    or length(coalesce(p_browser,'')) = 0
    or length(coalesce(p_operating_system,'')) = 0
    or length(p_browser) > 80
    or length(p_operating_system) > 80 then
    raise exception 'Invalid device information';
  end if;

  select p.display_name, p.role, u.email
    into v_display_name, v_role, v_email
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.id = v_user_id;

  if not found or v_role not in ('developer','admin','service') then
    raise exception 'Profile access is not available';
  end if;

  if v_workspace_id is not null then
    select w.name into v_workspace_name
    from public.workspaces w
    where w.id = v_workspace_id
      and (
        v_role = 'developer'
        or exists (
          select 1 from public.workspace_memberships m
          where m.workspace_id = w.id and m.user_id = v_user_id
        )
      );
    if not found then
      raise exception 'Workspace access is not available';
    end if;
  elsif v_role <> 'developer' then
    select w.id, w.name into v_workspace_id, v_workspace_name
    from public.workspace_memberships m
    join public.workspaces w on w.id = m.workspace_id
    where m.user_id = v_user_id
    order by m.created_at
    limit 1;
  end if;

  insert into public.user_monitoring_sessions (
    auth_session_id, device_id, user_id, user_email, display_name, role,
    workspace_id, workspace_name, device_type, browser, operating_system,
    status, logged_in_at, last_seen_at, last_active_at, ended_at
  ) values (
    v_auth_session_id, p_device_id, v_user_id, v_email,
    coalesce(nullif(v_display_name,''), v_email), v_role,
    v_workspace_id, v_workspace_name, p_device_type, p_browser, p_operating_system,
    'online', now(), now(), now(), null
  )
  on conflict (auth_session_id) do update set
    device_id = excluded.device_id,
    user_id = excluded.user_id,
    user_email = excluded.user_email,
    display_name = excluded.display_name,
    role = excluded.role,
    workspace_id = excluded.workspace_id,
    workspace_name = excluded.workspace_name,
    device_type = excluded.device_type,
    browser = excluded.browser,
    operating_system = excluded.operating_system,
    status = 'online',
    last_seen_at = now(),
    last_active_at = now(),
    ended_at = null
  returning id, (xmax = 0) into v_session_id, v_is_new;

  if v_is_new then
    insert into public.user_monitoring_activity (
      event_type, user_id, actor_email, actor_name, actor_role,
      auth_session_id, workspace_id, workspace_name, source
    ) values (
      'login_success', v_user_id, v_email,
      coalesce(nullif(v_display_name,''), v_email), v_role,
      v_auth_session_id, v_workspace_id, v_workspace_name, 'password'
    );
  end if;

  return v_session_id;
end;
$$;


ALTER FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_device_id" "uuid", "p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."seat_guest_reservation"("p_reservation_id" "uuid", "p_table_label" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  v_reservation public.reservations%ROWTYPE;
  v_guest public.guests%ROWTYPE;
  v_guest_count integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_service_date date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_table_label text := pg_catalog.btrim(COALESCE(p_table_label, ''));
  v_ticket text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Sesi akun tidak valid.';
  END IF;

  IF p_reservation_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Reservasi tidak valid.';
  END IF;

  IF v_table_label = '' OR pg_catalog.length(v_table_label) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Nomor atau nama meja wajib diisi (maksimal 80 karakter).';
  END IF;

  -- RLS limits this lookup to reservations available to the current user.
  SELECT r.*
  INTO v_reservation
  FROM public.reservations AS r
  WHERE r.id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Reservasi tidak ditemukan atau akses ditolak.';
  END IF;

  IF NOT public.has_workspace_role(v_reservation.workspace_id, ARRAY['service']::text[]) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akses Guest Operations ditolak.';
  END IF;

  IF v_reservation.reservation_date <> v_service_date THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tamu hanya bisa didudukkan pada tanggal reservasinya.';
  END IF;

  SELECT pg_catalog.count(*)
  INTO v_guest_count
  FROM public.guests AS g
  WHERE g.workspace_id = v_reservation.workspace_id
    AND g.reservation_id = v_reservation.id;

  IF v_guest_count > 1 THEN
    RAISE EXCEPTION USING
      ERRCODE = '23505',
      MESSAGE = 'Reservasi ini sudah memiliki beberapa data tamu lama. Tidak ada data yang diubah; hubungi Global Developer.';
  END IF;

  IF v_guest_count = 1 THEN
    SELECT g.*
    INTO v_guest
    FROM public.guests AS g
    WHERE g.workspace_id = v_reservation.workspace_id
      AND g.reservation_id = v_reservation.id
    ORDER BY g.created_at ASC, g.id ASC
    LIMIT 1;

    IF v_reservation.status <> 'seated' THEN
      RAISE EXCEPTION USING
        ERRCODE = '23505',
        MESSAGE = 'Data tamu untuk reservasi ini sudah ada, tetapi status reservasi belum duduk. Perlu pemeriksaan.';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'created', false,
      'guest', pg_catalog.to_jsonb(v_guest),
      'reservation', pg_catalog.to_jsonb(v_reservation)
    );
  END IF;

  IF v_reservation.status <> 'pending' THEN
    IF v_reservation.status = 'seated' THEN
      RAISE EXCEPTION USING
        ERRCODE = '23505',
        MESSAGE = 'Reservasi sudah berstatus duduk, tetapi data tamunya tidak ditemukan. Perlu pemeriksaan.';
    END IF;
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'Hanya reservasi berstatus menunggu yang dapat didudukkan.';
  END IF;

  -- The counter increment, guest insert, status update, and history triggers
  -- are part of this same transaction and roll back together on any failure.
  v_ticket := public.next_guest_ticket(v_reservation.workspace_id, v_service_date);

  INSERT INTO public.guests (
    workspace_id,
    reservation_id,
    ticket,
    service_date,
    guest_name,
    pack,
    phone,
    smoking,
    status,
    created_by,
    created_at,
    seated_at,
    resolved_at,
    table_label
  )
  VALUES (
    v_reservation.workspace_id,
    v_reservation.id,
    v_ticket,
    v_service_date,
    v_reservation.guest_name,
    v_reservation.pack,
    v_reservation.phone,
    CASE pg_catalog.lower(COALESCE(v_reservation.smoking, ''))
      WHEN 'smoking' THEN true
      WHEN 'non smoking' THEN false
      ELSE NULL
    END,
    'seated',
    auth.uid(),
    v_now,
    v_now,
    v_now,
    v_table_label
  )
  RETURNING *
  INTO v_guest;

  UPDATE public.reservations
  SET status = 'seated',
      table_label = v_table_label,
      updated_at = v_now
  WHERE id = v_reservation.id
    AND workspace_id = v_reservation.workspace_id
  RETURNING *
  INTO v_reservation;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Reservasi berubah saat proses dudukkan. Coba muat ulang.';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'created', true,
    'guest', pg_catalog.to_jsonb(v_guest),
    'reservation', pg_catalog.to_jsonb(v_reservation)
  );
END;
$$;


ALTER FUNCTION "public"."seat_guest_reservation"("p_reservation_id" "uuid", "p_table_label" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."seat_guest_reservation"("p_reservation_id" "uuid", "p_table_label" "text") IS 'Atomically seats a pending Guest Operations reservation and returns the created guest; retries return the already-linked guest without creating another row.';



CREATE OR REPLACE FUNCTION "public"."stock_opname_configure"("division" "uuid", "enabled" boolean) RETURNS "void"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select private.so_configure(division,enabled); $$;


ALTER FUNCTION "public"."stock_opname_configure"("division" "uuid", "enabled" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_opname_dashboard_read"("division" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$ select private.so_dashboard_view(division); $$;


ALTER FUNCTION "public"."stock_opname_dashboard_read"("division" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_opname_read"("division" "uuid") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select private.so_view(division); $$;


ALTER FUNCTION "public"."stock_opname_read"("division" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_opname_reset_opening"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select private.so_reset_opening(division,expected_revision,request,action,input); $$;


ALTER FUNCTION "public"."stock_opname_reset_opening"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_opname_target_catalog"("origin" "uuid", "destination" "uuid") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select private.so_target_catalog(origin,destination); $$;


ALTER FUNCTION "public"."stock_opname_target_catalog"("origin" "uuid", "destination" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_opname_write"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select private.so_mutate(division,expected_revision,request,action,input); $$;


ALTER FUNCTION "public"."stock_opname_write"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."touch_user_monitoring_session"() RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_updated integer;
begin
  if auth.uid() is null or v_auth_session_id is null then
    return false;
  end if;

  update public.user_monitoring_sessions
  set last_seen_at = now(), last_active_at = now()
  where auth_session_id = v_auth_session_id
    and user_id = auth.uid()
    and status = 'online';

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;


ALTER FUNCTION "public"."touch_user_monitoring_session"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_item_price_snapshots"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_factor numeric(18,6);
begin
  if new.reference_price is null then
    new.reference_price_unit_id := null;
    new.reference_unit_factor_snapshot := null;
  else
    if new.reference_price_unit_id is null then
      raise exception 'Reference price requires a registered price unit.';
    end if;
    select c.factor_to_base into v_factor
    from public.item_unit_conversions c
    where c.item_id = new.id and c.unit_id = new.reference_price_unit_id;
    if not found then
      raise exception 'Reference price unit has no registered conversion for this item.';
    end if;
    new.reference_unit_factor_snapshot := v_factor;
  end if;

  if new.last_purchase_price is null then
    new.last_purchase_unit_id := null;
    new.last_purchase_unit_factor_snapshot := null;
  else
    if new.last_purchase_unit_id is null then
      raise exception 'Last purchase price requires a registered purchase unit.';
    end if;
    select c.factor_to_base into v_factor
    from public.item_unit_conversions c
    where c.item_id = new.id and c.unit_id = new.last_purchase_unit_id;
    if not found then
      raise exception 'Last purchase unit has no registered conversion for this item.';
    end if;
    new.last_purchase_unit_factor_snapshot := v_factor;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_item_price_snapshots"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_item_unit_conversion"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_base_unit_id uuid;
  v_base_dimension text;
  v_conversion_dimension text;
begin
  select i.base_unit_id, bu.dimension
    into v_base_unit_id, v_base_dimension
  from public.items i
  join public.units bu on bu.id = i.base_unit_id
  where i.id = new.item_id;

  if v_base_unit_id is null then
    raise exception 'Item not found for unit conversion.';
  end if;

  select u.dimension
    into v_conversion_dimension
  from public.units u
  where u.id = new.unit_id;

  if v_conversion_dimension is distinct from v_base_dimension then
    raise exception 'Unit conversion must use the same measurement dimension as the item base unit.';
  end if;

  if new.is_base_unit and (
    new.unit_id <> v_base_unit_id or new.factor_to_base <> 1
  ) then
    raise exception 'Base unit conversion must match the item base unit with factor 1.';
  end if;

  if not new.is_base_unit and new.unit_id = v_base_unit_id then
    raise exception 'The item base unit must be marked as the base conversion.';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_item_unit_conversion"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_menu_recipe_line"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_child_yield_unit uuid;
begin
  if new.component_type = 'item' then
    if not exists (
      select 1 from public.item_unit_conversions c
      where c.item_id = new.item_id and c.unit_id = new.unit_id
    ) then
      raise exception 'Menu item component must use a unit registered in that item conversions.';
    end if;
  else
    select r.yield_unit_id into v_child_yield_unit
    from public.wip_recipes r
    where r.id = new.wip_recipe_id;

    if not found then
      raise exception 'Referenced WIP recipe does not exist.';
    end if;

    if new.unit_id <> v_child_yield_unit then
      raise exception 'Menu WIP component quantity must use the output unit of the referenced WIP recipe.';
    end if;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_menu_recipe_line"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_wip_recipe_line"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_child_yield_unit uuid;
  v_cycle_found boolean;
  v_old_line_id uuid;
begin
  if new.component_type = 'item' then
    if not exists (
      select 1 from public.item_unit_conversions c
      where c.item_id = new.item_id and c.unit_id = new.unit_id
    ) then
      raise exception 'Recipe item component must use a unit registered in that item conversions.';
    end if;
  else
    select r.yield_unit_id into v_child_yield_unit
    from public.wip_recipes r
    where r.id = new.component_wip_id;

    if not found then
      raise exception 'Referenced WIP recipe does not exist.';
    end if;

    if new.unit_id <> v_child_yield_unit then
      raise exception 'WIP component quantity must use the output unit of the referenced WIP recipe.';
    end if;

    v_old_line_id := case when tg_op = 'UPDATE' then old.id else null end;

    with recursive dependencies(id) as (
      select new.component_wip_id
      union
      select l.component_wip_id
      from public.wip_recipe_lines l
      join dependencies d on d.id = l.wip_recipe_id
      where l.component_type = 'wip'
        and l.component_wip_id is not null
        and l.id is distinct from v_old_line_id
    )
    select exists (
      select 1 from dependencies where id = new.wip_recipe_id
    ) into v_cycle_found;

    if v_cycle_found then
      raise exception 'Circular WIP recipe dependency is not allowed.';
    end if;
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_wip_recipe_line"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_batch_create"("p_workspace_id" "uuid", "p_category_id" "uuid", "p_template_version_id" "uuid", "p_quantity" integer, "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  category public.voucher_categories;
  batch public.voucher_batches;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan wajib diisi.';
  END IF;
  -- A double tap or retry with the same key returns the batch made the first time.
  INSERT INTO public.voucher_batches (workspace_id, category_id, template_version_id, quantity, valid_from, valid_until, idempotency_key, created_by)
  VALUES (p_workspace_id, p_category_id, p_template_version_id, p_quantity, p_valid_from, p_valid_until, p_request_id, auth.uid())
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING * INTO batch;
  IF batch.id IS NULL THEN
    SELECT * INTO batch FROM public.voucher_batches WHERE idempotency_key = p_request_id AND created_by = auth.uid();
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan sudah dipakai.';
    END IF;
    RETURN jsonb_build_object('batch_id', batch.id, 'created', false, 'quantity', batch.quantity);
  END IF;
  SELECT * INTO category FROM public.voucher_categories WHERE id = p_category_id AND workspace_id = p_workspace_id;
  IF NOT FOUND OR NOT category.is_active THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kategori tidak aktif atau bukan milik outlet ini.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.voucher_template_versions AS v JOIN public.voucher_templates AS t ON t.id = v.template_id
                 WHERE v.id = p_template_version_id AND t.workspace_id = p_workspace_id AND t.is_active) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Template tidak aktif atau bukan milik outlet ini.';
  END IF;
  PERFORM private.voucher_issue(batch, category.prefix);
  RETURN jsonb_build_object('batch_id', batch.id, 'created', true, 'quantity', batch.quantity);
END
$$;


ALTER FUNCTION "public"."voucher_batch_create"("p_workspace_id" "uuid", "p_category_id" "uuid", "p_template_version_id" "uuid", "p_quantity" integer, "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_batches_list"("p_workspace_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', b.id, 'category_id', b.category_id, 'category', c.name, 'quantity', b.quantity,
      'valid_from', b.valid_from, 'valid_until', b.valid_until, 'template_version_id', b.template_version_id,
      'created_at', b.created_at, 'cancelled_at', b.cancelled_at, 'cancel_reason', b.cancel_reason,
      'counts', (SELECT jsonb_object_agg(s, n) FROM (
        SELECT private.voucher_display_status(v) AS s, count(*) AS n FROM public.vouchers AS v WHERE v.batch_id = b.id GROUP BY 1) AS x))
      ORDER BY b.created_at DESC)
    FROM public.voucher_batches AS b JOIN public.voucher_categories AS c ON c.id = b.category_id
    WHERE b.workspace_id = p_workspace_id), '[]');
END
$$;


ALTER FUNCTION "public"."voucher_batches_list"("p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_bind"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_reservation_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  reservation public.reservations;
  v public.vouchers;
  v_id uuid;
  reason text;
  response jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh memasang voucher di outlet ini.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'bind');
  IF previous IS NOT NULL THEN
    RETURN previous;
  END IF;
  IF NOT private.voucher_take_rate() THEN
    DELETE FROM public.voucher_requests WHERE request_id = p_request_id;
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;

  -- Lock the reservation so a cancel landing now waits for this bind (and then releases it).
  SELECT * INTO reservation FROM public.reservations WHERE id = p_reservation_id AND workspace_id = p_workspace_id FOR UPDATE;
  IF NOT FOUND OR reservation.status NOT IN ('pending', 'confirmed')
     OR btrim(reservation.guest_name) = '' OR NOT private.voucher_valid_phone(reservation.phone) THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'RESERVATION_INVALID'));
  END IF;

  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    PERFORM private.voucher_event(p_workspace_id, NULL, 'bind_rejected', 'UNKNOWN', NULL, p_reservation_id, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'UNKNOWN'));
  END IF;
  IF v.status = 'bound' AND v.bound_reservation_id = p_reservation_id THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v)));
  END IF;
  IF EXISTS (SELECT 1 FROM public.vouchers WHERE bound_reservation_id = p_reservation_id AND status = 'bound') THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bind_rejected', 'RESERVATION_HAS_VOUCHER', NULL, p_reservation_id, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'RESERVATION_HAS_VOUCHER'));
  END IF;

  v_id := v.id;
  UPDATE public.vouchers
  SET status = 'bound', bound_reservation_id = p_reservation_id, bound_at = clock_timestamp()
  WHERE id = v.id AND workspace_id = p_workspace_id AND status = 'active'
    AND now() >= valid_from AND now() < valid_until
  RETURNING * INTO v;

  IF FOUND THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bound', 'OK', NULL, p_reservation_id, p_device_id, NULL);
    response := jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v));
  ELSE
    SELECT * INTO v FROM public.vouchers WHERE id = v_id;
    reason := coalesce(private.voucher_block_reason(v, p_workspace_id), 'UNKNOWN');
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bind_rejected', reason, NULL, p_reservation_id, p_device_id, NULL);
    response := jsonb_build_object('result', reason);
    IF reason <> 'OTHER_OUTLET' THEN
      response := response || jsonb_build_object('voucher', private.voucher_public_view(v));
    END IF;
  END IF;
  RETURN private.voucher_finish(p_request_id, response);
END
$$;


ALTER FUNCTION "public"."voucher_bind"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_reservation_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_categories_list"("p_workspace_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF public.is_current_user_developer() THEN
    RETURN coalesce((SELECT jsonb_agg(to_jsonb(c) - 'created_by' ORDER BY c.is_active DESC, c.name)
                     FROM public.voucher_categories AS c WHERE c.workspace_id = p_workspace_id), '[]');
  END IF;
  IF NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akses voucher ditolak.';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('prefix', c.prefix, 'name', c.name, 'is_default_manual', c.is_default_manual) ORDER BY c.name)
                   FROM public.voucher_categories AS c WHERE c.workspace_id = p_workspace_id AND c.is_active), '[]');
END
$$;


ALTER FUNCTION "public"."voucher_categories_list"("p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_category_save"("p_workspace_id" "uuid", "p_id" "uuid", "p_name" "text", "p_prefix" "text", "p_is_active" boolean, "p_is_default_manual" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_row public.voucher_categories;
  v_prefix text := upper(btrim(coalesce(p_prefix, '')));
  v_active boolean := coalesce(p_is_active, true);
  v_default boolean := coalesce(p_is_default_manual, false) AND coalesce(p_is_active, true);
BEGIN
  PERFORM private.voucher_require_developer();
  IF v_default THEN
    UPDATE public.voucher_categories SET is_default_manual = false, updated_at = now()
    WHERE workspace_id = p_workspace_id AND is_default_manual AND id IS DISTINCT FROM p_id;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.voucher_categories (workspace_id, name, prefix, is_active, is_default_manual, created_by)
    VALUES (p_workspace_id, btrim(p_name), v_prefix, v_active, v_default, auth.uid())
    RETURNING * INTO v_row;
  ELSE
    SELECT * INTO v_row FROM public.voucher_categories WHERE id = p_id AND workspace_id = p_workspace_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kategori tidak ditemukan di outlet ini.';
    END IF;
    IF v_row.prefix <> v_prefix AND EXISTS (SELECT 1 FROM public.vouchers WHERE category_id = p_id) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Awalan kode terkunci karena kategori ini sudah punya voucher.';
    END IF;
    UPDATE public.voucher_categories AS c
    SET name = btrim(p_name), prefix = v_prefix, is_active = v_active, is_default_manual = v_default, updated_at = now()
    WHERE c.id = p_id
    RETURNING * INTO v_row;
  END IF;
  RETURN to_jsonb(v_row) - 'created_by';
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Awalan kode sudah dipakai kategori lain di outlet ini.';
END
$$;


ALTER FUNCTION "public"."voucher_category_save"("p_workspace_id" "uuid", "p_id" "uuid", "p_name" "text", "p_prefix" "text", "p_is_active" boolean, "p_is_default_manual" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_detail"("p_voucher_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  SELECT * INTO v FROM public.vouchers WHERE id = p_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Voucher tidak ditemukan.';
  END IF;
  RETURN jsonb_build_object(
    'id', v.id, 'workspace_id', v.workspace_id, 'batch_id', v.batch_id, 'category_id', v.category_id,
    'short_code', private.voucher_decrypt(v.short_code_ciphertext),
    'status', private.voucher_display_status(v),
    'valid_from', v.valid_from, 'valid_until', v.valid_until,
    'bound_reservation_id', v.bound_reservation_id, 'redeemed_guest_id', v.redeemed_guest_id, 'redeemed_at', v.redeemed_at,
    'voided_at', v.voided_at, 'void_reason', v.void_reason,
    'view', private.voucher_public_view(v),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'type', e.event_type, 'result', e.result_code, 'at', e.occurred_at, 'device_id', e.device_id,
        'actor', coalesce(p.display_name, p.role), 'metadata', e.metadata,
        'guest', CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('id', g.id, 'name', g.guest_name, 'ticket', g.ticket, 'table', g.table_label) END,
        'reservation', CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id', r.id, 'code', r.code, 'name', r.guest_name, 'status', r.status) END)
        ORDER BY e.occurred_at)
      FROM public.voucher_events AS e
      LEFT JOIN public.profiles AS p ON p.id = e.actor_id
      LEFT JOIN public.guests AS g ON g.id = e.guest_id
      LEFT JOIN public.reservations AS r ON r.id = e.reservation_id
      WHERE e.voucher_id = v.id), '[]'));
END
$$;


ALTER FUNCTION "public"."voucher_detail"("p_voucher_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_for_guest"("p_workspace_id" "uuid", "p_guest_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akses voucher ditolak.';
  END IF;
  RETURN (
    SELECT jsonb_build_object('code_hint', c.prefix || '-····' || v.short_code_tail, 'category', c.name, 'redeemed_at', r.redeemed_at)
    FROM public.voucher_redemptions AS r
    JOIN public.vouchers AS v ON v.id = r.voucher_id
    JOIN public.voucher_categories AS c ON c.id = v.category_id
    WHERE r.guest_id = p_guest_id AND r.workspace_id = p_workspace_id AND r.undone_at IS NULL);
END
$$;


ALTER FUNCTION "public"."voucher_for_guest"("p_workspace_id" "uuid", "p_guest_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_list"("p_workspace_id" "uuid", "p_status" "text" DEFAULT NULL::"text", "p_category_id" "uuid" DEFAULT NULL::"uuid", "p_batch_id" "uuid" DEFAULT NULL::"uuid", "p_limit" integer DEFAULT 100, "p_offset" integer DEFAULT 0) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM public.vouchers AS v
              WHERE v.workspace_id = p_workspace_id
                AND (p_category_id IS NULL OR v.category_id = p_category_id)
                AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
                AND (p_status IS NULL OR private.voucher_display_status(v) = p_status)),
    'rows', coalesce((
      SELECT jsonb_agg(r ORDER BY r->>'created_at' DESC) FROM (
        SELECT jsonb_build_object(
          'id', v.id, 'batch_id', v.batch_id, 'category_id', v.category_id, 'category', c.name,
          'code_hint', c.prefix || '-····' || v.short_code_tail,
          'status', private.voucher_display_status(v),
          'valid_from', v.valid_from, 'valid_until', v.valid_until,
          'used_at', v.redeemed_at, 'created_at', v.created_at) AS r
        FROM public.vouchers AS v JOIN public.voucher_categories AS c ON c.id = v.category_id
        WHERE v.workspace_id = p_workspace_id
          AND (p_category_id IS NULL OR v.category_id = p_category_id)
          AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
          AND (p_status IS NULL OR private.voucher_display_status(v) = p_status)
        ORDER BY v.created_at DESC, v.id
        LIMIT least(greatest(coalesce(p_limit, 100), 1), 500) OFFSET greatest(coalesce(p_offset, 0), 0)
      ) AS page), '[]'));
END
$$;


ALTER FUNCTION "public"."voucher_list"("p_workspace_id" "uuid", "p_status" "text", "p_category_id" "uuid", "p_batch_id" "uuid", "p_limit" integer, "p_offset" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_preview"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v public.vouchers;
  reason text;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh memindai voucher di outlet ini.';
  END IF;
  IF NOT private.voucher_take_rate() THEN
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;
  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    RETURN jsonb_build_object('result', 'UNKNOWN');
  END IF;
  reason := private.voucher_block_reason(v, p_workspace_id);
  -- Another outlet's voucher reveals nothing about it beyond the verdict.
  IF reason = 'OTHER_OUTLET' THEN
    RETURN jsonb_build_object('result', reason);
  END IF;
  RETURN jsonb_build_object('result', coalesce(reason, 'OK'), 'voucher', private.voucher_public_view(v));
END
$$;


ALTER FUNCTION "public"."voucher_preview"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_redeem"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_guest_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  guest public.guests;
  v public.vouchers;
  v_id uuid;
  reason text;
  response jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh menukar voucher di outlet ini.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'redeem');
  IF previous IS NOT NULL THEN
    RETURN previous;
  END IF;
  IF NOT private.voucher_take_rate() THEN
    -- Not stored: a later retry with the same key may go through once the minute passes.
    DELETE FROM public.voucher_requests WHERE request_id = p_request_id;
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;

  SELECT * INTO guest FROM public.guests WHERE id = p_guest_id AND workspace_id = p_workspace_id;
  IF NOT FOUND OR btrim(guest.guest_name) = '' OR NOT private.voucher_valid_phone(guest.phone) THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'GUEST_INVALID'));
  END IF;

  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    PERFORM private.voucher_event(p_workspace_id, NULL, 'redeem_rejected', 'UNKNOWN', p_guest_id, NULL, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'UNKNOWN'));
  END IF;
  IF EXISTS (SELECT 1 FROM public.voucher_redemptions WHERE guest_id = p_guest_id AND undone_at IS NULL) THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeem_rejected', 'GUEST_HAS_VOUCHER', p_guest_id, NULL, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'GUEST_HAS_VOUCHER'));
  END IF;

  v_id := v.id;
  -- Layer 2: one atomic conditional update. Two phones racing on one code serialize on the row lock.
  UPDATE public.vouchers
  SET status = 'redeemed', redeemed_guest_id = p_guest_id, redeemed_at = clock_timestamp(), redeemed_by = auth.uid()
  WHERE id = v.id AND workspace_id = p_workspace_id AND status = 'active'
    AND now() >= valid_from AND now() < valid_until
  RETURNING * INTO v;

  IF FOUND THEN
    INSERT INTO public.voucher_redemptions (voucher_id, workspace_id, guest_id, redeemed_at, redeemed_by, device_id)
    VALUES (v.id, v.workspace_id, p_guest_id, v.redeemed_at, auth.uid(), p_device_id);
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeemed', 'OK', p_guest_id, NULL, p_device_id, NULL);
    response := jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v));
  ELSE
    SELECT * INTO v FROM public.vouchers WHERE id = v_id;
    reason := coalesce(private.voucher_block_reason(v, p_workspace_id), 'UNKNOWN');
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeem_rejected', reason, p_guest_id, NULL, p_device_id, NULL);
    response := jsonb_build_object('result', reason);
    IF reason <> 'OTHER_OUTLET' THEN
      response := response || jsonb_build_object('voucher', private.voucher_public_view(v));
    END IF;
  END IF;
  RETURN private.voucher_finish(p_request_id, response);
END
$$;


ALTER FUNCTION "public"."voucher_redeem"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_guest_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_reveal"("p_voucher_ids" "uuid"[], "p_purpose" "text", "p_channel" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_out jsonb;
  v_n integer;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_purpose NOT IN ('print', 'download', 'share') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tujuan unduhan tidak dikenal.';
  END IF;
  IF coalesce(array_length(p_voucher_ids, 1), 0) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Pilih 1 sampai 500 voucher.';
  END IF;
  SELECT count(*), jsonb_agg(jsonb_build_object(
      'id', v.id, 'token', private.voucher_decrypt(v.token_ciphertext),
      'short_code', private.voucher_decrypt(v.short_code_ciphertext),
      'batch_id', v.batch_id, 'template_version_id', b.template_version_id,
      'valid_from', v.valid_from, 'valid_until', v.valid_until) ORDER BY v.created_at, v.id)
  INTO v_n, v_out
  FROM public.vouchers AS v JOIN public.voucher_batches AS b ON b.id = v.batch_id
  WHERE v.id = ANY (p_voucher_ids) AND v.status IN ('active', 'bound');
  INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, actor_id, metadata)
  SELECT v.workspace_id, v.id, v.batch_id, CASE WHEN p_purpose = 'share' THEN 'shared' ELSE 'downloaded' END, auth.uid(),
         jsonb_build_object('purpose', p_purpose, 'channel', p_channel, 'count', v_n)
  FROM public.vouchers AS v WHERE v.id = ANY (p_voucher_ids) AND v.status IN ('active', 'bound');
  RETURN coalesce(v_out, '[]');
END
$$;


ALTER FUNCTION "public"."voucher_reveal"("p_voucher_ids" "uuid"[], "p_purpose" "text", "p_channel" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_set_validity"("p_voucher_id" "uuid", "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_reason" "text", "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  v_before public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_valid_until <= p_valid_from THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tanggal berakhir harus setelah tanggal mulai.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'validity');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO v_before FROM public.vouchers WHERE id = p_voucher_id AND status IN ('active', 'bound') FOR UPDATE;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  UPDATE public.vouchers SET valid_from = p_valid_from, valid_until = p_valid_until WHERE id = p_voucher_id;
  PERFORM private.voucher_event(v_before.workspace_id, v_before.id, 'valid_period_changed', NULL, NULL, NULL, NULL,
    jsonb_build_object('from', jsonb_build_array(v_before.valid_from, v_before.valid_until),
                       'to', jsonb_build_array(p_valid_from, p_valid_until), 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;


ALTER FUNCTION "public"."voucher_set_validity"("p_voucher_id" "uuid", "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_reason" "text", "p_request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_template_delete"("p_workspace_id" "uuid", "p_template_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  IF NOT EXISTS (SELECT 1 FROM public.voucher_templates WHERE id = p_template_id AND workspace_id = p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan di outlet ini.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.voucher_template_versions AS v
             JOIN public.voucher_batches AS b ON b.template_version_id = v.id WHERE v.template_id = p_template_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Template sudah dipakai batch, hanya bisa dinonaktifkan.';
  END IF;
  DELETE FROM public.voucher_template_versions WHERE template_id = p_template_id;
  DELETE FROM public.voucher_templates WHERE id = p_template_id;
END
$$;


ALTER FUNCTION "public"."voucher_template_delete"("p_workspace_id" "uuid", "p_template_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_template_save"("p_workspace_id" "uuid", "p_template_id" "uuid", "p_name" "text", "p_image_path" "text", "p_image_width_px" integer, "p_image_height_px" integer, "p_print_width_cm" numeric, "p_print_height_cm" numeric, "p_qr_x_pct" numeric, "p_qr_y_pct" numeric, "p_qr_size_cm" numeric, "p_show_short_code" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_template public.voucher_templates;
  v_version public.voucher_template_versions;
BEGIN
  PERFORM private.voucher_require_developer();
  IF split_part(coalesce(p_image_path, ''), '/', 1) <> p_workspace_id::text THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gambar template harus berada di folder outlet ini.';
  END IF;
  IF p_template_id IS NULL THEN
    INSERT INTO public.voucher_templates (workspace_id, name, created_by)
    VALUES (p_workspace_id, btrim(p_name), auth.uid()) RETURNING * INTO v_template;
  ELSE
    UPDATE public.voucher_templates SET name = btrim(p_name)
    WHERE id = p_template_id AND workspace_id = p_workspace_id RETURNING * INTO v_template;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan di outlet ini.';
    END IF;
  END IF;
  INSERT INTO public.voucher_template_versions (template_id, version_no, image_path, image_width_px, image_height_px,
    print_width_cm, print_height_cm, qr_x_pct, qr_y_pct, qr_size_cm, show_short_code, created_by)
  SELECT v_template.id, coalesce(max(v.version_no), 0) + 1, p_image_path, p_image_width_px, p_image_height_px,
    p_print_width_cm, p_print_height_cm, p_qr_x_pct, p_qr_y_pct, coalesce(p_qr_size_cm, 2.5), coalesce(p_show_short_code, true), auth.uid()
  FROM public.voucher_template_versions AS v WHERE v.template_id = v_template.id
  RETURNING * INTO v_version;
  RETURN jsonb_build_object('template', to_jsonb(v_template) - 'created_by', 'version', to_jsonb(v_version) - 'created_by');
END
$$;


ALTER FUNCTION "public"."voucher_template_save"("p_workspace_id" "uuid", "p_template_id" "uuid", "p_name" "text", "p_image_path" "text", "p_image_width_px" integer, "p_image_height_px" integer, "p_print_width_cm" numeric, "p_print_height_cm" numeric, "p_qr_x_pct" numeric, "p_qr_y_pct" numeric, "p_qr_size_cm" numeric, "p_show_short_code" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_template_set_active"("p_template_id" "uuid", "p_is_active" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  UPDATE public.voucher_templates SET is_active = p_is_active WHERE id = p_template_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan.';
  END IF;
END
$$;


ALTER FUNCTION "public"."voucher_template_set_active"("p_template_id" "uuid", "p_is_active" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_template_version"("p_version_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN (SELECT to_jsonb(v) - 'created_by' FROM public.voucher_template_versions AS v WHERE v.id = p_version_id);
END
$$;


ALTER FUNCTION "public"."voucher_template_version"("p_version_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_templates_list"("p_workspace_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'is_active', t.is_active, 'created_at', t.created_at,
      'used', EXISTS (SELECT 1 FROM public.voucher_batches AS b JOIN public.voucher_template_versions AS x ON x.id = b.template_version_id WHERE x.template_id = t.id),
      'latest', (SELECT to_jsonb(v) - 'created_by' FROM public.voucher_template_versions AS v
                 WHERE v.template_id = t.id ORDER BY v.version_no DESC LIMIT 1))
      ORDER BY t.is_active DESC, t.created_at DESC)
    FROM public.voucher_templates AS t WHERE t.workspace_id = p_workspace_id), '[]');
END
$$;


ALTER FUNCTION "public"."voucher_templates_list"("p_workspace_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_undo_redeem"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan pemakaian wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'undo');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO v FROM public.vouchers WHERE id = p_voucher_id AND status = 'redeemed' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  UPDATE public.voucher_redemptions SET undone_at = clock_timestamp(), undone_by = auth.uid(), undo_reason = btrim(p_reason)
  WHERE voucher_id = v.id AND undone_at IS NULL;
  UPDATE public.vouchers SET status = 'active', redeemed_guest_id = NULL, redeemed_at = NULL, redeemed_by = NULL,
    bound_reservation_id = NULL, bound_at = NULL
  WHERE id = v.id;
  PERFORM private.voucher_event(v.workspace_id, v.id, 'undone', NULL, v.redeemed_guest_id, NULL, NULL, jsonb_build_object('reason', btrim(p_reason)));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;


ALTER FUNCTION "public"."voucher_undo_redeem"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_void"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'void');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  UPDATE public.vouchers SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
  WHERE id = p_voucher_id AND status IN ('active', 'bound')
  RETURNING * INTO v;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  PERFORM private.voucher_event(v.workspace_id, v.id, 'voided', NULL, NULL, v.bound_reservation_id, NULL, jsonb_build_object('reason', btrim(p_reason)));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;


ALTER FUNCTION "public"."voucher_void"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."voucher_void_batch"("p_batch_id" "uuid", "p_reason" "text", "p_request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  previous jsonb;
  batch public.voucher_batches;
  changed integer;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'void_batch');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO batch FROM public.voucher_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Batch tidak ditemukan.';
  END IF;
  WITH done AS (
    UPDATE public.vouchers SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
    WHERE batch_id = p_batch_id AND status IN ('active', 'bound')
    RETURNING id, workspace_id, bound_reservation_id
  ), logged AS (
    INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, reservation_id, actor_id, metadata)
    SELECT d.workspace_id, d.id, p_batch_id, 'voided', d.bound_reservation_id, auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'via', 'batch')
    FROM done AS d RETURNING 1
  )
  SELECT count(*) INTO changed FROM logged;
  IF batch.cancelled_at IS NULL THEN
    UPDATE public.voucher_batches SET cancelled_at = clock_timestamp(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason) WHERE id = p_batch_id;
  END IF;
  INSERT INTO public.voucher_events (workspace_id, batch_id, event_type, actor_id, metadata)
  VALUES (batch.workspace_id, p_batch_id, 'batch_voided', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'voided', changed));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK', 'voided', changed));
END
$$;


ALTER FUNCTION "public"."voucher_void_batch"("p_batch_id" "uuid", "p_reason" "text", "p_request_id" "uuid") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."divisions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL
);


ALTER TABLE "public"."divisions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."guest_counters" (
    "workspace_id" "uuid" NOT NULL,
    "service_date" "date" NOT NULL,
    "last_number" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "guest_counters_last_number_check" CHECK (("last_number" >= 0))
);


ALTER TABLE "public"."guest_counters" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."guest_status_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "guest_id" "uuid" NOT NULL,
    "status" "text" NOT NULL,
    "label" "text" NOT NULL,
    "detail" "text",
    "reason" "text",
    "changed_by" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "guest_status_history_status_check" CHECK (("status" = ANY (ARRAY['waiting'::"text", 'called'::"text", 'seated'::"text", 'done'::"text", 'missed'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."guest_status_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."guests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    "reservation_id" "uuid",
    "ticket" "text" NOT NULL,
    "service_date" "date" DEFAULT ("timezone"('Asia/Jakarta'::"text", "now"()))::"date" NOT NULL,
    "guest_name" "text" NOT NULL,
    "pack" integer NOT NULL,
    "phone" "text",
    "status" "text" DEFAULT 'waiting'::"text" NOT NULL,
    "created_by" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "seated_at" timestamp with time zone,
    "resolved_at" timestamp with time zone,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "table_label" "text",
    "smoking" boolean,
    CONSTRAINT "guests_guest_name_check" CHECK ((("length"(TRIM(BOTH FROM "guest_name")) >= 1) AND ("length"(TRIM(BOTH FROM "guest_name")) <= 70))),
    CONSTRAINT "guests_pack_check" CHECK ((("pack" >= 1) AND ("pack" <= 100))),
    CONSTRAINT "guests_status_check" CHECK (("status" = ANY (ARRAY['waiting'::"text", 'called'::"text", 'seated'::"text", 'done'::"text", 'missed'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."guests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."item_unit_conversions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "item_id" "uuid" NOT NULL,
    "unit_id" "uuid" NOT NULL,
    "factor_to_base" numeric(18,6) NOT NULL,
    "is_base_unit" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "item_unit_conversions_factor_to_base_check" CHECK (("factor_to_base" > (0)::numeric))
);


ALTER TABLE "public"."item_unit_conversions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "code" "text" NOT NULL,
    "name" "text" NOT NULL,
    "division_id" "uuid" NOT NULL,
    "item_type" "text" NOT NULL,
    "base_unit_id" "uuid" NOT NULL,
    "is_supply" boolean DEFAULT false NOT NULL,
    "reference_price" numeric(18,4),
    "reference_price_unit_id" "uuid",
    "reference_unit_factor_snapshot" numeric(18,6),
    "last_purchase_price" numeric(18,4),
    "last_purchase_unit_id" "uuid",
    "last_purchase_unit_factor_snapshot" numeric(18,6),
    "base_unit_price" numeric(18,6) GENERATED ALWAYS AS (
CASE
    WHEN (("last_purchase_price" IS NOT NULL) AND ("last_purchase_unit_factor_snapshot" IS NOT NULL)) THEN ("last_purchase_price" / "last_purchase_unit_factor_snapshot")
    WHEN (("reference_price" IS NOT NULL) AND ("reference_unit_factor_snapshot" IS NOT NULL)) THEN ("reference_price" / "reference_unit_factor_snapshot")
    ELSE NULL::numeric
END) STORED,
    "base_unit_price_source" "text" GENERATED ALWAYS AS (
CASE
    WHEN (("last_purchase_price" IS NOT NULL) AND ("last_purchase_unit_factor_snapshot" IS NOT NULL)) THEN 'last_purchase'::"text"
    WHEN (("reference_price" IS NOT NULL) AND ("reference_unit_factor_snapshot" IS NOT NULL)) THEN 'reference_estimate'::"text"
    ELSE 'missing'::"text"
END) STORED,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "items_last_price_snapshot_check" CHECK (((("last_purchase_price" IS NULL) AND ("last_purchase_unit_id" IS NULL) AND ("last_purchase_unit_factor_snapshot" IS NULL)) OR (("last_purchase_price" IS NOT NULL) AND ("last_purchase_unit_id" IS NOT NULL) AND ("last_purchase_unit_factor_snapshot" IS NOT NULL)))),
    CONSTRAINT "items_last_purchase_price_check" CHECK ((("last_purchase_price" IS NULL) OR ("last_purchase_price" >= (0)::numeric))),
    CONSTRAINT "items_last_purchase_unit_factor_snapshot_check" CHECK ((("last_purchase_unit_factor_snapshot" IS NULL) OR ("last_purchase_unit_factor_snapshot" > (0)::numeric))),
    CONSTRAINT "items_reference_price_check" CHECK ((("reference_price" IS NULL) OR ("reference_price" >= (0)::numeric))),
    CONSTRAINT "items_reference_price_snapshot_check" CHECK (((("reference_price" IS NULL) AND ("reference_price_unit_id" IS NULL) AND ("reference_unit_factor_snapshot" IS NULL)) OR (("reference_price" IS NOT NULL) AND ("reference_price_unit_id" IS NOT NULL) AND ("reference_unit_factor_snapshot" IS NOT NULL)))),
    CONSTRAINT "items_reference_unit_factor_snapshot_check" CHECK ((("reference_unit_factor_snapshot" IS NULL) OR ("reference_unit_factor_snapshot" > (0)::numeric)))
);


ALTER TABLE "public"."items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."menu_recipe_lines" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "menu_id" "uuid" NOT NULL,
    "component_type" "text" NOT NULL,
    "item_id" "uuid",
    "wip_recipe_id" "uuid",
    "quantity" numeric(18,6) NOT NULL,
    "unit_id" "uuid" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "menu_recipe_line_component_check" CHECK (((("component_type" = 'item'::"text") AND ("item_id" IS NOT NULL) AND ("wip_recipe_id" IS NULL)) OR (("component_type" = 'wip'::"text") AND ("wip_recipe_id" IS NOT NULL) AND ("item_id" IS NULL)))),
    CONSTRAINT "menu_recipe_lines_component_type_check" CHECK (("component_type" = ANY (ARRAY['item'::"text", 'wip'::"text"]))),
    CONSTRAINT "menu_recipe_lines_quantity_check" CHECK (("quantity" > (0)::numeric))
);


ALTER TABLE "public"."menu_recipe_lines" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."menus" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "code" "text" NOT NULL,
    "name" "text" NOT NULL,
    "division_id" "uuid" NOT NULL,
    "selling_price" numeric(18,2) NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "menus_selling_price_check" CHECK (("selling_price" >= (0)::numeric))
);


ALTER TABLE "public"."menus" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "display_name" "text",
    "role" "text" DEFAULT 'admin'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "profiles_role_check" CHECK (("role" = ANY (ARRAY['developer'::"text", 'admin'::"text", 'service'::"text"])))
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reservation_counters" (
    "workspace_id" "uuid" NOT NULL,
    "service_date" "date" NOT NULL,
    "last_number" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "reservation_counters_last_number_check" CHECK (("last_number" >= 0))
);


ALTER TABLE "public"."reservation_counters" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reservation_edit_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "reservation_id" "uuid" NOT NULL,
    "before_data" "jsonb" NOT NULL,
    "after_data" "jsonb" NOT NULL,
    "edited_by" "uuid",
    "edited_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL
);


ALTER TABLE "public"."reservation_edit_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reservation_status_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "reservation_id" "uuid" NOT NULL,
    "status" "text" NOT NULL,
    "label" "text" NOT NULL,
    "detail" "text",
    "changed_by" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "reservation_status_history_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'confirmed'::"text", 'arrived'::"text", 'seated'::"text", 'cancelled'::"text", 'no_show'::"text"])))
);


ALTER TABLE "public"."reservation_status_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."reservations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    "code" "text" NOT NULL,
    "reservation_date" "date" NOT NULL,
    "reservation_time" time without time zone NOT NULL,
    "guest_name" "text" NOT NULL,
    "pack" integer NOT NULL,
    "phone" "text",
    "smoking" "text",
    "note" "text",
    "table_label" "text",
    "status" "text" DEFAULT 'confirmed'::"text" NOT NULL,
    "created_by" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "reservations_guest_name_check" CHECK ((("length"(TRIM(BOTH FROM "guest_name")) >= 1) AND ("length"(TRIM(BOTH FROM "guest_name")) <= 70))),
    CONSTRAINT "reservations_pack_check" CHECK ((("pack" >= 1) AND ("pack" <= 500))),
    CONSTRAINT "reservations_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'confirmed'::"text", 'arrived'::"text", 'seated'::"text", 'cancelled'::"text", 'no_show'::"text"])))
);


ALTER TABLE "public"."reservations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_opname_requests" (
    "request_id" "uuid" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "division_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "payload_hash" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."stock_opname_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_opname_scopes" (
    "division_id" "uuid" NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "enabled" boolean DEFAULT false NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."stock_opname_scopes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_opname_state" (
    "division_id" "uuid" NOT NULL,
    "payload" "jsonb" DEFAULT '{"periods": [], "documents": []}'::"jsonb" NOT NULL,
    "revision" bigint DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);
ALTER TABLE ONLY "public"."stock_opname_state" ALTER COLUMN "payload" SET COMPRESSION lz4;


ALTER TABLE "public"."stock_opname_state" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."units" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "abbreviation" "text" NOT NULL,
    "dimension" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "units_dimension_check" CHECK (("dimension" = ANY (ARRAY['mass'::"text", 'volume'::"text", 'count'::"text", 'length'::"text", 'other'::"text"])))
);


ALTER TABLE "public"."units" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_monitoring_activity" (
    "id" bigint NOT NULL,
    "event_type" "text" NOT NULL,
    "user_id" "uuid",
    "actor_email" "text",
    "actor_name" "text",
    "actor_role" "text",
    "auth_session_id" "uuid",
    "workspace_id" "uuid",
    "workspace_name" "text",
    "attempted_email_hint" "text",
    "source" "text" DEFAULT 'password'::"text" NOT NULL,
    "reason_code" "text",
    "occurred_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "user_monitoring_activity_event_type_check" CHECK (("event_type" = ANY (ARRAY['login_success'::"text", 'login_failed'::"text", 'login_error'::"text", 'logout'::"text"])))
);


ALTER TABLE "public"."user_monitoring_activity" OWNER TO "postgres";


ALTER TABLE "public"."user_monitoring_activity" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."user_monitoring_activity_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."user_monitoring_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "auth_session_id" "uuid" NOT NULL,
    "user_id" "uuid",
    "user_email" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "role" "text" NOT NULL,
    "workspace_id" "uuid",
    "workspace_name" "text",
    "device_type" "text" NOT NULL,
    "browser" "text" NOT NULL,
    "operating_system" "text" NOT NULL,
    "status" "text" DEFAULT 'online'::"text" NOT NULL,
    "logged_in_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_active_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ended_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "device_id" "uuid" NOT NULL,
    CONSTRAINT "user_monitoring_sessions_device_type_check" CHECK (("device_type" = ANY (ARRAY['mobile'::"text", 'tablet'::"text", 'desktop'::"text"]))),
    CONSTRAINT "user_monitoring_sessions_status_check" CHECK (("status" = ANY (ARRAY['online'::"text", 'offline'::"text", 'logged_out'::"text"])))
);


ALTER TABLE "public"."user_monitoring_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_categories" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "prefix" "text" NOT NULL,
    "is_default_manual" boolean DEFAULT false NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "voucher_categories_name_check" CHECK ((("length"("btrim"("name")) >= 1) AND ("length"("btrim"("name")) <= 60))),
    CONSTRAINT "voucher_categories_prefix_check" CHECK (("prefix" ~ '^[A-Z0-9]{2,6}$'::"text"))
);


ALTER TABLE "public"."voucher_categories" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "voucher_id" "uuid",
    "batch_id" "uuid",
    "event_type" "text" NOT NULL,
    "result_code" "text",
    "guest_id" "uuid",
    "reservation_id" "uuid",
    "actor_id" "uuid",
    "device_id" "uuid",
    "occurred_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "voucher_events_event_type_check" CHECK (("event_type" = ANY (ARRAY['created'::"text", 'downloaded'::"text", 'shared'::"text", 'bound'::"text", 'unbound'::"text", 'bind_rejected'::"text", 'redeemed'::"text", 'redeem_rejected'::"text", 'voided'::"text", 'batch_voided'::"text", 'undone'::"text", 'valid_period_changed'::"text"])))
);


ALTER TABLE "public"."voucher_events" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_rate_limits" (
    "actor_id" "uuid" NOT NULL,
    "window_start" timestamp with time zone NOT NULL,
    "hits" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."voucher_rate_limits" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_redemptions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "voucher_id" "uuid" NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "guest_id" "uuid" NOT NULL,
    "reservation_id" "uuid",
    "redeemed_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "redeemed_by" "uuid",
    "device_id" "uuid",
    "undone_at" timestamp with time zone,
    "undone_by" "uuid",
    "undo_reason" "text"
);


ALTER TABLE "public"."voucher_redemptions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_requests" (
    "request_id" "uuid" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "response" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."voucher_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_template_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "template_id" "uuid" NOT NULL,
    "version_no" integer NOT NULL,
    "image_path" "text" NOT NULL,
    "image_width_px" integer NOT NULL,
    "image_height_px" integer NOT NULL,
    "print_width_cm" numeric(6,2) NOT NULL,
    "print_height_cm" numeric(6,2) NOT NULL,
    "qr_x_pct" numeric(7,4) NOT NULL,
    "qr_y_pct" numeric(7,4) NOT NULL,
    "qr_size_cm" numeric(4,2) DEFAULT 2.5 NOT NULL,
    "show_short_code" boolean DEFAULT true NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "voucher_template_versions_image_height_px_check" CHECK ((("image_height_px" >= 1) AND ("image_height_px" <= 20000))),
    CONSTRAINT "voucher_template_versions_image_path_check" CHECK (("image_path" ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'::"text")),
    CONSTRAINT "voucher_template_versions_image_width_px_check" CHECK ((("image_width_px" >= 1) AND ("image_width_px" <= 20000))),
    CONSTRAINT "voucher_template_versions_print_height_cm_check" CHECK ((("print_height_cm" >= (2)::numeric) AND ("print_height_cm" <= (60)::numeric))),
    CONSTRAINT "voucher_template_versions_print_width_cm_check" CHECK ((("print_width_cm" >= (2)::numeric) AND ("print_width_cm" <= (60)::numeric))),
    CONSTRAINT "voucher_template_versions_qr_size_cm_check" CHECK ((("qr_size_cm" >= (2)::numeric) AND ("qr_size_cm" <= (5)::numeric))),
    CONSTRAINT "voucher_template_versions_qr_x_pct_check" CHECK ((("qr_x_pct" >= (0)::numeric) AND ("qr_x_pct" <= (100)::numeric))),
    CONSTRAINT "voucher_template_versions_qr_y_pct_check" CHECK ((("qr_y_pct" >= (0)::numeric) AND ("qr_y_pct" <= (100)::numeric))),
    CONSTRAINT "voucher_template_versions_version_no_check" CHECK (("version_no" >= 1))
);


ALTER TABLE "public"."voucher_template_versions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."voucher_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "workspace_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "voucher_templates_name_check" CHECK ((("length"("btrim"("name")) >= 1) AND ("length"("btrim"("name")) <= 80)))
);


ALTER TABLE "public"."voucher_templates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."wip_recipe_lines" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "wip_recipe_id" "uuid" NOT NULL,
    "component_type" "text" NOT NULL,
    "item_id" "uuid",
    "component_wip_id" "uuid",
    "quantity" numeric(18,6) NOT NULL,
    "unit_id" "uuid" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "wip_recipe_line_component_check" CHECK (((("component_type" = 'item'::"text") AND ("item_id" IS NOT NULL) AND ("component_wip_id" IS NULL)) OR (("component_type" = 'wip'::"text") AND ("component_wip_id" IS NOT NULL) AND ("item_id" IS NULL)))),
    CONSTRAINT "wip_recipe_lines_component_type_check" CHECK (("component_type" = ANY (ARRAY['item'::"text", 'wip'::"text"]))),
    CONSTRAINT "wip_recipe_lines_quantity_check" CHECK (("quantity" > (0)::numeric)),
    CONSTRAINT "wip_recipe_no_self_reference" CHECK ((("component_wip_id" IS NULL) OR ("component_wip_id" <> "wip_recipe_id")))
);


ALTER TABLE "public"."wip_recipe_lines" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."wip_recipes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "code" "text" NOT NULL,
    "name" "text" NOT NULL,
    "division_id" "uuid" NOT NULL,
    "yield_quantity" numeric(18,6) NOT NULL,
    "yield_unit_id" "uuid" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workspace_id" "uuid" DEFAULT "public"."default_workspace_id"() NOT NULL,
    CONSTRAINT "wip_recipes_yield_quantity_check" CHECK (("yield_quantity" > (0)::numeric))
);


ALTER TABLE "public"."wip_recipes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workspace_division_memberships" (
    "workspace_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "division_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."workspace_division_memberships" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workspace_memberships" (
    "workspace_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "workspace_memberships_role_check" CHECK (("role" = ANY (ARRAY['admin'::"text", 'service'::"text", 'division_admin'::"text"])))
);


ALTER TABLE "public"."workspace_memberships" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workspace_module_state" (
    "workspace_id" "uuid" NOT NULL,
    "module_key" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid",
    "division_id" "uuid",
    CONSTRAINT "workspace_module_state_module_key_check" CHECK ((("length"(TRIM(BOTH FROM "module_key")) >= 1) AND ("length"(TRIM(BOTH FROM "module_key")) <= 80)))
);


ALTER TABLE "public"."workspace_module_state" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workspace_settings" (
    "workspace_id" "uuid" NOT NULL,
    "setting_key" "text" NOT NULL,
    "setting_value" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid"
);


ALTER TABLE "public"."workspace_settings" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workspaces" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."workspaces" OWNER TO "postgres";


ALTER TABLE ONLY "public"."divisions"
    ADD CONSTRAINT "divisions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."guest_counters"
    ADD CONSTRAINT "guest_counters_pkey" PRIMARY KEY ("workspace_id", "service_date");



ALTER TABLE ONLY "public"."guest_status_history"
    ADD CONSTRAINT "guest_status_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_id_workspace_key" UNIQUE ("id", "workspace_id");



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_workspace_id_service_date_ticket_key" UNIQUE ("workspace_id", "service_date", "ticket");



ALTER TABLE ONLY "public"."item_unit_conversions"
    ADD CONSTRAINT "item_unit_conversions_item_id_unit_id_key" UNIQUE ("item_id", "unit_id");



ALTER TABLE ONLY "public"."item_unit_conversions"
    ADD CONSTRAINT "item_unit_conversions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."menus"
    ADD CONSTRAINT "menus_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."reservation_counters"
    ADD CONSTRAINT "reservation_counters_pkey" PRIMARY KEY ("workspace_id", "service_date");



ALTER TABLE ONLY "public"."reservation_edit_history"
    ADD CONSTRAINT "reservation_edit_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."reservation_status_history"
    ADD CONSTRAINT "reservation_status_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."reservations"
    ADD CONSTRAINT "reservations_id_workspace_key" UNIQUE ("id", "workspace_id");



ALTER TABLE ONLY "public"."reservations"
    ADD CONSTRAINT "reservations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."stock_opname_requests"
    ADD CONSTRAINT "stock_opname_requests_pkey" PRIMARY KEY ("request_id");



ALTER TABLE ONLY "public"."stock_opname_scopes"
    ADD CONSTRAINT "stock_opname_scopes_pkey" PRIMARY KEY ("division_id");



ALTER TABLE ONLY "public"."stock_opname_state"
    ADD CONSTRAINT "stock_opname_state_pkey" PRIMARY KEY ("division_id");



ALTER TABLE ONLY "public"."units"
    ADD CONSTRAINT "units_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_monitoring_activity"
    ADD CONSTRAINT "user_monitoring_activity_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_monitoring_sessions"
    ADD CONSTRAINT "user_monitoring_sessions_auth_session_id_key" UNIQUE ("auth_session_id");



ALTER TABLE ONLY "public"."user_monitoring_sessions"
    ADD CONSTRAINT "user_monitoring_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_batches"
    ADD CONSTRAINT "voucher_batches_idempotency_key_key" UNIQUE ("idempotency_key");



ALTER TABLE ONLY "public"."voucher_batches"
    ADD CONSTRAINT "voucher_batches_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_categories"
    ADD CONSTRAINT "voucher_categories_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_events"
    ADD CONSTRAINT "voucher_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_rate_limits"
    ADD CONSTRAINT "voucher_rate_limits_pkey" PRIMARY KEY ("actor_id", "window_start");



ALTER TABLE ONLY "public"."voucher_redemptions"
    ADD CONSTRAINT "voucher_redemptions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_requests"
    ADD CONSTRAINT "voucher_requests_pkey" PRIMARY KEY ("request_id");



ALTER TABLE ONLY "public"."voucher_template_versions"
    ADD CONSTRAINT "voucher_template_versions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."voucher_template_versions"
    ADD CONSTRAINT "voucher_template_versions_template_id_version_no_key" UNIQUE ("template_id", "version_no");



ALTER TABLE ONLY "public"."voucher_templates"
    ADD CONSTRAINT "voucher_templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_short_code_hash_key" UNIQUE ("short_code_hash");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_token_hash_key" UNIQUE ("token_hash");



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."wip_recipes"
    ADD CONSTRAINT "wip_recipes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."workspace_division_memberships"
    ADD CONSTRAINT "workspace_division_memberships_pkey" PRIMARY KEY ("workspace_id", "user_id", "division_id");



ALTER TABLE ONLY "public"."workspace_memberships"
    ADD CONSTRAINT "workspace_memberships_pkey" PRIMARY KEY ("workspace_id", "user_id");



ALTER TABLE ONLY "public"."workspace_module_state"
    ADD CONSTRAINT "workspace_module_state_pkey" PRIMARY KEY ("workspace_id", "module_key");



ALTER TABLE ONLY "public"."workspace_settings"
    ADD CONSTRAINT "workspace_settings_pkey" PRIMARY KEY ("workspace_id", "setting_key");



ALTER TABLE ONLY "public"."workspaces"
    ADD CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id");



CREATE UNIQUE INDEX "divisions_workspace_id_id_uidx" ON "public"."divisions" USING "btree" ("workspace_id", "id");



CREATE UNIQUE INDEX "divisions_workspace_name_uidx" ON "public"."divisions" USING "btree" ("workspace_id", "lower"("name"));



CREATE INDEX "guest_history_guest_time_idx" ON "public"."guest_status_history" USING "btree" ("guest_id", "changed_at");



CREATE INDEX "guest_status_history_workspace_guest_time_idx" ON "public"."guest_status_history" USING "btree" ("workspace_id", "guest_id", "changed_at");



CREATE INDEX "guests_reservation_workspace_idx" ON "public"."guests" USING "btree" ("reservation_id", "workspace_id") WHERE ("reservation_id" IS NOT NULL);



CREATE INDEX "guests_workspace_date_status_idx" ON "public"."guests" USING "btree" ("workspace_id", "service_date", "status", "created_at");



CREATE UNIQUE INDEX "item_one_base_conversion" ON "public"."item_unit_conversions" USING "btree" ("item_id") WHERE ("is_base_unit" = true);



CREATE INDEX "item_unit_conversions_unit_idx" ON "public"."item_unit_conversions" USING "btree" ("unit_id");



CREATE INDEX "items_base_unit_idx" ON "public"."items" USING "btree" ("base_unit_id");



CREATE UNIQUE INDEX "items_division_name_unique" ON "public"."items" USING "btree" ("division_id", "lower"("name"));



CREATE INDEX "items_last_purchase_unit_idx" ON "public"."items" USING "btree" ("last_purchase_unit_id");



CREATE INDEX "items_reference_price_unit_idx" ON "public"."items" USING "btree" ("reference_price_unit_id");



CREATE UNIQUE INDEX "items_workspace_code_uidx" ON "public"."items" USING "btree" ("workspace_id", "code");



CREATE INDEX "items_workspace_division_idx" ON "public"."items" USING "btree" ("workspace_id", "division_id");



CREATE INDEX "menu_recipe_lines_item_idx" ON "public"."menu_recipe_lines" USING "btree" ("item_id");



CREATE INDEX "menu_recipe_lines_menu_idx" ON "public"."menu_recipe_lines" USING "btree" ("menu_id");



CREATE INDEX "menu_recipe_lines_unit_idx" ON "public"."menu_recipe_lines" USING "btree" ("unit_id");



CREATE INDEX "menu_recipe_lines_wip_idx" ON "public"."menu_recipe_lines" USING "btree" ("wip_recipe_id");



CREATE UNIQUE INDEX "menus_division_name_unique" ON "public"."menus" USING "btree" ("division_id", "lower"("name"));



CREATE UNIQUE INDEX "menus_workspace_code_uidx" ON "public"."menus" USING "btree" ("workspace_id", "code");



CREATE INDEX "menus_workspace_division_idx" ON "public"."menus" USING "btree" ("workspace_id", "division_id");



CREATE INDEX "reservation_edit_history_workspace_reservation_idx" ON "public"."reservation_edit_history" USING "btree" ("workspace_id", "reservation_id", "edited_at" DESC);



CREATE INDEX "reservation_history_reservation_time_idx" ON "public"."reservation_status_history" USING "btree" ("reservation_id", "changed_at");



CREATE INDEX "reservation_history_reservation_workspace_idx" ON "public"."reservation_status_history" USING "btree" ("reservation_id", "workspace_id");



CREATE UNIQUE INDEX "reservations_workspace_date_code_uidx" ON "public"."reservations" USING "btree" ("workspace_id", "reservation_date", "code");



CREATE INDEX "reservations_workspace_date_time_idx" ON "public"."reservations" USING "btree" ("workspace_id", "reservation_date", "reservation_time");



CREATE INDEX "stock_opname_requests_actor_idx" ON "public"."stock_opname_requests" USING "btree" ("actor_id");



CREATE INDEX "stock_opname_requests_division_idx" ON "public"."stock_opname_requests" USING "btree" ("division_id");



CREATE INDEX "stock_opname_scopes_workspace_idx" ON "public"."stock_opname_scopes" USING "btree" ("workspace_id");



CREATE UNIQUE INDEX "units_workspace_abbreviation_uidx" ON "public"."units" USING "btree" ("workspace_id", "lower"("abbreviation"));



CREATE UNIQUE INDEX "units_workspace_name_uidx" ON "public"."units" USING "btree" ("workspace_id", "lower"("name"));



CREATE INDEX "user_monitoring_activity_time_idx" ON "public"."user_monitoring_activity" USING "btree" ("occurred_at" DESC);



CREATE INDEX "user_monitoring_activity_user_time_idx" ON "public"."user_monitoring_activity" USING "btree" ("user_id", "occurred_at" DESC);



CREATE INDEX "user_monitoring_activity_workspace_time_idx" ON "public"."user_monitoring_activity" USING "btree" ("workspace_id", "occurred_at" DESC);



CREATE INDEX "user_monitoring_sessions_device_idx" ON "public"."user_monitoring_sessions" USING "btree" ("user_id", "device_id", "last_seen_at" DESC);



CREATE INDEX "user_monitoring_sessions_status_seen_idx" ON "public"."user_monitoring_sessions" USING "btree" ("status", "last_seen_at" DESC);



CREATE INDEX "user_monitoring_sessions_user_idx" ON "public"."user_monitoring_sessions" USING "btree" ("user_id", "logged_in_at" DESC);



CREATE INDEX "user_monitoring_sessions_workspace_idx" ON "public"."user_monitoring_sessions" USING "btree" ("workspace_id", "logged_in_at" DESC);



CREATE UNIQUE INDEX "voucher_categories_one_default" ON "public"."voucher_categories" USING "btree" ("workspace_id") WHERE ("is_default_manual" AND "is_active");



CREATE UNIQUE INDEX "voucher_categories_prefix_key" ON "public"."voucher_categories" USING "btree" ("workspace_id", "prefix");



CREATE INDEX "voucher_events_voucher_idx" ON "public"."voucher_events" USING "btree" ("voucher_id", "occurred_at");



CREATE INDEX "voucher_events_workspace_idx" ON "public"."voucher_events" USING "btree" ("workspace_id", "occurred_at" DESC);



CREATE UNIQUE INDEX "voucher_redemptions_one_live" ON "public"."voucher_redemptions" USING "btree" ("voucher_id") WHERE ("undone_at" IS NULL);



CREATE UNIQUE INDEX "voucher_redemptions_one_per_guest" ON "public"."voucher_redemptions" USING "btree" ("guest_id") WHERE ("undone_at" IS NULL);



CREATE INDEX "vouchers_batch_idx" ON "public"."vouchers" USING "btree" ("batch_id");



CREATE UNIQUE INDEX "vouchers_one_per_reservation" ON "public"."vouchers" USING "btree" ("bound_reservation_id") WHERE ("status" = 'bound'::"text");



CREATE INDEX "vouchers_workspace_idx" ON "public"."vouchers" USING "btree" ("workspace_id", "created_at" DESC);



CREATE INDEX "wip_recipe_lines_component_wip_idx" ON "public"."wip_recipe_lines" USING "btree" ("component_wip_id");



CREATE INDEX "wip_recipe_lines_item_idx" ON "public"."wip_recipe_lines" USING "btree" ("item_id");



CREATE INDEX "wip_recipe_lines_recipe_idx" ON "public"."wip_recipe_lines" USING "btree" ("wip_recipe_id");



CREATE INDEX "wip_recipe_lines_unit_idx" ON "public"."wip_recipe_lines" USING "btree" ("unit_id");



CREATE UNIQUE INDEX "wip_recipes_division_name_unique" ON "public"."wip_recipes" USING "btree" ("division_id", "lower"("name"));



CREATE UNIQUE INDEX "wip_recipes_workspace_code_uidx" ON "public"."wip_recipes" USING "btree" ("workspace_id", "code");



CREATE INDEX "wip_recipes_workspace_division_idx" ON "public"."wip_recipes" USING "btree" ("workspace_id", "division_id");



CREATE INDEX "wip_recipes_yield_unit_idx" ON "public"."wip_recipes" USING "btree" ("yield_unit_id");



CREATE INDEX "workspace_division_memberships_user_idx" ON "public"."workspace_division_memberships" USING "btree" ("user_id", "workspace_id");



CREATE INDEX "workspace_memberships_user_workspace_idx" ON "public"."workspace_memberships" USING "btree" ("user_id", "workspace_id");



CREATE OR REPLACE TRIGGER "guard_master_item_base_unit" BEFORE UPDATE OF "payload" ON "public"."workspace_module_state" FOR EACH ROW EXECUTE FUNCTION "private"."guard_master_item_base_unit"();



CREATE OR REPLACE TRIGGER "guard_reservation_pack_limit" BEFORE INSERT OR UPDATE OF "pack" ON "public"."reservations" FOR EACH ROW WHEN (("new"."pack" > 100)) EXECUTE FUNCTION "private"."guard_reservation_pack_limit"();



CREATE OR REPLACE TRIGGER "guest_history_enforce_actor" BEFORE INSERT ON "public"."guest_status_history" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_guest_audit_actor"();



CREATE OR REPLACE TRIGGER "guests_enforce_record_identity" BEFORE INSERT OR UPDATE ON "public"."guests" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_guest_record_identity"();



CREATE OR REPLACE TRIGGER "guests_guard_single_reservation_guest" BEFORE INSERT OR UPDATE ON "public"."guests" FOR EACH ROW EXECUTE FUNCTION "private"."prevent_duplicate_reservation_guest"();



CREATE OR REPLACE TRIGGER "guests_status_history" AFTER INSERT OR UPDATE ON "public"."guests" FOR EACH ROW EXECUTE FUNCTION "public"."log_guest_status_change"();



CREATE OR REPLACE TRIGGER "guests_voucher_redeem_reserved" AFTER INSERT ON "public"."guests" FOR EACH ROW WHEN (("new"."reservation_id" IS NOT NULL)) EXECUTE FUNCTION "private"."voucher_on_guest_insert"();



CREATE OR REPLACE TRIGGER "item_unit_conversions_protect_base" BEFORE DELETE ON "public"."item_unit_conversions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_base_conversion_delete"();



CREATE OR REPLACE TRIGGER "item_unit_conversions_validate" BEFORE INSERT OR UPDATE ON "public"."item_unit_conversions" FOR EACH ROW EXECUTE FUNCTION "public"."validate_item_unit_conversion"();



CREATE OR REPLACE TRIGGER "items_create_base_conversion" AFTER INSERT OR UPDATE OF "base_unit_id" ON "public"."items" FOR EACH ROW EXECUTE FUNCTION "public"."ensure_item_base_unit_conversion"();



CREATE OR REPLACE TRIGGER "items_validate_price_snapshots" BEFORE INSERT OR UPDATE OF "reference_price", "reference_price_unit_id", "last_purchase_price", "last_purchase_unit_id" ON "public"."items" FOR EACH ROW EXECUTE FUNCTION "public"."validate_item_price_snapshots"();



CREATE OR REPLACE TRIGGER "menu_recipe_lines_validate" BEFORE INSERT OR UPDATE ON "public"."menu_recipe_lines" FOR EACH ROW EXECUTE FUNCTION "public"."validate_menu_recipe_line"();



CREATE OR REPLACE TRIGGER "reservation_history_enforce_actor" BEFORE INSERT ON "public"."reservation_status_history" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_guest_audit_actor"();



CREATE OR REPLACE TRIGGER "reservations_edit_history" AFTER UPDATE OF "guest_name", "pack", "reservation_date", "reservation_time", "phone", "smoking", "note" ON "public"."reservations" FOR EACH ROW EXECUTE FUNCTION "public"."log_reservation_edit"();



CREATE OR REPLACE TRIGGER "reservations_enforce_record_identity" BEFORE INSERT OR UPDATE ON "public"."reservations" FOR EACH ROW EXECUTE FUNCTION "private"."enforce_guest_record_identity"();



CREATE OR REPLACE TRIGGER "reservations_status_history" AFTER INSERT OR UPDATE OF "status" ON "public"."reservations" FOR EACH ROW EXECUTE FUNCTION "public"."log_reservation_status_change"();



CREATE OR REPLACE TRIGGER "reservations_voucher_close_on_arrived" AFTER UPDATE OF "status" ON "public"."reservations" FOR EACH ROW WHEN ((("new"."status" = 'arrived'::"text") AND ("old"."status" IS DISTINCT FROM 'arrived'::"text"))) EXECUTE FUNCTION "private"."voucher_on_reservation_arrived"();



CREATE OR REPLACE TRIGGER "reservations_voucher_release_on_cancel" AFTER UPDATE OF "status" ON "public"."reservations" FOR EACH ROW WHEN ((("new"."status" = ANY (ARRAY['cancelled'::"text", 'no_show'::"text"])) AND ("old"."status" <> ALL (ARRAY['cancelled'::"text", 'no_show'::"text"])))) EXECUTE FUNCTION "private"."voucher_on_reservation_release"();



CREATE OR REPLACE TRIGGER "reservations_voucher_release_on_delete" AFTER DELETE ON "public"."reservations" FOR EACH ROW EXECUTE FUNCTION "private"."voucher_on_reservation_release"();



CREATE OR REPLACE TRIGGER "wip_recipe_lines_validate" BEFORE INSERT OR UPDATE ON "public"."wip_recipe_lines" FOR EACH ROW EXECUTE FUNCTION "public"."validate_wip_recipe_line"();



ALTER TABLE ONLY "public"."divisions"
    ADD CONSTRAINT "divisions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."guest_counters"
    ADD CONSTRAINT "guest_counters_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."guest_status_history"
    ADD CONSTRAINT "guest_history_guest_workspace_fkey" FOREIGN KEY ("guest_id", "workspace_id") REFERENCES "public"."guests"("id", "workspace_id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."guest_status_history"
    ADD CONSTRAINT "guest_status_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."guest_status_history"
    ADD CONSTRAINT "guest_status_history_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_reservation_workspace_fkey" FOREIGN KEY ("reservation_id", "workspace_id") REFERENCES "public"."reservations"("id", "workspace_id") ON DELETE SET NULL ("reservation_id");



ALTER TABLE ONLY "public"."guests"
    ADD CONSTRAINT "guests_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_unit_conversions"
    ADD CONSTRAINT "item_unit_conversions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."item_unit_conversions"
    ADD CONSTRAINT "item_unit_conversions_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."item_unit_conversions"
    ADD CONSTRAINT "item_unit_conversions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_base_unit_id_fkey" FOREIGN KEY ("base_unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_last_purchase_unit_id_fkey" FOREIGN KEY ("last_purchase_unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_reference_price_unit_id_fkey" FOREIGN KEY ("reference_price_unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."items"
    ADD CONSTRAINT "items_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_menu_id_fkey" FOREIGN KEY ("menu_id") REFERENCES "public"."menus"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_wip_recipe_id_fkey" FOREIGN KEY ("wip_recipe_id") REFERENCES "public"."wip_recipes"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."menu_recipe_lines"
    ADD CONSTRAINT "menu_recipe_lines_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."menus"
    ADD CONSTRAINT "menus_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."menus"
    ADD CONSTRAINT "menus_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservation_counters"
    ADD CONSTRAINT "reservation_counters_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservation_edit_history"
    ADD CONSTRAINT "reservation_edit_history_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservation_edit_history"
    ADD CONSTRAINT "reservation_edit_history_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservation_status_history"
    ADD CONSTRAINT "reservation_history_reservation_workspace_fkey" FOREIGN KEY ("reservation_id", "workspace_id") REFERENCES "public"."reservations"("id", "workspace_id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservation_status_history"
    ADD CONSTRAINT "reservation_status_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."reservation_status_history"
    ADD CONSTRAINT "reservation_status_history_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."reservations"
    ADD CONSTRAINT "reservations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."reservations"
    ADD CONSTRAINT "reservations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."stock_opname_requests"
    ADD CONSTRAINT "stock_opname_requests_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."stock_opname_requests"
    ADD CONSTRAINT "stock_opname_requests_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."stock_opname_scopes"("division_id");



ALTER TABLE ONLY "public"."stock_opname_scopes"
    ADD CONSTRAINT "stock_opname_scopes_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id");



ALTER TABLE ONLY "public"."stock_opname_scopes"
    ADD CONSTRAINT "stock_opname_scopes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."stock_opname_state"
    ADD CONSTRAINT "stock_opname_state_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."stock_opname_scopes"("division_id");



ALTER TABLE ONLY "public"."units"
    ADD CONSTRAINT "units_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."user_monitoring_activity"
    ADD CONSTRAINT "user_monitoring_activity_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_monitoring_activity"
    ADD CONSTRAINT "user_monitoring_activity_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_monitoring_sessions"
    ADD CONSTRAINT "user_monitoring_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_monitoring_sessions"
    ADD CONSTRAINT "user_monitoring_sessions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."voucher_batches"
    ADD CONSTRAINT "voucher_batches_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."voucher_categories"("id");



ALTER TABLE ONLY "public"."voucher_batches"
    ADD CONSTRAINT "voucher_batches_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "public"."voucher_template_versions"("id");



ALTER TABLE ONLY "public"."voucher_batches"
    ADD CONSTRAINT "voucher_batches_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."voucher_categories"
    ADD CONSTRAINT "voucher_categories_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."voucher_events"
    ADD CONSTRAINT "voucher_events_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."voucher_batches"("id");



ALTER TABLE ONLY "public"."voucher_events"
    ADD CONSTRAINT "voucher_events_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id");



ALTER TABLE ONLY "public"."voucher_events"
    ADD CONSTRAINT "voucher_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."voucher_redemptions"
    ADD CONSTRAINT "voucher_redemptions_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id");



ALTER TABLE ONLY "public"."voucher_redemptions"
    ADD CONSTRAINT "voucher_redemptions_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id");



ALTER TABLE ONLY "public"."voucher_redemptions"
    ADD CONSTRAINT "voucher_redemptions_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."voucher_template_versions"
    ADD CONSTRAINT "voucher_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "public"."voucher_templates"("id");



ALTER TABLE ONLY "public"."voucher_templates"
    ADD CONSTRAINT "voucher_templates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."voucher_batches"("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."voucher_categories"("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_redeemed_guest_id_fkey" FOREIGN KEY ("redeemed_guest_id") REFERENCES "public"."guests"("id");



ALTER TABLE ONLY "public"."vouchers"
    ADD CONSTRAINT "vouchers_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_component_wip_id_fkey" FOREIGN KEY ("component_wip_id") REFERENCES "public"."wip_recipes"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_wip_recipe_id_fkey" FOREIGN KEY ("wip_recipe_id") REFERENCES "public"."wip_recipes"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."wip_recipe_lines"
    ADD CONSTRAINT "wip_recipe_lines_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."wip_recipes"
    ADD CONSTRAINT "wip_recipes_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."wip_recipes"
    ADD CONSTRAINT "wip_recipes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id");



ALTER TABLE ONLY "public"."wip_recipes"
    ADD CONSTRAINT "wip_recipes_yield_unit_id_fkey" FOREIGN KEY ("yield_unit_id") REFERENCES "public"."units"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."workspace_division_memberships"
    ADD CONSTRAINT "workspace_division_memberships_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_division_memberships"
    ADD CONSTRAINT "workspace_division_memberships_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_division_memberships"
    ADD CONSTRAINT "workspace_division_memberships_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "public"."workspace_memberships"("workspace_id", "user_id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_memberships"
    ADD CONSTRAINT "workspace_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_memberships"
    ADD CONSTRAINT "workspace_memberships_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_module_state"
    ADD CONSTRAINT "workspace_module_state_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "public"."divisions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_module_state"
    ADD CONSTRAINT "workspace_module_state_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workspace_module_state"
    ADD CONSTRAINT "workspace_module_state_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspace_settings"
    ADD CONSTRAINT "workspace_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workspace_settings"
    ADD CONSTRAINT "workspace_settings_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workspaces"
    ADD CONSTRAINT "workspaces_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



CREATE POLICY "division_memberships_developer_delete" ON "public"."workspace_division_memberships" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "division_memberships_developer_insert" ON "public"."workspace_division_memberships" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "division_memberships_developer_update" ON "public"."workspace_division_memberships" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "division_memberships_self_read" ON "public"."workspace_division_memberships" FOR SELECT TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) OR "public"."is_current_user_developer"()));



ALTER TABLE "public"."divisions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "divisions_developer_delete" ON "public"."divisions" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "divisions_developer_insert" ON "public"."divisions" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "divisions_developer_update" ON "public"."divisions" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "divisions_scoped_read" ON "public"."divisions" FOR SELECT TO "authenticated" USING ("private"."has_division_access"("workspace_id", "id"));



ALTER TABLE "public"."guest_counters" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "guest_counters_service_all" ON "public"."guest_counters" TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"])) WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "guest_history_service_read" ON "public"."guest_status_history" FOR SELECT TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



ALTER TABLE "public"."guest_status_history" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."guests" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "guests_developer_delete" ON "public"."guests" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "guests_service_insert" ON "public"."guests" FOR INSERT TO "authenticated" WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "guests_service_read" ON "public"."guests" FOR SELECT TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "guests_service_update" ON "public"."guests" FOR UPDATE TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"])) WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



ALTER TABLE "public"."item_unit_conversions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "item_unit_conversions_division_manage" ON "public"."item_unit_conversions" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."items" "i"
  WHERE (("i"."id" = "item_unit_conversions"."item_id") AND ("i"."workspace_id" = "item_unit_conversions"."workspace_id") AND "private"."has_division_access"("i"."workspace_id", "i"."division_id"))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."items" "i"
  WHERE (("i"."id" = "item_unit_conversions"."item_id") AND ("i"."workspace_id" = "item_unit_conversions"."workspace_id") AND "private"."has_division_access"("i"."workspace_id", "i"."division_id")))));



ALTER TABLE "public"."items" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "items_division_manage" ON "public"."items" TO "authenticated" USING ("private"."has_division_access"("workspace_id", "division_id")) WITH CHECK ("private"."has_division_access"("workspace_id", "division_id"));



CREATE POLICY "memberships_developer_delete" ON "public"."workspace_memberships" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "memberships_developer_insert" ON "public"."workspace_memberships" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "memberships_developer_update" ON "public"."workspace_memberships" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "memberships_member_read" ON "public"."workspace_memberships" FOR SELECT TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) OR "public"."is_current_user_developer"()));



ALTER TABLE "public"."menu_recipe_lines" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "menu_recipe_lines_division_manage" ON "public"."menu_recipe_lines" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."menus" "m"
  WHERE (("m"."id" = "menu_recipe_lines"."menu_id") AND ("m"."workspace_id" = "menu_recipe_lines"."workspace_id") AND "private"."has_division_access"("m"."workspace_id", "m"."division_id"))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."menus" "m"
  WHERE (("m"."id" = "menu_recipe_lines"."menu_id") AND ("m"."workspace_id" = "menu_recipe_lines"."workspace_id") AND "private"."has_division_access"("m"."workspace_id", "m"."division_id")))));



ALTER TABLE "public"."menus" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "menus_division_manage" ON "public"."menus" TO "authenticated" USING ("private"."has_division_access"("workspace_id", "division_id")) WITH CHECK ("private"."has_division_access"("workspace_id", "division_id"));



CREATE POLICY "module_state_developer_or_assigned_manage" ON "public"."workspace_module_state" TO "authenticated" USING (("public"."is_current_user_developer"() OR (("division_id" IS NOT NULL) AND "private"."has_division_access"("workspace_id", "division_id")))) WITH CHECK (("public"."is_current_user_developer"() OR (("division_id" IS NOT NULL) AND "private"."has_division_access"("workspace_id", "division_id"))));



ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles_developer_delete" ON "public"."profiles" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "profiles_developer_insert" ON "public"."profiles" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "profiles_developer_update" ON "public"."profiles" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "profiles_read_own" ON "public"."profiles" FOR SELECT TO "authenticated" USING ((("id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "public"."is_current_user_developer"() AS "is_current_user_developer")));



ALTER TABLE "public"."reservation_counters" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "reservation_counters_service_all" ON "public"."reservation_counters" TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"])) WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



ALTER TABLE "public"."reservation_edit_history" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "reservation_edit_history_service_read" ON "public"."reservation_edit_history" FOR SELECT TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "reservation_history_service_read" ON "public"."reservation_status_history" FOR SELECT TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



ALTER TABLE "public"."reservation_status_history" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."reservations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "reservations_developer_delete" ON "public"."reservations" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "reservations_service_insert" ON "public"."reservations" FOR INSERT TO "authenticated" WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "reservations_service_read" ON "public"."reservations" FOR SELECT TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "reservations_service_update" ON "public"."reservations" FOR UPDATE TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"])) WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['service'::"text"]));



CREATE POLICY "so_scope_read" ON "public"."stock_opname_scopes" FOR SELECT TO "authenticated" USING (("private"."so_allowed"("division_id") OR "public"."is_current_user_developer"()));



CREATE POLICY "so_state_read" ON "public"."stock_opname_state" FOR SELECT TO "authenticated" USING ("private"."so_allowed"("division_id"));



ALTER TABLE "public"."stock_opname_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."stock_opname_scopes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."stock_opname_state" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."units" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "units_developer_delete" ON "public"."units" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "units_developer_insert" ON "public"."units" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "units_developer_update" ON "public"."units" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "units_workspace_read" ON "public"."units" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));



ALTER TABLE "public"."user_monitoring_activity" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_monitoring_activity_developer_read" ON "public"."user_monitoring_activity" FOR SELECT TO "authenticated" USING (( SELECT "public"."is_current_user_developer"() AS "is_current_user_developer"));



ALTER TABLE "public"."user_monitoring_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_monitoring_sessions_developer_read" ON "public"."user_monitoring_sessions" FOR SELECT TO "authenticated" USING (( SELECT "public"."is_current_user_developer"() AS "is_current_user_developer"));



ALTER TABLE "public"."voucher_batches" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_categories" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_rate_limits" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_redemptions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_template_versions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."voucher_templates" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."vouchers" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."wip_recipe_lines" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "wip_recipe_lines_division_manage" ON "public"."wip_recipe_lines" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."wip_recipes" "r"
  WHERE (("r"."id" = "wip_recipe_lines"."wip_recipe_id") AND ("r"."workspace_id" = "wip_recipe_lines"."workspace_id") AND "private"."has_division_access"("r"."workspace_id", "r"."division_id"))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."wip_recipes" "r"
  WHERE (("r"."id" = "wip_recipe_lines"."wip_recipe_id") AND ("r"."workspace_id" = "wip_recipe_lines"."workspace_id") AND "private"."has_division_access"("r"."workspace_id", "r"."division_id")))));



ALTER TABLE "public"."wip_recipes" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "wip_recipes_division_manage" ON "public"."wip_recipes" TO "authenticated" USING ("private"."has_division_access"("workspace_id", "division_id")) WITH CHECK ("private"."has_division_access"("workspace_id", "division_id"));



ALTER TABLE "public"."workspace_division_memberships" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."workspace_memberships" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."workspace_module_state" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."workspace_settings" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "workspace_settings_admin_delete" ON "public"."workspace_settings" FOR DELETE TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['admin'::"text"]));



CREATE POLICY "workspace_settings_admin_insert" ON "public"."workspace_settings" FOR INSERT TO "authenticated" WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['admin'::"text"]));



CREATE POLICY "workspace_settings_admin_update" ON "public"."workspace_settings" FOR UPDATE TO "authenticated" USING ("public"."has_workspace_role"("workspace_id", ARRAY['admin'::"text"])) WITH CHECK ("public"."has_workspace_role"("workspace_id", ARRAY['admin'::"text"]));



CREATE POLICY "workspace_settings_member_read" ON "public"."workspace_settings" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("workspace_id"));



ALTER TABLE "public"."workspaces" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "workspaces_developer_delete" ON "public"."workspaces" FOR DELETE TO "authenticated" USING ("public"."is_current_user_developer"());



CREATE POLICY "workspaces_developer_insert" ON "public"."workspaces" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "workspaces_developer_update" ON "public"."workspaces" FOR UPDATE TO "authenticated" USING ("public"."is_current_user_developer"()) WITH CHECK ("public"."is_current_user_developer"());



CREATE POLICY "workspaces_member_read" ON "public"."workspaces" FOR SELECT TO "authenticated" USING ("public"."is_workspace_member"("id"));



GRANT USAGE ON SCHEMA "private" TO "authenticated";



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "private"."auto_close_unresolved_guest_waitlist"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_guest_audit_actor"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."enforce_guest_record_identity"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."guard_reservation_pack_limit"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."has_division_access"("target_workspace_id" "uuid", "target_division_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."has_division_access"("target_workspace_id" "uuid", "target_division_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "private"."has_division_access"("target_workspace_id" "uuid", "target_division_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "private"."prevent_duplicate_reservation_guest"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_allowed"("d" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_allowed"("d" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_balances"("s" "jsonb", "p" "jsonb", "cutoff" "date") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_catalog"("d" "uuid") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_catalog_rows"("c" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_catalog_snapshot"("doc" "jsonb", "snapshots" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_configure"("d" "uuid", "on_off" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_configure"("d" "uuid", "on_off" boolean) TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_dashboard_view"("d" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_dashboard_view"("d" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_expand_catalog_snapshots"("state" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_item"("c" "jsonb", "k" "text", "trail" "text"[]) FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_mutate"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_mutate"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_number"("v" "text", "positive" boolean) FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_patch_catalog_snapshot_storage"("install" boolean) FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."so_refresh_opening"("ps" "jsonb", "docs" "jsonb", "m" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_refresh_opening"("ps" "jsonb", "docs" "jsonb", "m" "date") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_reset_opening"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_reset_opening"("d" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_target_catalog"("origin" "uuid", "destination" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_target_catalog"("origin" "uuid", "destination" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_view"("d" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."so_view"("d" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."so_write_result"("d" "uuid", "ack_only" boolean) FROM PUBLIC;



GRANT ALL ON TABLE "public"."vouchers" TO "service_role";



REVOKE ALL ON FUNCTION "private"."voucher_block_reason"("v" "public"."vouchers", "p_workspace_id" "uuid") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_can_redeem"("p_workspace_id" "uuid") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_claim"("p_request_id" "uuid", "p_action" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_decrypt"("p_value" "bytea") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_display_status"("v" "public"."vouchers") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_encrypt"("p_value" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_event"("p_workspace_id" "uuid", "p_voucher_id" "uuid", "p_type" "text", "p_result" "text", "p_guest_id" "uuid", "p_reservation_id" "uuid", "p_device_id" "uuid", "p_metadata" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_finish"("p_request_id" "uuid", "p_response" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_fix_b32"("p_value" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_hash"("p_kind" "text", "p_value" "text") FROM PUBLIC;



GRANT ALL ON TABLE "public"."voucher_batches" TO "service_role";



REVOKE ALL ON FUNCTION "private"."voucher_issue"("p_batch" "public"."voucher_batches", "p_category_prefix" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_lookup"("p_code" "text", "p_prefix" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_on_guest_insert"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_on_reservation_arrived"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_on_reservation_release"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_parse"("p_code" "text", "p_prefix" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_public_view"("v" "public"."vouchers") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_random_b32"("p_chars" integer) FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_require_developer"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_secret"("p_name" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_take_rate"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."voucher_valid_phone"("p_phone" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."calculate_menu_recipe_cost"("p_menu_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."calculate_menu_recipe_cost"("p_menu_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."calculate_menu_recipe_cost"("p_menu_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."calculate_wip_recipe_cost"("p_wip_recipe_id" "uuid", "p_path" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."calculate_wip_recipe_cost"("p_wip_recipe_id" "uuid", "p_path" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."calculate_wip_recipe_cost"("p_wip_recipe_id" "uuid", "p_path" "uuid"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."correct_guest_with_reason"("p_guest_id" "uuid", "p_guest_name" "text", "p_pack" integer, "p_phone" "text", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."default_workspace_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."default_workspace_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."default_workspace_id"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."end_user_monitoring_session"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."end_user_monitoring_session"() TO "service_role";
GRANT ALL ON FUNCTION "public"."end_user_monitoring_session"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."ensure_item_base_unit_conversion"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ensure_item_base_unit_conversion"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."has_workspace_role"("target_workspace_id" "uuid", "allowed_roles" "text"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."has_workspace_role"("target_workspace_id" "uuid", "allowed_roles" "text"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."has_workspace_role"("target_workspace_id" "uuid", "allowed_roles" "text"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."is_current_user_developer"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_current_user_developer"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_current_user_developer"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."is_workspace_member"("target_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_workspace_member"("target_workspace_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_workspace_member"("target_workspace_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_guest_status_change"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_guest_status_change"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_reservation_edit"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_reservation_edit"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_reservation_status_change"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_reservation_status_change"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."next_guest_ticket"("p_workspace_id" "uuid", "p_service_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."next_guest_ticket"("p_workspace_id" "uuid", "p_service_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."next_guest_ticket"("p_workspace_id" "uuid", "p_service_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."next_reservation_code"("p_workspace_id" "uuid", "p_service_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."next_reservation_code"("p_workspace_id" "uuid", "p_service_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."next_reservation_code"("p_workspace_id" "uuid", "p_service_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."prevent_base_conversion_delete"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."prevent_base_conversion_delete"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_workspace_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_device_id" "uuid", "p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_device_id" "uuid", "p_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."register_user_monitoring_session"("p_device_type" "text", "p_browser" "text", "p_operating_system" "text", "p_device_id" "uuid", "p_workspace_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."seat_guest_reservation"("p_reservation_id" "uuid", "p_table_label" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."seat_guest_reservation"("p_reservation_id" "uuid", "p_table_label" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_configure"("division" "uuid", "enabled" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_configure"("division" "uuid", "enabled" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_configure"("division" "uuid", "enabled" boolean) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_dashboard_read"("division" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_dashboard_read"("division" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_dashboard_read"("division" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_read"("division" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_read"("division" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_read"("division" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_reset_opening"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_reset_opening"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_reset_opening"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_target_catalog"("origin" "uuid", "destination" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_target_catalog"("origin" "uuid", "destination" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_target_catalog"("origin" "uuid", "destination" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_opname_write"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_opname_write"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "service_role";
GRANT ALL ON FUNCTION "public"."stock_opname_write"("division" "uuid", "expected_revision" bigint, "request" "uuid", "action" "text", "input" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."touch_user_monitoring_session"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."touch_user_monitoring_session"() TO "service_role";
GRANT ALL ON FUNCTION "public"."touch_user_monitoring_session"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."validate_item_price_snapshots"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_item_price_snapshots"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_item_unit_conversion"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_item_unit_conversion"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_menu_recipe_line"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_menu_recipe_line"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_wip_recipe_line"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_wip_recipe_line"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."voucher_batch_create"("p_workspace_id" "uuid", "p_category_id" "uuid", "p_template_version_id" "uuid", "p_quantity" integer, "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_batch_create"("p_workspace_id" "uuid", "p_category_id" "uuid", "p_template_version_id" "uuid", "p_quantity" integer, "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_request_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_batch_create"("p_workspace_id" "uuid", "p_category_id" "uuid", "p_template_version_id" "uuid", "p_quantity" integer, "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_request_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_batches_list"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_batches_list"("p_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_batches_list"("p_workspace_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_bind"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_reservation_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_bind"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_reservation_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_bind"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_reservation_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_categories_list"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_categories_list"("p_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_categories_list"("p_workspace_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_category_save"("p_workspace_id" "uuid", "p_id" "uuid", "p_name" "text", "p_prefix" "text", "p_is_active" boolean, "p_is_default_manual" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_category_save"("p_workspace_id" "uuid", "p_id" "uuid", "p_name" "text", "p_prefix" "text", "p_is_active" boolean, "p_is_default_manual" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_category_save"("p_workspace_id" "uuid", "p_id" "uuid", "p_name" "text", "p_prefix" "text", "p_is_active" boolean, "p_is_default_manual" boolean) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_detail"("p_voucher_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_detail"("p_voucher_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_detail"("p_voucher_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_for_guest"("p_workspace_id" "uuid", "p_guest_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_for_guest"("p_workspace_id" "uuid", "p_guest_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_for_guest"("p_workspace_id" "uuid", "p_guest_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_list"("p_workspace_id" "uuid", "p_status" "text", "p_category_id" "uuid", "p_batch_id" "uuid", "p_limit" integer, "p_offset" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_list"("p_workspace_id" "uuid", "p_status" "text", "p_category_id" "uuid", "p_batch_id" "uuid", "p_limit" integer, "p_offset" integer) TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_list"("p_workspace_id" "uuid", "p_status" "text", "p_category_id" "uuid", "p_batch_id" "uuid", "p_limit" integer, "p_offset" integer) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_preview"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_preview"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_preview"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_redeem"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_guest_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_redeem"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_guest_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_redeem"("p_workspace_id" "uuid", "p_code" "text", "p_prefix" "text", "p_guest_id" "uuid", "p_request_id" "uuid", "p_device_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_reveal"("p_voucher_ids" "uuid"[], "p_purpose" "text", "p_channel" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_reveal"("p_voucher_ids" "uuid"[], "p_purpose" "text", "p_channel" "text") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_reveal"("p_voucher_ids" "uuid"[], "p_purpose" "text", "p_channel" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_set_validity"("p_voucher_id" "uuid", "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_reason" "text", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_set_validity"("p_voucher_id" "uuid", "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_reason" "text", "p_request_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_set_validity"("p_voucher_id" "uuid", "p_valid_from" timestamp with time zone, "p_valid_until" timestamp with time zone, "p_reason" "text", "p_request_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_template_delete"("p_workspace_id" "uuid", "p_template_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_template_delete"("p_workspace_id" "uuid", "p_template_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_template_delete"("p_workspace_id" "uuid", "p_template_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_template_save"("p_workspace_id" "uuid", "p_template_id" "uuid", "p_name" "text", "p_image_path" "text", "p_image_width_px" integer, "p_image_height_px" integer, "p_print_width_cm" numeric, "p_print_height_cm" numeric, "p_qr_x_pct" numeric, "p_qr_y_pct" numeric, "p_qr_size_cm" numeric, "p_show_short_code" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_template_save"("p_workspace_id" "uuid", "p_template_id" "uuid", "p_name" "text", "p_image_path" "text", "p_image_width_px" integer, "p_image_height_px" integer, "p_print_width_cm" numeric, "p_print_height_cm" numeric, "p_qr_x_pct" numeric, "p_qr_y_pct" numeric, "p_qr_size_cm" numeric, "p_show_short_code" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_template_save"("p_workspace_id" "uuid", "p_template_id" "uuid", "p_name" "text", "p_image_path" "text", "p_image_width_px" integer, "p_image_height_px" integer, "p_print_width_cm" numeric, "p_print_height_cm" numeric, "p_qr_x_pct" numeric, "p_qr_y_pct" numeric, "p_qr_size_cm" numeric, "p_show_short_code" boolean) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_template_set_active"("p_template_id" "uuid", "p_is_active" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_template_set_active"("p_template_id" "uuid", "p_is_active" boolean) TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_template_set_active"("p_template_id" "uuid", "p_is_active" boolean) TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_template_version"("p_version_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_template_version"("p_version_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_template_version"("p_version_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_templates_list"("p_workspace_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_templates_list"("p_workspace_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_templates_list"("p_workspace_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_undo_redeem"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_undo_redeem"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_undo_redeem"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_void"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_void"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_void"("p_voucher_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."voucher_void_batch"("p_batch_id" "uuid", "p_reason" "text", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."voucher_void_batch"("p_batch_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."voucher_void_batch"("p_batch_id" "uuid", "p_reason" "text", "p_request_id" "uuid") TO "authenticated";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."divisions" TO "authenticated";
GRANT ALL ON TABLE "public"."divisions" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."guest_counters" TO "authenticated";
GRANT ALL ON TABLE "public"."guest_counters" TO "service_role";



GRANT SELECT,DELETE,UPDATE ON TABLE "public"."guest_status_history" TO "authenticated";
GRANT ALL ON TABLE "public"."guest_status_history" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."guests" TO "authenticated";
GRANT ALL ON TABLE "public"."guests" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."item_unit_conversions" TO "authenticated";
GRANT ALL ON TABLE "public"."item_unit_conversions" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."items" TO "authenticated";
GRANT ALL ON TABLE "public"."items" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."menu_recipe_lines" TO "authenticated";
GRANT ALL ON TABLE "public"."menu_recipe_lines" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."menus" TO "authenticated";
GRANT ALL ON TABLE "public"."menus" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."reservation_counters" TO "authenticated";
GRANT ALL ON TABLE "public"."reservation_counters" TO "service_role";



GRANT ALL ON TABLE "public"."reservation_edit_history" TO "service_role";
GRANT SELECT ON TABLE "public"."reservation_edit_history" TO "authenticated";



GRANT SELECT,DELETE,UPDATE ON TABLE "public"."reservation_status_history" TO "authenticated";
GRANT ALL ON TABLE "public"."reservation_status_history" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."reservations" TO "authenticated";
GRANT ALL ON TABLE "public"."reservations" TO "service_role";



GRANT ALL ON TABLE "public"."stock_opname_requests" TO "service_role";



GRANT ALL ON TABLE "public"."stock_opname_scopes" TO "service_role";
GRANT SELECT ON TABLE "public"."stock_opname_scopes" TO "authenticated";



GRANT ALL ON TABLE "public"."stock_opname_state" TO "service_role";
GRANT SELECT ON TABLE "public"."stock_opname_state" TO "authenticated";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."units" TO "authenticated";
GRANT ALL ON TABLE "public"."units" TO "service_role";



GRANT ALL ON TABLE "public"."user_monitoring_activity" TO "service_role";
GRANT SELECT ON TABLE "public"."user_monitoring_activity" TO "authenticated";



GRANT SELECT,USAGE ON SEQUENCE "public"."user_monitoring_activity_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."user_monitoring_activity_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."user_monitoring_sessions" TO "service_role";
GRANT SELECT ON TABLE "public"."user_monitoring_sessions" TO "authenticated";



GRANT ALL ON TABLE "public"."voucher_categories" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_events" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_rate_limits" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_redemptions" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_requests" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_template_versions" TO "service_role";



GRANT ALL ON TABLE "public"."voucher_templates" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."wip_recipe_lines" TO "authenticated";
GRANT ALL ON TABLE "public"."wip_recipe_lines" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."wip_recipes" TO "authenticated";
GRANT ALL ON TABLE "public"."wip_recipes" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."workspace_division_memberships" TO "authenticated";
GRANT ALL ON TABLE "public"."workspace_division_memberships" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."workspace_memberships" TO "authenticated";
GRANT ALL ON TABLE "public"."workspace_memberships" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."workspace_module_state" TO "authenticated";
GRANT ALL ON TABLE "public"."workspace_module_state" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."workspace_settings" TO "authenticated";
GRANT ALL ON TABLE "public"."workspace_settings" TO "service_role";



GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."workspaces" TO "authenticated";
GRANT ALL ON TABLE "public"."workspaces" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,USAGE ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







