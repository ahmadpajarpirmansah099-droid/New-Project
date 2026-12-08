-- Delete a template that no batch has used. A template that batches used is only deactivated,
-- so old batches keep reprinting the same design.
CREATE FUNCTION public.voucher_template_delete(p_workspace_id uuid, p_template_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  IF NOT EXISTS (SELECT 1 FROM public.voucher_templates WHERE id = p_template_id AND workspace_id = p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan di outlet ini.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.voucher_template_versions AS v
             JOIN public.voucher_batches AS b ON b.template_version_id = v.id WHERE v.template_id = p_template_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Template sudah dipakai batch, hanya bisa dinonaktifkan.';
  END IF;
  DELETE FROM public.voucher_template_versions WHERE template_id = p_template_id;
  DELETE FROM public.voucher_templates WHERE id = p_template_id;
END
$$;

-- shortcut: the image file stays in the bucket (developers have no DELETE policy there), add a cleanup job if storage grows.
REVOKE ALL ON FUNCTION public.voucher_template_delete(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.voucher_template_delete(uuid, uuid) TO authenticated;
