-- Run against the migrated schema in an isolated test database.
BEGIN;
DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 division uuid := gen_random_uuid();
 other_division uuid := gen_random_uuid();
 request_id uuid := gen_random_uuid();
 day text := to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYY-MM-01');
 snapshot jsonb := '{
  "active_scope_id":"test",
  "masterItems":[{"id":"a","nama_barang":"Gula","scope_id":"test","status":"active","satuan_dasar":"GR",
                  "konversi_satuan":[{"unit":"GR","factor":1}],"harga_per_satuan_dasar":10}],
  "menus":[{"id":"coffee","nama_menu":"Kopi lama","scope_id":"test","status":"active"}],
  "menuRecipeLines":[{"menu_id":"coffee","component_type":"material","item_id":"a","unit_input":"GR","qty_input":2},
                     {"menu_id":"coffee","component_type":"material","item_id":"a","unit_input":"GR","qty_input":3}]
 }';
 response jsonb;
 stored jsonb;
 history jsonb;
 sale jsonb;
 payload jsonb;
 using_references boolean;
BEGIN
 INSERT INTO auth.users(id) VALUES(actor);
 INSERT INTO public.profiles(id,role) VALUES(actor,'admin');
 INSERT INTO public.workspaces(id,name) VALUES(workspace,'Compact response fixture');
 INSERT INTO public.divisions(id,workspace_id,name,is_active)
 VALUES(division,workspace,'Bar',true),(other_division,workspace,'Other',true);
 INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES(workspace,actor,'division_admin');
 INSERT INTO public.workspace_division_memberships(workspace_id,user_id,division_id) VALUES(workspace,actor,division);
 INSERT INTO public.stock_opname_scopes(division_id,workspace_id,enabled)
 VALUES(division,workspace,true),(other_division,workspace,true);
 INSERT INTO public.workspace_module_state(workspace_id,division_id,module_key,payload)
 VALUES(workspace,division,'master_data:'||division,snapshot);
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';

 response := public.stock_opname_read(division);
 IF response->'state' IS DISTINCT FROM '{"periods":[],"documents":[]}'::jsonb THEN
  RAISE EXCEPTION 'Empty state changed';
 END IF;

 BEGIN
  PERFORM public.stock_opname_read(other_division);
  RAISE EXCEPTION 'Cross-division RPC unexpectedly allowed';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Akses Stock Opname ditolak.' THEN RAISE; END IF;
 END;

 response := public.stock_opname_write(division,0,gen_random_uuid(),'initial',
  jsonb_build_object('date',day,'counts','{"m:a":{"qty":"20","unit":"GR"}}'::jsonb));
 payload := jsonb_build_object('type','receipt','start',day,'end',day,
  'lines','[{"key":"m:a","qty":"2","unit":"GR","invoice_total":"40"}]'::jsonb);
 response := public.stock_opname_write(division,1,request_id,'save',payload);
 IF (response->>'revision')::integer IS DISTINCT FROM 2
 OR (response->'balance'->>'m:a')::integer IS DISTINCT FROM 22
 OR (response->'state'->'documents'->0 ? 'catalog_snapshot')
 OR response->'state'->'documents'->0->'lines' IS DISTINCT FROM payload->'lines' THEN
  RAISE EXCEPTION 'Receipt response lost ledger fields or included full catalog';
 END IF;
 IF public.stock_opname_write(division,1,request_id,'save',payload) IS DISTINCT FROM response THEN
  RAISE EXCEPTION 'Retry changed revision or transaction';
 END IF;

 payload := jsonb_build_object('type','sales','start',day,'end',day,
  'lines','[{"key":"s:coffee","qty":"1"}]'::jsonb);
 response := public.stock_opname_write(division,2,gen_random_uuid(),'save',payload);
 history := response->'state'->'documents';
 sale := history->1;
 IF sale->'catalog_snapshot' IS DISTINCT FROM
    jsonb_build_object('menus',snapshot->'menus','menuRecipeLines',snapshot->'menuRecipeLines')
 OR sale->'postings'->0->>'qty' IS DISTINCT FROM '-2'
 OR sale->'postings'->1->>'qty' IS DISTINCT FROM '-3'
 OR history->0->>'id' IS DISTINCT FROM request_id::text THEN
  RAISE EXCEPTION 'Sales history or ledger ordering changed';
 END IF;

 EXECUTE 'RESET ROLE';
 SELECT s.payload INTO stored FROM public.stock_opname_state s WHERE s.division_id = division;
 using_references := to_regprocedure('private.so_expand_catalog_snapshots(jsonb)') IS NOT NULL;
 IF using_references THEN
  IF jsonb_typeof(stored->'catalog_snapshots') IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(stored->'catalog_snapshots')) <> 2
    OR EXISTS (SELECT FROM jsonb_array_elements(stored->'documents') doc
               WHERE NOT (doc ? 'catalog_snapshot_ref') OR doc ? 'catalog_snapshot')
    OR response->'state' ? 'catalog_snapshots'
    OR EXISTS (SELECT FROM jsonb_array_elements(history) doc WHERE doc ? 'catalog_snapshot_ref')
    OR has_function_privilege('authenticated','private.so_catalog_snapshot(jsonb,jsonb)','execute')
    OR has_function_privilege('authenticated','private.so_patch_catalog_snapshot_storage(boolean)','execute') THEN
   RAISE EXCEPTION 'Snapshot storage leaked through the RPC or RPC helper grants';
  END IF;
  stored := private.so_expand_catalog_snapshots(stored);
 END IF;
 EXECUTE 'SET LOCAL ROLE authenticated';
 history := public.stock_opname_dashboard_read(division)->'state';
 EXECUTE 'RESET ROLE';
 IF history ? 'catalog_snapshots' OR history->'documents' IS DISTINCT FROM response->'state'->'documents' THEN
  RAISE EXCEPTION 'Dashboard changed historical sales details or exposed storage fields';
 END IF;
 IF stored->'documents'->0->'catalog_snapshot' IS DISTINCT FROM snapshot
 OR (stored->'documents'->1->'catalog_snapshot'->'masterItems'->0->>'harga_per_satuan_dasar')::numeric IS DISTINCT FROM 20 THEN
  RAISE EXCEPTION 'Stored snapshots or invoice price changed unexpectedly';
 END IF;
 IF (stored #> '{documents,1}') - 'catalog_snapshot'::text IS DISTINCT FROM (sale - 'catalog_snapshot'::text)
 OR (stored - 'documents'::text) IS DISTINCT FROM ((response->'state') - 'documents'::text) THEN
  RAISE EXCEPTION 'Unexpected fields stripped from RPC view';
 END IF;

 -- Edit from the saved recipe even after the current catalog has a different recipe.
 UPDATE public.workspace_module_state m
 SET payload = jsonb_set(m.payload,'{menuRecipeLines,0,qty_input}','99')
 WHERE m.division_id = division;
 EXECUTE 'SET LOCAL ROLE authenticated';
 response := public.stock_opname_write(division,3,gen_random_uuid(),'save',
  payload || jsonb_build_object('id',sale->>'id','edit_version',coalesce(sale->>'edit_version','0')));
 IF response->'state'->'documents'->1->'postings' IS DISTINCT FROM sale->'postings' THEN
  RAISE EXCEPTION 'Edit stopped using the full historical catalog';
 END IF;
 response := public.stock_opname_write(division,4,gen_random_uuid(),'void',jsonb_build_object('id',request_id));
 IF response->'state'->'documents'->0->>'void' IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION 'Cancellation status missing';
 END IF;
 EXECUTE 'RESET ROLE';
 UPDATE public.stock_opname_state s SET payload = jsonb_set(s.payload,'{periods,0,status}','"reopened"')
 WHERE s.division_id = division;
 EXECUTE 'SET LOCAL ROLE authenticated';
 response := public.stock_opname_reset_opening(division,5,gen_random_uuid(),'reset','{}');
 IF response->'state'->'periods'->0->>'status' IS DISTINCT FROM 'opening_pending'
 OR (response->'state'->'documents'->0 ? 'catalog_snapshot') THEN
  RAISE EXCEPTION 'Opening reset did not return the compact view';
 END IF;
 response := public.stock_opname_reset_opening(division,6,gen_random_uuid(),'confirm',
  '{"counts":{"m:a":{"qty":"25","unit":"GR"}}}');
 IF (response->'state'->'periods'->0->'opening'->>'m:a')::numeric IS DISTINCT FROM 25
 OR response->'state'->'documents'->1->'catalog_snapshot' IS DISTINCT FROM sale->'catalog_snapshot' THEN
  RAISE EXCEPTION 'Opening confirmation lost historical sales details';
 END IF;
 EXECUTE 'RESET ROLE';
 IF using_references THEN
  UPDATE public.workspace_module_state m SET payload = snapshot WHERE m.division_id = division;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.stock_opname_write(division,7,gen_random_uuid(),'save',
    jsonb_build_object('type','receipt','start',day,'end',day,
      'lines','[{"key":"m:a","qty":"2","unit":"GR"}]'::jsonb,'_ack_only',true));
  EXECUTE 'RESET ROLE';
  SELECT s.payload INTO stored FROM public.stock_opname_state s WHERE s.division_id = division;
  IF (SELECT count(*) FROM jsonb_object_keys(stored->'catalog_snapshots')) <> 2
    OR stored #>> '{documents,0,catalog_snapshot_ref}' IS DISTINCT FROM stored #>> '{documents,2,catalog_snapshot_ref}' THEN
   RAISE EXCEPTION 'Receipt with the same catalog did not reuse its snapshot';
  END IF;
 END IF;
 IF has_function_privilege('anon','public.stock_opname_read(uuid)','execute')
 OR has_function_privilege('anon','public.stock_opname_write(uuid,bigint,uuid,text,jsonb)','execute')
 OR has_function_privilege('anon','private.so_view(uuid)','execute') THEN
  RAISE EXCEPTION 'Anonymous RPC access';
 END IF;
END;
$test$;
ROLLBACK;
