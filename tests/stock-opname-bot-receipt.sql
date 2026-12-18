-- Run after the baseline and 20261218090000_stock_opname_bot_receipts.sql. Everything is rolled back.
\set ON_ERROR_STOP on
begin;
do $$
declare
 admin uuid:=gen_random_uuid(); bot uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 other uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); day date:=(now() at time zone 'Asia/Jakarta')::date;
 receipt jsonb; v jsonb; doc jsonb;
begin
 insert into auth.users(id) values(admin),(bot);
 insert into public.profiles(id,role) values(admin,'admin');
 insert into public.workspaces(id,name) values(w,'Uji Bot Barang Masuk');
 insert into public.divisions(id,workspace_id,name,is_active) values(d,w,'Bar',true),(other,w,'Dapur',true);
 insert into public.workspace_memberships(workspace_id,user_id,role) values(w,admin,'division_admin');
 insert into public.workspace_division_memberships(workspace_id,user_id,division_id) values(w,admin,d);
 insert into public.stock_opname_scopes(division_id,workspace_id,enabled) values(d,w,true),(other,w,true);
 insert into public.workspace_module_state(workspace_id,division_id,module_key,payload) values(w,d,'master_data:'||d,'{
  "active_scope_id":"test","masterItems":[{"id":"a","scope_id":"test","status":"active","nama_barang":"Apple Juice",
  "satuan_dasar":"ML","konversi_satuan":[{"unit":"ML","factor":1},{"unit":"LITER","factor":1000}],"harga_per_satuan_dasar":2}],
  "wips":[],"menus":[],"wipRecipeLines":[],"menuRecipeLines":[]}'::jsonb);

 perform set_config('request.jwt.claim.sub',admin::text,true);
 execute 'set local role authenticated';
 v:=public.stock_opname_write(d,0,gen_random_uuid(),'initial',
  jsonb_build_object('date',date_trunc('month',day)::date,'counts','{"m:a":{"qty":"0","unit":"ML"}}'::jsonb));
 execute 'reset role';
 perform set_config('request.jwt.claim.sub','',true);

 perform public.stock_opname_bot_link(d,bot);
 receipt:=jsonb_build_object('type','receipt','start',day,'end',day,
  'lines','[{"key":"m:a","qty":"3","unit":"LITER","invoice_total":"","note":"WA: jus apel 3l"}]'::jsonb);

 -- Staff accounts cannot reach the bot's path.
 perform set_config('request.jwt.claim.sub',admin::text,true);
 execute 'set local role authenticated';
 begin
  perform public.stock_opname_bot_receipt(d,req,receipt);
  raise exception 'A signed-in account called the bot receipt function';
 exception when insufficient_privilege then null;
 end;
 execute 'reset role';

 -- The service role records the receipt as the bot, and a retry does not count it twice.
 execute 'set local role service_role';
 perform public.stock_opname_bot_receipt(d,req,receipt);
 perform public.stock_opname_bot_receipt(d,req,receipt);
 execute 'reset role';
 select st.payload into v from public.stock_opname_state st where st.division_id=d;
 select value into doc from jsonb_array_elements(v->'documents') where value->>'id'=req::text;
 if doc is null or doc->>'type'<>'receipt' or doc->>'actor'<>bot::text or doc#>>'{lines,0,note}'<>'WA: jus apel 3l' then
  raise exception 'Bot receipt was not saved as the bot: %',doc;
 end if;
 if (select count(*) from jsonb_array_elements(v->'documents') where value->>'type'='receipt')<>1
  or (doc#>>'{postings,0,qty}')::numeric<>3000 then
  raise exception 'Bot receipt was counted twice or in the wrong unit: %',v->'documents';
 end if;

 -- The bot only records new Barang Masuk, and only in its own division.
 execute 'set local role service_role';
 begin
  perform public.stock_opname_bot_receipt(d,gen_random_uuid(),receipt||'{"type":"expense","category":"Waste"}');
  raise exception 'The bot recorded something other than Barang Masuk';
 exception when raise_exception then
  if sqlerrm<>'Bot hanya boleh mencatat Barang Masuk baru.' then raise; end if;
 end;
 begin
  perform public.stock_opname_bot_receipt(other,gen_random_uuid(),receipt);
  raise exception 'The bot recorded into a division it is not linked to';
 exception when raise_exception then
  if sqlerrm<>'Bot Barang Masuk belum terhubung ke divisi ini.' then raise; end if;
 end;
 execute 'reset role';
end $$;
rollback;
