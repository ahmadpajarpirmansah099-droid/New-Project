-- A material base unit and a WIP yield unit are locked once Stock Opname has an opening or posting.
-- The material or WIP also cannot be removed. Other edits and entries without stock stay free. Rollback only.
-- Run against a database with the baseline schema plus the 2026-11-20 migrations.
\set ON_ERROR_STOP on
begin;

select set_config('request.jwt.claim.sub','33333333-3333-3333-3333-333333333333',true);

insert into auth.users(id) values
 ('33333333-3333-3333-3333-333333333333')
 on conflict do nothing;
insert into public.workspaces(id,name) values
 ('77777777-7777-7777-7777-777777777777','Uji Satuan')
 on conflict do nothing;
insert into public.divisions(id,workspace_id,name,is_active) values
 ('88888888-8888-8888-8888-888888888888','77777777-7777-7777-7777-777777777777','Bar',true)
 on conflict do nothing;
insert into public.profiles(id,role) values
 ('33333333-3333-3333-3333-333333333333','admin')
 on conflict do nothing;
insert into public.workspace_memberships(workspace_id,user_id,role) values
 ('77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333','division_admin')
 on conflict do nothing;
insert into public.workspace_division_memberships(workspace_id,user_id,division_id) values
 ('77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333','88888888-8888-8888-8888-888888888888')
 on conflict do nothing;
insert into public.stock_opname_scopes(division_id,workspace_id,enabled) values
 ('88888888-8888-8888-8888-888888888888','77777777-7777-7777-7777-777777777777',true)
 on conflict (division_id) do update set enabled=excluded.enabled;

insert into public.workspace_module_state(workspace_id,division_id,module_key,payload,updated_by) values
 ('77777777-7777-7777-7777-777777777777','88888888-8888-8888-8888-888888888888',
  'master_data:88888888-8888-8888-8888-888888888888',
  jsonb_build_object(
   'active_scope_id','scope-a',
   'masterItems',jsonb_build_array(jsonb_build_object(
    'id','a','nama_barang','Gula','status','active','scope_id','scope-a',
    'satuan_dasar','GR','konversi_satuan',jsonb_build_array(jsonb_build_object('unit','GR','factor',1)),
    'harga_per_satuan_dasar',10,'harga_beli_terakhir_per_satuan_dasar',10
   )),
   'wips','[{"id":"x","nama_wip":"Sirup","status":"active","scope_id":"scope-a","satuan_hasil":"ML","hasil_per_batch":500}]'::jsonb,
   'wipRecipeLines','[{"id":"l1","wip_id":"x","component_type":"material","item_id":"a","qty_input":1,"unit_input":"GR"}]'::jsonb,
   'menus','[]'::jsonb,'menuRecipeLines','[]'::jsonb
  ),
  '33333333-3333-3333-3333-333333333333');

select private.so_mutate('88888888-8888-8888-8888-888888888888',0,
 'bbbbbbb1-0000-0000-0000-000000000001','initial',
 '{"date":"2026-10-01","counts":{"m:a":{"qty":"100","unit":"GR"},"w:x":{"qty":"500","unit":"ML"}}}');

do $$ declare p jsonb;
begin
 -- A stocked item cannot change its base unit.
 begin
  update public.workspace_module_state
  set payload=jsonb_set(payload,'{masterItems,0,satuan_dasar}','"KG"')
  where division_id='88888888-8888-8888-8888-888888888888'
    and module_key='master_data:88888888-8888-8888-8888-888888888888';
  raise exception 'Regression: base unit changed after Stock Opname';
 exception when others then
  if sqlerrm not like 'Satuan dasar%' then raise; end if;
 end;
 select payload into p from public.workspace_module_state
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 if p->'masterItems'->0->>'satuan_dasar'<>'GR' then
  raise exception 'Rejected base-unit change was not rolled back: %',p->'masterItems'->0;
 end if;

 -- The same item keeps ordinary purchase-unit conversions editable.
 update public.workspace_module_state
 set payload=jsonb_set(payload,'{masterItems,0,konversi_satuan}',
  '[{"unit":"GR","factor":1},{"unit":"KG","factor":1000}]'::jsonb)
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 select payload into p from public.workspace_module_state
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 if p->'masterItems'->0->'konversi_satuan'->1->>'unit'<>'KG' then
  raise exception 'Purchase-unit conversion was blocked: %',p->'masterItems'->0;
 end if;

 -- An item with no Stock Opname reference can still change its base unit.
 update public.workspace_module_state
 set payload=jsonb_set(payload,'{masterItems}',(payload->'masterItems')||jsonb_build_array(
  jsonb_build_object(
   'id','b','nama_barang','Kotak','status','active','scope_id','scope-a',
   'satuan_dasar','PCS','konversi_satuan',jsonb_build_array(jsonb_build_object('unit','PCS','factor',1)),
   'harga_per_satuan_dasar',1000
  )))
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 update public.workspace_module_state
 set payload=jsonb_set(payload,'{masterItems,1,satuan_dasar}','"UNIT"')
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 select payload into p from public.workspace_module_state
 where division_id='88888888-8888-8888-8888-888888888888'
   and module_key='master_data:88888888-8888-8888-8888-888888888888';
 if p->'masterItems'->1->>'satuan_dasar'<>'UNIT' then
  raise exception 'Unstocked item base unit was blocked: %',p->'masterItems'->1;
 end if;
