-- A past reservation answered "Datang" in Rekap was never seated, so there is no guest row to redeem
-- its voucher against. Close the voucher instead of leaving it bound forever; freeing it would let a
-- voucher the guest already brought be used a second time.
CREATE FUNCTION private.voucher_on_reservation_arrived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v public.vouchers;
BEGIN
  FOR v IN
    UPDATE public.vouchers
    SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(),
        void_reason = 'Reservasi ditandai datang, tidak didudukkan lewat app'
    WHERE bound_reservation_id = NEW.id AND status = 'bound'
    RETURNING *
  LOOP
    PERFORM private.voucher_event(v.workspace_id, v.id, 'voided', NULL, NULL, NEW.id, NULL,
      jsonb_build_object('reason', v.void_reason, 'source', 'reservation_arrived'));
  END LOOP;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.voucher_on_reservation_arrived() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER reservations_voucher_close_on_arrived
AFTER UPDATE OF status ON public.reservations
FOR EACH ROW WHEN (NEW.status = 'arrived' AND OLD.status IS DISTINCT FROM 'arrived')
EXECUTE FUNCTION private.voucher_on_reservation_arrived();
