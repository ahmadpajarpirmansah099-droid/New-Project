-- Run after the baseline and 20261217100000_stock_opname_move_as_category.sql. Everything is rolled back.
\set ON_ERROR_STOP on
begin;
do $$
declare
 u uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
 move_id uuid:=gen_random_uuid(); transfer_id uuid:=gen_random_uuid(); day date:=date_trunc('month',now() at time zone 'Asia/Jakarta')::date;
 v jsonb; doc jsonb; other_before jsonb;
begin
 insert into auth.users(id) values(u);
 insert into public.profiles(id,role) values(u,'admin');
 insert into public.workspaces(id,name) values(w,'Uji Move sebagai kategori');
 insert into public.divisions(id,workspace_id,name,is_active) values(d,w,'Bar',true),(other,w,'Dapur',true);
 insert into public.workspace_memberships(workspace_id,user_id,role) values(w,u,'division_admin');
 insert into public.workspace_division_memberships(workspace_id,user_id,division_id) values(w,u,d),(w,u,other);
 insert into public.stock_opname_scopes(division_id,workspace_id,enabled) values(d,w,true),(other,w,true);
 insert into public.workspace_module_state(workspace_id,division_id,module_key,payload)
 select w,x,'master_data:'||x,'{
  "active_scope_id":"test","masterItems":[{"id":"a","scope_id":"test","status":"active","nama_barang":"Susu",
  "satuan_dasar":"ML","konversi_satuan":[{"unit":"ML","factor":1}],"harga_per_satuan_dasar":2}],
  "wips":[],"menus":[],"wipRecipeLines":[],"menuRecipeLines":[]
 }'::jsonb from unnest(array[d,other]) x;

 perform set_config('request.jwt.claim.sub',u::text,true);
 execute 'set local role authenticated';
 perform public.stock_opname_write(other,0,gen_random_uuid(),'initial',
  jsonb_build_object('date',day,'counts','{"m:a":{"qty":"5","unit":"ML"}}'::jsonb));
 other_before:=public.stock_opname_read(other);
 v:=public.stock_opname_write(d,0,gen_random_uuid(),'initial',
  jsonb_build_object('date',day,'counts','{"m:a":{"qty":"20","unit":"ML"}}'::jsonb));

 -- A Move without a destination is an ordinary Barang Keluar, and its keterangan stays on the lines.
 v:=public.stock_opname_write(d,(v->>'revision')::bigint,move_id,'save',jsonb_build_object(
  'type','expense','category','Move','start',day,'end',day,
  'lines','[{"key":"m:a","qty":"3","unit":"ML","note":"Ke dapur"}]'::jsonb));
 select value into doc from jsonb_array_elements(v->'state'->'documents') where value->>'id'=move_id::text;
 if doc ? 'target' or doc#>>'{lines,0,note}' is distinct from 'Ke dapur' or (v->'balance'->>'m:a')::numeric<>17 then
  raise exception 'Move without a destination was not saved as a plain Barang Keluar: % / balance %',doc,v->'balance';
 end if;
 if public.stock_opname_read(other) is distinct from other_before then
  raise exception 'A Move without a destination changed another division';
 end if;

 -- Only a Move with a destination can get a Move adjustment.
 begin
  perform public.stock_opname_write(d,(v->>'revision')::bigint,gen_random_uuid(),'adjust_move',jsonb_build_object('id',move_id));
  raise exception 'A Move without a destination accepted a Move adjustment';
 exception when raise_exception then
  if sqlerrm<>'Pilih transaksi Move asal.' then raise; end if;
 end;

 -- Its category can change like any other Barang Keluar.
 v:=public.stock_opname_write(d,(v->>'revision')::bigint,gen_random_uuid(),'save',jsonb_build_object(
  'id',move_id,'edit_version',doc->>'edit_version','type','expense','category','Waste','start',day,'end',day,
  'lines','[{"key":"m:a","qty":"3","unit":"ML"}]'::jsonb));
 if not exists(select 1 from jsonb_array_elements(v->'state'->'documents') where value->>'id'=move_id::text and value->>'category'='Waste') then
  raise exception 'A Move without a destination could not change category';
 end if;

 -- A Move saved with a destination keeps its category, so its copy in the destination stays right.
 v:=public.stock_opname_write(d,(v->>'revision')::bigint,transfer_id,'save',jsonb_build_object(
  'type','expense','category','Move','target',other,'start',day,'end',day,
  'lines','[{"key":"m:a","qty":"1","unit":"ML"}]'::jsonb,'mapping','[{"source":"m:a","target":"m:a"}]'::jsonb));
 begin
  perform public.stock_opname_write(d,(v->>'revision')::bigint,gen_random_uuid(),'save',jsonb_build_object(
   'id',transfer_id,'edit_version',transfer_id,'type','expense','category','Waste','start',day,'end',day,
   'lines','[{"key":"m:a","qty":"1","unit":"ML"}]'::jsonb));
  raise exception 'A Move with a destination changed category';
 exception when raise_exception then
  if sqlerrm<>'Kategori Move tidak dapat diubah.' then raise; end if;
 end;
 execute 'reset role';
end $$;
rollback;
