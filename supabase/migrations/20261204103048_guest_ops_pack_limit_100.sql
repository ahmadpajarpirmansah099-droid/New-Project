BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.guests
  DROP CONSTRAINT guests_pack_check,
  ADD CONSTRAINT guests_pack_check CHECK (pack BETWEEN 1 AND 100);

DO $patch$
DECLARE
  definition text := pg_get_functiondef('public.correct_guest_with_reason(uuid,text,integer,text,text)'::regprocedure);
  old_limit text := 'p_pack > 30';
  old_message text := 'Jumlah pack harus antara 1 dan 30.';
BEGIN
  IF length(definition) - length(replace(definition, old_limit, '')) <> length(old_limit)
     OR length(definition) - length(replace(definition, old_message, '')) <> length(old_message) THEN
    RAISE EXCEPTION 'Validasi jumlah pack koreksi tamu sudah berubah.';
  END IF;
  EXECUTE replace(
    replace(definition, old_limit, 'p_pack > 100'),
    old_message, 'Jumlah pack harus antara 1 dan 100.'
  );
END;
$patch$;

-- Legacy reservations keep their original pack so status updates and cancellations still work.
CREATE FUNCTION private.guard_reservation_pack_limit() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.pack = OLD.pack THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Jumlah pack reservasi harus antara 1 dan 100.' USING ERRCODE = '23514';
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_reservation_pack_limit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER guard_reservation_pack_limit
  BEFORE INSERT OR UPDATE OF pack ON public.reservations
  FOR EACH ROW WHEN (NEW.pack > 100)
  EXECUTE FUNCTION private.guard_reservation_pack_limit();

COMMIT;
