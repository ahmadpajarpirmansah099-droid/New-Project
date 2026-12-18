-- Staff may only write the master data row keyed for their own division; a row keyed for
-- another division would block that division from ever saving its master data.
DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 mine uuid := gen_random_uuid();
 other uuid := gen_random_uuid();
BEGIN
 INSERT INTO auth.users(id) VALUES (actor);
 INSERT INTO public.profiles(id, role) VALUES (actor, 'service');
 INSERT INTO public.workspaces(id, name) VALUES (workspace, 'Uji Kunci Master');
 INSERT INTO public.divisions(id, workspace_id, name, is_active)
  VALUES (mine, workspace, 'Bar', true), (other, workspace, 'Kitchen', true);
 INSERT INTO public.workspace_memberships(workspace_id, user_id, role) VALUES (workspace, actor, 'service');
 INSERT INTO public.workspace_division_memberships(workspace_id, user_id, division_id) VALUES (workspace, actor, mine);

 PERFORM set_config('request.jwt.claim.sub', actor::text, true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 BEGIN
  INSERT INTO public.workspace_module_state(workspace_id, division_id, module_key, payload)
   VALUES (workspace, mine, 'master_data:' || other, '{}');
  RAISE EXCEPTION 'Staff created the master data row of another division';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;

 INSERT INTO public.workspace_module_state(workspace_id, division_id, module_key, payload)
  VALUES (workspace, mine, 'master_data:' || mine, '{}');
 BEGIN
  UPDATE public.workspace_module_state SET module_key = 'master_data:' || other
   WHERE workspace_id = workspace AND division_id = mine;
  RAISE EXCEPTION 'Staff moved their master data row onto another division''s key';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 EXECUTE 'RESET ROLE';
END $test$;
