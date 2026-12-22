-- Every Stock Opname write took one lock shared by all divisions of all outlets, so one slow save
-- (a tangled WIP recipe, a huge input) stalled everyone. Each division now has its own lock, and a
-- Move that still has a destination also locks that division. so_mutate, so_reset_opening and
-- guard_master_item_base_unit must keep using the same key. Patch only the lock statements.
DO $patch$
DECLARE
 v_definition text;
 i integer;
 v_fn text[] := ARRAY[
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)',
  'private.so_reset_opening(uuid,bigint,uuid,text,jsonb)',
  'private.guard_master_item_base_unit()'
 ];
 v_old text[] := ARRAY[
  $old$ -- One lock orders multi-division transfers and avoids deadlocks. This is deliberately
 -- conservative for the initial rollout. Narrow locks only after measuring contention.
 perform pg_advisory_xact_lock(193722,1);$old$,
  $old$select * into target_st from public.stock_opname_state where division_id=target for update;$old$,
  $old$perform pg_advisory_xact_lock(193722,1);$old$,
  $old$PERFORM pg_advisory_xact_lock(193722,1);$old$
 ];
 v_new text[] := ARRAY[
  $new$ -- One lock per division, shared with so_reset_opening and guard_master_item_base_unit.
 perform pg_advisory_xact_lock(193722,hashtext(d::text));$new$,
  $new$-- shortcut: two divisions saving old Moves to each other at the same moment deadlock and one save fails, lock both in id order if that happens.
    perform pg_advisory_xact_lock(193722,hashtext(target::text));
    select * into target_st from public.stock_opname_state where division_id=target for update;$new$,
  $new$perform pg_advisory_xact_lock(193722,hashtext(d::text));$new$,
  $new$PERFORM pg_advisory_xact_lock(193722,hashtext(NEW.division_id::text));$new$
 ];
BEGIN
 FOR i IN 1..array_length(v_fn,1) LOOP
  SELECT pg_get_functiondef(v_fn[i]::regprocedure) INTO v_definition;
  v_definition:=replace(v_definition,E'\r\n',E'\n');
  IF (length(v_definition)-length(replace(v_definition,v_old[i],'')))/length(v_old[i])<>1 THEN
   RAISE EXCEPTION 'Pola fungsi % berubah pada bagian %; patch kunci dibatalkan.',v_fn[i],i;
  END IF;
  EXECUTE replace(v_definition,v_old[i],v_new[i]);
 END LOOP;
END;
$patch$;
