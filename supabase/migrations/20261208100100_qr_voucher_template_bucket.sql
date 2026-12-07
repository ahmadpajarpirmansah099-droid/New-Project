-- QR Voucher templates: a private bucket only developers can read or write.
-- Path convention: <workspace_id>/<file>, checked again by public.voucher_template_save.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('voucher-templates', 'voucher-templates', false, 5242880, ARRAY['image/png', 'image/jpeg'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY voucher_templates_developer_read ON storage.objects
FOR SELECT TO authenticated
USING (bucket_id = 'voucher-templates' AND public.is_current_user_developer());

CREATE POLICY voucher_templates_developer_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'voucher-templates' AND public.is_current_user_developer());

-- No UPDATE or DELETE policy: a template image is never replaced in place, so old batches reprint identically.
