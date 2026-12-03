-- Run against the migrated schema in an isolated test database.
BEGIN;
DO $test$
DECLARE
 phone uuid:=gen_random_uuid();
 laptop uuid:=gen_random_uuid();
 workspace uuid:=gen_random_uuid();
 division uuid:=gen_random_uuid();
 original_id uuid:=gen_random_uuid();
 phone_request uuid:=gen_random_uuid();
 laptop_request uuid:=gen_random_uuid();
 day date:=date_trunc('month',now() AT TIME ZONE 'Asia/Jakarta')::date;
 original jsonb:=jsonb_build_object('type','receipt','start',day,'end',day,
  'lines','[{"key":"m:a","qty":"2","unit":"ML"}]'::jsonb);
 phone_edit jsonb;
 laptop_edit jsonb;
 reply jsonb;
 before_write jsonb;
 opening_revision bigint;
 reviewed_revision bigint;
BEGIN
 INSERT INTO auth.users(id) VALUES(phone),(laptop);
 INSERT INTO public.profiles(id,role) VALUES(phone,'admin'),(laptop,'admin');
 INSERT INTO public.workspaces(id,name) VALUES(workspace,'Uji edit transaksi');
 INSERT INTO public.divisions(id,workspace_id,name,is_active) VALUES(division,workspace,'Bar',true);
 INSERT INTO public.workspace_memberships(workspace_id,user_id,role)
  VALUES(workspace,phone,'division_admin'),(workspace,laptop,'division_admin');
 INSERT INTO public.workspace_division_memberships(workspace_id,user_id,division_id)
  VALUES(workspace,phone,division),(workspace,laptop,division);
 INSERT INTO public.stock_opname_scopes(division_id,workspace_id,enabled) VALUES(division,workspace,true);
 INSERT INTO public.workspace_module_state(workspace_id,division_id,module_key,payload)
 VALUES(workspace,division,'master_data:'||division,'{
  "active_scope_id":"test","masterItems":[{"id":"a","scope_id":"test","status":"active","nama_barang":"Susu",
  "satuan_dasar":"ML","konversi_satuan":[{"unit":"ML","factor":1}],"harga_per_satuan_dasar":2}],
  "wips":[],"menus":[],"wipRecipeLines":[],"menuRecipeLines":[]
 }');

 PERFORM set_config('request.jwt.claim.sub',phone::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 reply:=public.stock_opname_write(division,0,gen_random_uuid(),'initial',
  jsonb_build_object('date',day,'counts','{"m:a":{"qty":"20","unit":"ML"}}'::jsonb));
 reply:=public.stock_opname_write(division,(reply->>'revision')::bigint,original_id,'save',original);
 opening_revision:=(reply->>'revision')::bigint;
 IF reply#>>'{state,documents,0,edit_version}' IS DISTINCT FROM original_id::text THEN
  RAISE EXCEPTION 'RPC did not expose the initial edit version';
 END IF;

 phone_edit:=jsonb_set(original,'{lines,0,qty}','"3"')||
  jsonb_build_object('id',original_id,'edit_version',original_id);
 laptop_edit:=jsonb_set(original,'{lines,0,qty}','"9"')||
  jsonb_build_object('id',original_id,'edit_version',original_id);
 reply:=public.stock_opname_write(division,opening_revision,phone_request,'save',phone_edit);
 IF reply#>>'{state,documents,0,edit_version}' IS DISTINCT FROM phone_request::text THEN
  RAISE EXCEPTION 'Phone edit did not advance the document version';
 END IF;
 IF public.stock_opname_write(division,opening_revision,phone_request,'save',phone_edit) IS DISTINCT FROM reply THEN
  RAISE EXCEPTION 'Retry changed the committed phone edit';
 END IF;

 PERFORM set_config('request.jwt.claim.sub',laptop::text,true);
 before_write:=public.stock_opname_read(division);
 BEGIN
  PERFORM public.stock_opname_write(division,(before_write->>'revision')::bigint,laptop_request,'save',laptop_edit);
  RAISE EXCEPTION 'Reloaded laptop bypassed its stale document version';
 EXCEPTION WHEN SQLSTATE 'SO001' THEN NULL;
 END;
 BEGIN
  PERFORM public.stock_opname_write(division,(before_write->>'revision')::bigint,laptop_request,'save',laptop_edit-'edit_version');
  RAISE EXCEPTION 'Save accepted a legacy draft with no version';
 EXCEPTION WHEN SQLSTATE 'SO001' THEN NULL;
 END;
 IF public.stock_opname_read(division) IS DISTINCT FROM before_write THEN
  RAISE EXCEPTION 'Rejected laptop save changed the stock ledger';
 END IF;

 reviewed_revision:=(before_write->>'revision')::bigint;
 PERFORM set_config('request.jwt.claim.sub',phone::text,true);
 PERFORM public.stock_opname_write(division,reviewed_revision,gen_random_uuid(),'save',original);
 PERFORM set_config('request.jwt.claim.sub',laptop::text,true);
 reply:=public.stock_opname_write(division,reviewed_revision,laptop_request,'save',
  laptop_edit||jsonb_build_object('edit_version',phone_request));
 IF reply#>>'{state,documents,0,edit_version}' IS DISTINCT FROM laptop_request::text
  OR reply#>>'{balance,m:a}' IS DISTINCT FROM '31' THEN
  RAISE EXCEPTION 'Unrelated write blocked a reviewed edit or produced the wrong stock';
 END IF;
END;
$test$;
ROLLBACK;