end $$;

do $$ declare stmt text;
begin
 insert into public.divisions(id,workspace_id,name,is_active) values
  ('99999999-9999-9999-9999-999999999999','77777777-7777-7777-7777-777777777777','Kitchen',true);
 insert into public.workspace_division_memberships(workspace_id,user_id,division_id) values
  ('77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333','99999999-9999-9999-9999-999999999999');
 execute 'set local role authenticated';

 -- A stocked item cannot leave its division's master data: it could come back with another unit.
 foreach stmt in array array[
  $q$payload=jsonb_set(payload,'{masterItems}','[]')$q$,
  $q$payload=payload-'masterItems'$q$,
  $q$payload=jsonb_set(payload,'{masterItems,0,id}','"z"')$q$,
  $q$payload=jsonb_set(payload,'{masterItems}',(payload->'masterItems')||jsonb_set(payload->'masterItems'->0,'{satuan_dasar}','"KG"'))$q$,
  $q$division_id='99999999-9999-9999-9999-999999999999',module_key='master_data:99999999-9999-9999-9999-999999999999'$q$
 ] loop
  begin
   execute 'update public.workspace_module_state set '||stmt||$q$ where division_id='88888888-8888-8888-8888-888888888888'$q$;
   raise exception 'Regression: a stocked item left the master data: %',stmt;
  exception when others then
   if sqlerrm not like 'Satuan%sudah dipakai di Stock Opname%' then raise; end if;
  end;
 end loop;
 begin
  delete from public.workspace_module_state where division_id='88888888-8888-8888-8888-888888888888';
  raise exception 'Regression: staff deleted the master data of a division';
 exception when insufficient_privilege then null;
 end;

 -- An item with no Stock Opname reference can still be removed.
 update public.workspace_module_state set payload=payload#-'{masterItems,1}'
 where division_id='88888888-8888-8888-8888-888888888888';
 if (select jsonb_array_length(payload->'masterItems') from public.workspace_module_state
     where division_id='88888888-8888-8888-8888-888888888888')<>1 then
  raise exception 'Unstocked item could not be removed';
 end if;
 execute 'reset role';
end $$;

-- WIPs follow the same rule. Sirup was counted in the opening, Saus only came from a production, Krim has no stock.
update public.workspace_module_state set payload=payload||jsonb_build_object(
 'wips',(payload->'wips')||'[
  {"id":"y","nama_wip":"Saus","status":"active","scope_id":"scope-a","satuan_hasil":"ML","hasil_per_batch":5},
  {"id":"z","nama_wip":"Krim","status":"active","scope_id":"scope-a","satuan_hasil":"ML","hasil_per_batch":5}]'::jsonb,
 'wipRecipeLines',(payload->'wipRecipeLines')||'[{"id":"l2","wip_id":"y","component_type":"material","item_id":"a","qty_input":1,"unit_input":"GR"}]'::jsonb)
where division_id='88888888-8888-8888-8888-888888888888';
select private.so_mutate('88888888-8888-8888-8888-888888888888',1,
 'bbbbbbb1-0000-0000-0000-000000000002','save',
 '{"type":"production","start":"2026-10-02","end":"2026-10-02","lines":[{"key":"w:y","qty":"1"}]}');

do $$ declare stmt text; p jsonb;
begin
 execute 'set local role authenticated';
 foreach stmt in array array[
  $q$jsonb_set(payload,'{wips,0,satuan_hasil}','"L"')$q$,
  $q$jsonb_set(payload,'{wips,1,satuan_hasil}','"L"')$q$,
  $q$jsonb_set(payload,'{wips}','[]')$q$,
  $q$payload-'wips'$q$,
  $q$jsonb_set(payload,'{wips,0,id}','"q"')$q$
 ] loop
  begin
   execute 'update public.workspace_module_state set payload='||stmt||$q$ where division_id='88888888-8888-8888-8888-888888888888'$q$;
   raise exception 'Regression: a stocked WIP changed its unit or left the master data: %',stmt;
  exception when others then
   if sqlerrm not like 'Satuan hasil%sudah dipakai di Stock Opname%' then raise; end if;
  end;
 end loop;

 -- Everything else about a stocked WIP stays editable (the app also writes units in capitals), and Krim is free.
 update public.workspace_module_state set payload=jsonb_set(jsonb_set(payload,
  '{wips,0}',(payload->'wips'->0)||'{"nama_wip":"Sirup Gula","hasil_per_batch":400,"satuan_hasil":"ml","status":"inactive"}'),
  '{wips,2,satuan_hasil}','"GR"')
 where division_id='88888888-8888-8888-8888-888888888888'
 returning payload into p;
 if p->'wips'->0->>'nama_wip'<>'Sirup Gula' or p->'wips'->2->>'satuan_hasil'<>'GR' then
  raise exception 'WIP edit was not saved: %',p->'wips';
 end if;
 update public.workspace_module_state set payload=payload#-'{wips,2}'
 where division_id='88888888-8888-8888-8888-888888888888'
 returning payload into p;
 if jsonb_array_length(p->'wips')<>2 then raise exception 'Unstocked WIP could not be removed'; end if;
 execute 'reset role';
 raise notice 'Master data unit guard scenarios passed';
end $$;

rollback;
