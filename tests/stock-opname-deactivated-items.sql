-- A deactivated item leaves Stock Opname at once, also with stock left. Made-up data, rolled back.
create function pg_temp.keys(rows jsonb) returns text language sql as
 $$ select coalesce(string_agg(value->>'key',' ' order by value->>'key'),'') from jsonb_array_elements(rows) $$;
create function pg_temp.counts(qty jsonb) returns jsonb language sql as
 $$ select coalesce(jsonb_object_agg(key,jsonb_build_object('qty',value,'unit','GR')),'{}') from jsonb_each_text(qty) $$;
create function pg_temp.write(d uuid,action text,input jsonb) returns void language sql as
 $$ select private.so_mutate(d,coalesce((select revision from public.stock_opname_state where division_id=d),0),gen_random_uuid(),action,input) $$;
create function pg_temp.reset_opening(d uuid,action text,input jsonb) returns void language sql as
 $$ select private.so_reset_opening(d,(select revision from public.stock_opname_state where division_id=d),gen_random_uuid(),action,input) $$;
create function pg_temp.period(d uuid,n int) returns jsonb language sql as
 $$ select payload->'periods'->n from public.stock_opname_state where division_id=d $$;

DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 bar uuid := gen_random_uuid();
 dapur uuid := gen_random_uuid();
 d uuid;
 p jsonb;
 receipt jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(actor);
 INSERT INTO public.profiles(id,role) VALUES(actor,'admin');
 INSERT INTO public.workspaces(id,name) VALUES(workspace,'Kopi Contoh');
 INSERT INTO public.divisions(id,workspace_id,name,is_active) VALUES(bar,workspace,'Bar',true),(dapur,workspace,'Dapur',true);
 INSERT INTO public.workspace_memberships(workspace_id,user_id,role) VALUES(workspace,actor,'division_admin');
 INSERT INTO public.workspace_division_memberships(workspace_id,user_id,division_id) VALUES(workspace,actor,bar),(workspace,actor,dapur);
 INSERT INTO public.stock_opname_scopes(division_id,workspace_id,enabled) VALUES(bar,workspace,true),(dapur,workspace,true);
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 FOREACH d IN ARRAY ARRAY[bar,dapur] LOOP
  INSERT INTO public.workspace_module_state(workspace_id,division_id,module_key,payload) VALUES(workspace,d,'master_data:'||d,'{
   "active_scope_id":"s",
   "masterItems":[
    {"id":"a","nama_barang":"Gula","status":"active","scope_id":"s","satuan_dasar":"GR","konversi_satuan":[{"unit":"GR","factor":1}],"harga_per_satuan_dasar":10},
    {"id":"b","nama_barang":"Sirup Lama","status":"active","scope_id":"s","satuan_dasar":"GR","konversi_satuan":[{"unit":"GR","factor":1}],"harga_per_satuan_dasar":10}],
   "wips":[{"id":"x","nama_wip":"WIP Lama","status":"active","scope_id":"s","hasil_per_batch":10,"satuan_hasil":"GR"}],
   "wipRecipeLines":[{"wip_id":"x","component_type":"material","item_id":"a","unit_input":"GR","qty_input":1}],
   "menus":[{"id":"k","nama_menu":"Menu Lama","status":"active","scope_id":"s"}],
   "menuRecipeLines":[{"menu_id":"k","component_type":"material","item_id":"a","unit_input":"GR","qty_input":2}]}');
  PERFORM pg_temp.write(d,'initial',jsonb_build_object('date','2026-10-01','counts',pg_temp.counts('{"m:a":100,"m:b":50,"w:x":5}')));
 END LOOP;
 PERFORM pg_temp.write(bar,'save','{"type":"receipt","start":"2026-10-02","end":"2026-10-02","lines":[{"key":"m:b","qty":"5","unit":"GR"}]}');
 UPDATE public.workspace_module_state
 SET payload=jsonb_set(jsonb_set(jsonb_set(payload,'{masterItems,1,status}','"inactive"'),'{wips,0,status}','"inactive"'),'{menus,0,status}','"inactive"')
 WHERE division_id IN (bar,dapur);

 -- An older transaction with a deactivated item can still be corrected.
 SELECT payload->'documents'->0 INTO receipt FROM public.stock_opname_state WHERE division_id=bar;
 PERFORM pg_temp.write(bar,'save',jsonb_build_object('id',receipt->>'id','edit_version',receipt->>'edit_version','type','receipt',
  'start','2026-10-02','end','2026-10-02','lines','[{"key":"m:b","qty":"7","unit":"GR"}]'::jsonb));

 -- The month closes without a count for them, and the next month starts without them.
 PERFORM pg_temp.write(bar,'close',jsonb_build_object('month','2026-10-01','date','2026-10-31','counts',pg_temp.counts('{"m:a":90}')));
 p:=pg_temp.period(bar,0);
 IF pg_temp.keys(p->'result')<>'m:a' OR pg_temp.keys(p->'catalog')<>'m:a' THEN
  RAISE EXCEPTION 'October still holds deactivated items: % / %',pg_temp.keys(p->'result'),pg_temp.keys(p->'catalog');
 END IF;
 p:=pg_temp.period(bar,1);
 IF pg_temp.keys(p->'opening_catalog')<>'m:a' OR p->'opening' IS DISTINCT FROM '{"m:a":90}'::jsonb THEN
  RAISE EXCEPTION 'November starts with deactivated items: % / %',pg_temp.keys(p->'opening_catalog'),p->'opening';
 END IF;

 -- An active item cannot be skipped.
 BEGIN
  PERFORM pg_temp.write(bar,'close','{"month":"2026-11-01","date":"2026-11-30","counts":{}}');
  RAISE EXCEPTION 'November closed without counting an active item';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Jumlah/harga harus berupa angka nonnegatif.' THEN RAISE; END IF;
 END;

 -- A page that still sends a count keeps the item in that month: a correction, or a page opened before the deactivation.
 PERFORM pg_temp.write(bar,'reopen','{"month":"2026-10-01"}');
 PERFORM pg_temp.write(bar,'close',jsonb_build_object('month','2026-10-01','date','2026-10-31','counts',pg_temp.counts('{"m:a":90,"m:b":0}')));
 p:=pg_temp.period(bar,0);
 IF pg_temp.keys(p->'result')<>'m:a m:b' OR (p->'result'->1->>'variance')::numeric IS DISTINCT FROM -57 THEN
  RAISE EXCEPTION 'A counted item lost its result: %',p->'result';
 END IF;
 PERFORM pg_temp.write(bar,'reopen','{"month":"2026-10-01"}');
 PERFORM pg_temp.write(bar,'close',jsonb_build_object('month','2026-10-01','date','2026-10-31','counts',pg_temp.counts('{"m:a":90}')));
 IF pg_temp.keys(pg_temp.period(bar,0)->'catalog')<>'m:a' THEN
  RAISE EXCEPTION 'The list saved with October brought the item back';
 END IF;

 -- Refilling the first Stock Awal follows the same rule, and still refuses a count for an unknown item.
 UPDATE public.stock_opname_state SET payload=jsonb_set(payload,'{periods,0,status}','"reopened"') WHERE division_id=dapur;
 PERFORM pg_temp.reset_opening(dapur,'reset','{}');
 PERFORM pg_temp.reset_opening(dapur,'confirm',jsonb_build_object('counts',pg_temp.counts('{"m:a":25,"m:b":3}')));
 IF pg_temp.period(dapur,0)->'opening' IS DISTINCT FROM '{"m:a":25,"m:b":3}'::jsonb THEN
  RAISE EXCEPTION 'A counted item left the Stock Awal: %',pg_temp.period(dapur,0)->'opening';
 END IF;
 PERFORM pg_temp.reset_opening(dapur,'reset','{}');
 PERFORM pg_temp.reset_opening(dapur,'confirm',jsonb_build_object('counts',pg_temp.counts('{"m:a":25}')));
 p:=pg_temp.period(dapur,0);
 IF p->'opening' IS DISTINCT FROM '{"m:a":25}'::jsonb OR pg_temp.keys(p->'opening_catalog')<>'m:a' THEN
  RAISE EXCEPTION 'Stock Awal still holds deactivated items: % / %',p->'opening',pg_temp.keys(p->'opening_catalog');
 END IF;
 PERFORM pg_temp.reset_opening(dapur,'reset','{}');
 BEGIN
  PERFORM pg_temp.reset_opening(dapur,'confirm',jsonb_build_object('counts',pg_temp.counts('{"m:a":25,"m:zzz":1}')));
  RAISE EXCEPTION 'Stock Awal accepted an unknown item';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Daftar Stock Awal tidak cocok dengan master.' THEN RAISE; END IF;
 END;
END;
$test$;
