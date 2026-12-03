-- Run with the fast acknowledgment migration in an isolated test database.
BEGIN;
DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 division uuid := gen_random_uuid();
 other_division uuid := gen_random_uuid();
 request_id uuid := gen_random_uuid();
 day text := to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYY-MM-01');
 counts jsonb := '{"counts":{"m:a":{"qty":"20","unit":"GR"}},"_ack_only":true}';
 payload jsonb;
 response jsonb;
 current_state jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(actor);
 INSERT INTO public.profiles(id,role) VALUES(actor,'admin');
 INSERT INTO public.workspaces(id,name) VALUES(workspace,'Stock Opname acknowledgment fixture');
 INSERT INTO public.divisions(id,workspace_id,name,is_active)
 VALUES(division,workspace,'Bar',true),(other_division,workspace,'Other',true);
 INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES(workspace,actor,'division_admin');
 INSERT INTO public.workspace_division_memberships(workspace_id,user_id,division_id) VALUES(workspace,actor,division);
 INSERT INTO public.stock_opname_scopes(division_id,workspace_id,enabled)
 VALUES(division,workspace,true),(other_division,workspace,true);
 INSERT INTO public.workspace_module_state(workspace_id,division_id,module_key,payload)
 VALUES(workspace,division,'master_data:'||division,'{
  "active_scope_id":"test",
  "masterItems":[{"id":"a","nama_barang":"Gula","scope_id":"test","status":"active","satuan_dasar":"GR",
                  "konversi_satuan":[{"unit":"GR","factor":1}],"harga_per_satuan_dasar":10}]
 }');
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';

 response := public.stock_opname_write(division,0,gen_random_uuid(),'initial',counts || jsonb_build_object('date',day));
 IF response IS DISTINCT FROM '{"revision":1,"write_confirmed":true}'::jsonb THEN
  RAISE EXCEPTION 'Initial Stock Awal acknowledgment did not advance revision';
 END IF;

 payload := jsonb_build_object('type','expense','category','Waste','start',day,'end',day,'_ack_only',true,
  'lines','[{"key":"m:a","qty":"2","unit":"GR"}]'::jsonb);
 BEGIN
  PERFORM public.stock_opname_write(other_division,0,gen_random_uuid(),'save',payload);
  RAISE EXCEPTION 'Cross-division write unexpectedly allowed';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Akses Stock Opname ditolak.' THEN RAISE; END IF;
 END;
 response := public.stock_opname_write(division,1,request_id,'save',payload);
 IF response IS DISTINCT FROM '{"revision":2,"write_confirmed":true}'::jsonb OR
  public.stock_opname_write(division,1,request_id,'save',payload) IS DISTINCT FROM response THEN
  RAISE EXCEPTION 'New write or idempotent retry returned an unexpected acknowledgment';
 END IF;
 current_state := public.stock_opname_read(division);
 IF current_state->>'revision' IS DISTINCT FROM '2'
 OR current_state->'balance'->>'m:a' IS DISTINCT FROM '18'
 OR jsonb_array_length(current_state->'state'->'documents') IS DISTINCT FROM 1
 OR current_state->'state'->'documents'->0->>'id' IS DISTINCT FROM request_id::text THEN
  RAISE EXCEPTION 'Acknowledged write was lost or applied twice';
 END IF;

 EXECUTE 'RESET ROLE';
 UPDATE public.stock_opname_state s SET payload=jsonb_set(s.payload,'{periods,0,status}','"reopened"') WHERE s.division_id=division;
 EXECUTE 'SET LOCAL ROLE authenticated';
 request_id := gen_random_uuid();
 response := public.stock_opname_reset_opening(division,2,request_id,'reset','{"_ack_only":true}');
 IF response IS DISTINCT FROM '{"revision":3,"write_confirmed":true}'::jsonb OR
  public.stock_opname_reset_opening(division,2,request_id,'reset','{"_ack_only":true}') IS DISTINCT FROM response THEN
  RAISE EXCEPTION 'Stock Awal reset or its retry returned an unexpected acknowledgment';
 END IF;
 response := public.stock_opname_reset_opening(division,3,gen_random_uuid(),'confirm',counts);
 IF response IS DISTINCT FROM '{"revision":4,"write_confirmed":true}'::jsonb THEN
  RAISE EXCEPTION 'Stock Awal confirmation did not advance revision';
 END IF;
 current_state := public.stock_opname_read(division);
 IF current_state->>'revision' IS DISTINCT FROM '4' OR current_state->'balance'->>'m:a' IS DISTINCT FROM '18' THEN
  RAISE EXCEPTION 'Fresh read did not reflect Stock Awal confirmation';
 END IF;

 response := public.stock_opname_write(division,4,gen_random_uuid(),'void',jsonb_build_object('id',current_state->'state'->'documents'->0->>'id'));
 IF response->'state'->'documents'->0->>'void' IS DISTINCT FROM 'true' OR response->>'revision' IS DISTINCT FROM '5' THEN
  RAISE EXCEPTION 'Legacy write did not return the full view';
 END IF;
 response := public.stock_opname_write(division,5,gen_random_uuid(),'close',
  counts || jsonb_build_object('month',day,'date',day));
 IF response IS DISTINCT FROM '{"revision":6,"write_confirmed":true}'::jsonb OR
  public.stock_opname_write(division,6,gen_random_uuid(),'activate','{"_ack_only":true}') IS DISTINCT FROM response THEN
  RAISE EXCEPTION 'Period close or no-op activation returned an unexpected acknowledgment';
 END IF;
 EXECUTE 'RESET ROLE';
 IF has_function_privilege('anon','private.so_write_result(uuid,boolean)','execute')
 OR has_function_privilege('authenticated','private.so_write_result(uuid,boolean)','execute') THEN
  RAISE EXCEPTION 'Internal acknowledgment helper unexpectedly exposed';
 END IF;
END;
$test$;
ROLLBACK;
