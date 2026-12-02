-- Exercise both on-time and late month-end counts without keeping any fixture.
BEGIN;
DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 division uuid;
 now_month date := date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta')::date;
 month_start date := (now_month - interval '1 month')::date;
 prior_month date := (month_start - interval '1 month')::date;
 count_date date;
 production_request uuid;
 void_request uuid;
 receipt jsonb;
 void_input jsonb;
 snapshot jsonb := '{
  "active_scope_id":"test",
  "masterItems":[{"id":"a","nama_barang":"Gula","scope_id":"test","status":"active","satuan_dasar":"GR",
                  "konversi_satuan":[{"unit":"GR","factor":1}],"harga_per_satuan_dasar":10}],
  "wips":[{"id":"x","nama_wip":"Sirup","scope_id":"test","status":"active","satuan_hasil":"GR","hasil_per_batch":5}],
  "wipRecipeLines":[{"wip_id":"x","component_type":"material","item_id":"a","unit_input":"GR","qty_input":2}]
 }';
 response jsonb;
 opening jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(actor);
 INSERT INTO public.profiles(id,role) VALUES(actor,'admin');
 INSERT INTO public.workspaces(id,name) VALUES(workspace,'Production cancellation fixture');
 INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES(workspace,actor,'division_admin');
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 FOR count_date IN SELECT unnest(ARRAY[month_start-1,month_start+2]) LOOP
  division := gen_random_uuid();
  production_request := gen_random_uuid();
  void_request := gen_random_uuid();
  INSERT INTO public.divisions(id,workspace_id,name,is_active) VALUES(division,workspace,'Bar '||count_date,true);
  INSERT INTO public.workspace_division_memberships(workspace_id,user_id,division_id) VALUES(workspace,actor,division);
  INSERT INTO public.stock_opname_scopes(division_id,workspace_id,enabled) VALUES(division,workspace,true);
  INSERT INTO public.workspace_module_state(workspace_id,division_id,module_key,payload)
  VALUES(workspace,division,'master_data:'||division,snapshot);

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.stock_opname_write(division,0,gen_random_uuid(),'initial',
   jsonb_build_object('date',prior_month,'counts','{"m:a":{"qty":"20","unit":"GR"},"w:x":{"qty":"0","unit":"GR"}}'::jsonb));
  PERFORM public.stock_opname_write(division,1,gen_random_uuid(),'close',
   jsonb_build_object('month',prior_month,'date',count_date,'counts','{"m:a":{"qty":"20","unit":"GR"},"w:x":{"qty":"0","unit":"GR"}}'::jsonb));
  receipt := public.stock_opname_write(division,2,production_request,'save',
   jsonb_build_object('type','production','start',month_start,'end',month_start,'lines','[{"key":"w:x","qty":"1"}]'::jsonb));
  opening := receipt->'state'->'periods'->1->'opening';
  IF (opening->>'m:a')::numeric IS DISTINCT FROM (CASE WHEN count_date>=month_start THEN 22 ELSE 20 END)
  OR (opening->>'w:x')::numeric IS DISTINCT FROM (CASE WHEN count_date>=month_start THEN -5 ELSE 0 END) THEN
   RAISE EXCEPTION 'Production did not retain the expected opening normalization';
  END IF;
  void_input := jsonb_build_object('id',production_request);
  response := public.stock_opname_write(division,3,void_request,'void',void_input);
  IF response->'state'->'documents'->0->>'void' IS DISTINCT FROM 'true'
  OR response->'state'->'documents'->0->'postings' IS DISTINCT FROM receipt->'state'->'documents'->0->'postings'
  OR (response->'state'->'periods'->1->'opening'->>'m:a')::numeric IS DISTINCT FROM 20
  OR (response->'state'->'periods'->1->'opening'->>'w:x')::numeric IS DISTINCT FROM 0
  OR (response->'balance'->>'m:a')::numeric IS DISTINCT FROM 20
  OR (response->'balance'->>'w:x')::numeric IS DISTINCT FROM 0 THEN
   RAISE EXCEPTION 'Cancellation changed history or did not restore stocks';
  END IF;
  IF public.stock_opname_write(division,3,void_request,'void',void_input) IS DISTINCT FROM response THEN
   RAISE EXCEPTION 'Same cancellation request was not idempotent';
  END IF;
  EXECUTE 'RESET ROLE';
 END LOOP;
END;
$test$;
ROLLBACK;
