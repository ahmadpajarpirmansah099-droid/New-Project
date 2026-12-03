-- Keep the installed transaction, permission checks and side effects in place.
-- The edit stamp is compared and replaced under the existing ledger lock.
DO $patch$
DECLARE
 definition text := pg_get_functiondef('private.so_mutate(uuid,bigint,uuid,text,jsonb)'::regprocedure);
 anchors text[] := ARRAY[
  $old$if st.revision<>expected_revision then raise exception 'Data berubah di perangkat lain. Muat ulang sebelum menyimpan; draft tetap tersedia.'; end if;$old$,
  $old$select value,ordinality::int-1 into old_doc,idx from jsonb_array_elements(docs) with ordinality where value->>'id'=docid;$old$,
  $old$if old_doc is not null and action<>'adjust_move' then docs:=jsonb_set(docs,array[idx::text],doc);else docs:=docs||jsonb_build_array(doc);end if;$old$
 ];
 replacements text[] := ARRAY[
  $new$if not (action='save' and nullif(input->>'id','') is not null) and st.revision<>expected_revision then raise exception 'Data berubah di perangkat lain. Muat ulang sebelum menyimpan; draft tetap tersedia.'; end if;$new$,
  $new$select value,ordinality::int-1 into old_doc,idx from jsonb_array_elements(docs) with ordinality where value->>'id'=docid;
   if action='save' and (old_doc is not null or nullif(input->>'id','') is not null) then
    if old_doc is null or nullif(input->>'id','') is null or coalesce(old_doc->>'void','false')='true'
     or input->>'edit_version' is distinct from coalesce(old_doc->>'edit_version','0') then
     raise exception using errcode='SO001', message='Draft tetap tersedia. Tinjau transaksi terbaru sebelum melanjutkan edit.';
    end if;
   end if;$new$,
  $new$if action in ('save','void') then doc:=doc||jsonb_build_object('edit_version',request); end if;
   if old_doc is not null and action<>'adjust_move' then docs:=jsonb_set(docs,array[idx::text],doc);else docs:=docs||jsonb_build_array(doc);end if;$new$
 ];
BEGIN
 FOR i IN 1..array_length(anchors,1) LOOP
  IF length(definition)-length(replace(definition,anchors[i],''))<>length(anchors[i]) THEN
   RAISE EXCEPTION 'Pola fungsi Stock Opname berubah pada bagian %; patch versi edit dibatalkan.',i;
  END IF;
  definition := replace(definition,anchors[i],replacements[i]);
 END LOOP;
 EXECUTE definition;
END;
$patch$;
