-- A reservation marked "Tidak datang" (no_show) frees its bound voucher, the same as a cancel.
CREATE OR REPLACE FUNCTION private.voucher_on_reservation_release() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v public.vouchers;
BEGIN
  FOR v IN
    UPDATE public.vouchers SET status = 'active', bound_reservation_id = NULL, bound_at = NULL
    WHERE bound_reservation_id = OLD.id AND status = 'bound'
    RETURNING *
  LOOP
    PERFORM private.voucher_event(v.workspace_id, v.id, 'unbound', NULL, NULL, OLD.id, NULL,
      jsonb_build_object('source', CASE
        WHEN TG_OP = 'DELETE' THEN 'reservation_deleted'
        WHEN NEW.status = 'no_show' THEN 'reservation_no_show'
        ELSE 'reservation_cancelled' END));
  END LOOP;
  RETURN NULL;
END
$$;

DROP TRIGGER reservations_voucher_release_on_cancel ON public.reservations;
CREATE TRIGGER reservations_voucher_release_on_cancel
AFTER UPDATE OF status ON public.reservations
FOR EACH ROW WHEN (NEW.status IN ('cancelled', 'no_show') AND OLD.status NOT IN ('cancelled', 'no_show'))
EXECUTE FUNCTION private.voucher_on_reservation_release();
