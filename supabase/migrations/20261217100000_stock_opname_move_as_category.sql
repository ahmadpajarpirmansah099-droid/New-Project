-- Move becomes an ordinary Barang Keluar category: a Move saved without a destination only takes
-- stock out of this division. Moves already saved with a destination keep their mirror in the
-- destination division, so their edits, cancellations and Move adjustments still update both sides.
-- Patch only these statements so authorization, locking, and retry guards stay unchanged.
DO $patch$
DECLARE
 v_definition text;
 i integer;
 v_old text[] := ARRAY[
  $old$old_doc->>'category' is distinct from 'Move' then raise exception 'Pilih transaksi Move asal.';$old$,
  $old$if doc->>'category'='Move' and target is null then raise exception 'Pilih tujuan Move yang sudah aktif.';end if;$old$,
  $old$elsif old_doc->>'category'='Move' then raise exception 'Kategori Move tidak dapat diubah.';$old$
 ];
 v_new text[] := ARRAY[
  $new$old_doc->>'category' is distinct from 'Move' or old_doc->>'target' is null then raise exception 'Pilih transaksi Move asal.';$new$,
  '',
  $new$elsif old_doc ? 'target' then raise exception 'Kategori Move tidak dapat diubah.';$new$
 ];
BEGIN
 SELECT pg_get_functiondef('private.so_mutate(uuid,bigint,uuid,text,jsonb)'::regprocedure)
 INTO v_definition;
 v_definition:=replace(v_definition,E'\r\n',E'\n');
 FOR i IN 1..array_length(v_old,1) LOOP
  IF position(v_old[i] IN v_definition)=0
     OR (length(v_definition)-length(replace(v_definition,v_old[i],'')))/length(v_old[i])<>1 THEN
   RAISE EXCEPTION 'Pola fungsi Stock Opname berubah pada bagian %; patch Move dibatalkan.',i;
  END IF;
  v_definition:=replace(v_definition,v_old[i],v_new[i]);
 END LOOP;
 EXECUTE v_definition;
END;
$patch$;
