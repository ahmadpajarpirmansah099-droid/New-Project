-- Keep full catalog snapshots in the ledger for server-side corrections.
-- The existing RPCs share this read model. Sales history and Excel use only
-- the saved menu list and menu recipe ordering.
CREATE OR REPLACE FUNCTION private.so_view(d uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
 st public.stock_opname_state%ROWTYPE;
 c jsonb;
 p jsonb;
 targets jsonb;
 months jsonb;
 response_state jsonb;
 response_documents jsonb;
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

 response_state := coalesce(st.payload,'{"periods":[],"documents":[]}');
 IF jsonb_typeof(response_state->'documents') = 'array' THEN
  SELECT coalesce(jsonb_agg(
   (doc - 'catalog_snapshot') ||
   CASE WHEN doc->>'type' = 'sales' AND jsonb_typeof(doc->'catalog_snapshot') = 'object' THEN
    jsonb_build_object('catalog_snapshot', jsonb_build_object(
     'menus', coalesce(doc->'catalog_snapshot'->'menus', '[]'::jsonb),
     'menuRecipeLines', coalesce(doc->'catalog_snapshot'->'menuRecipeLines', '[]'::jsonb)
    ))
   ELSE '{}'::jsonb END
   ORDER BY doc_order
  ), '[]'::jsonb) INTO response_documents
  FROM jsonb_array_elements(response_state->'documents') WITH ORDINALITY AS history(doc, doc_order);

  response_state := jsonb_set(response_state, '{documents}', response_documents);
 END IF;

 RETURN jsonb_build_object(
  'state',response_state,'revision',coalesce(st.revision,0),
  'catalog',private.so_catalog_rows(c),
  'balance',private.so_balances(coalesce(st.payload,'{}'),coalesce(p,'{}')),
  'targets',targets,
  'month',case when p is null then null else to_char((p->>'start')::date,'YYYY-MM') end,
  'months',months
 );
END;
$$;
