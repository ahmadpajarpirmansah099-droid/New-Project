-- Guest detail shows which voucher the guest used. Read-only, same access as scanning a voucher.
-- The code stays masked (prefix + last 4); an undone redemption no longer shows.
CREATE FUNCTION public.voucher_for_guest(p_workspace_id uuid, p_guest_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akses voucher ditolak.';
  END IF;
  RETURN (
    SELECT jsonb_build_object('code_hint', c.prefix || '-····' || v.short_code_tail, 'category', c.name, 'redeemed_at', r.redeemed_at)
    FROM public.voucher_redemptions AS r
    JOIN public.vouchers AS v ON v.id = r.voucher_id
    JOIN public.voucher_categories AS c ON c.id = v.category_id
    WHERE r.guest_id = p_guest_id AND r.workspace_id = p_workspace_id AND r.undone_at IS NULL);
END
$$;

REVOKE ALL ON FUNCTION public.voucher_for_guest(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voucher_for_guest(uuid, uuid) TO authenticated;
