DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '1s', true);
PERFORM pg_advisory_xact_lock(193722, 1);

CREATE FUNCTION private.so_catalog_snapshot(doc jsonb, snapshots jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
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

CREATE FUNCTION private.so_expand_catalog_snapshots(state jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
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

-- Patches preserve the installed function owners, grants and unrelated fixes.
CREATE FUNCTION private.so_patch_catalog_snapshot_storage(install boolean) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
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
$$;

REVOKE ALL ON FUNCTION private.so_catalog_snapshot(jsonb,jsonb),
  private.so_expand_catalog_snapshots(jsonb), private.so_patch_catalog_snapshot_storage(boolean)
  FROM PUBLIC, anon, authenticated, service_role;

PERFORM private.so_patch_catalog_snapshot_storage(true);

DECLARE
  ledger record;
  documents jsonb;
  snapshots jsonb;
  packed jsonb;
BEGIN
  FOR ledger IN SELECT division_id, payload FROM public.stock_opname_state ORDER BY division_id FOR UPDATE LOOP
    IF ledger.payload ? 'catalog_snapshots' OR EXISTS (
      SELECT FROM jsonb_array_elements(ledger.payload->'documents') doc WHERE doc ? 'catalog_snapshot_ref'
    ) THEN
      RAISE EXCEPTION 'Format katalog historis Stock Opname sudah berubah.';
    END IF;
    WITH entries AS MATERIALIZED (
      SELECT doc, ord, CASE WHEN jsonb_typeof(doc->'catalog_snapshot')='object'
        THEN encode(sha256(convert_to((doc->'catalog_snapshot')::text,'UTF8')),'hex') END AS ref
      FROM jsonb_array_elements(ledger.payload->'documents') WITH ORDINALITY AS history(doc, ord)
    )
    SELECT jsonb_agg(CASE WHEN ref IS NOT NULL
        THEN (doc - 'catalog_snapshot') || jsonb_build_object('catalog_snapshot_ref', ref)
        ELSE doc END ORDER BY ord),
      jsonb_object_agg(ref, doc->'catalog_snapshot') FILTER (WHERE ref IS NOT NULL)
    INTO documents, snapshots FROM entries;
    IF snapshots IS NULL THEN CONTINUE; END IF;
    packed := jsonb_set(ledger.payload, '{documents}', documents)
      || jsonb_build_object('catalog_snapshots', snapshots);
    IF private.so_expand_catalog_snapshots(packed) IS DISTINCT FROM ledger.payload THEN
      RAISE EXCEPTION 'Katalog historis Stock Opname tidak dapat dipulihkan persis.';
    END IF;
    UPDATE public.stock_opname_state SET payload = packed WHERE division_id = ledger.division_id;
  END LOOP;
END;
END;
$migration$;
