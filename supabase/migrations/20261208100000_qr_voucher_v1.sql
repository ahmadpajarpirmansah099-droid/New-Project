-- QR Voucher v1: single-use promo vouchers per outlet (docs/qr-voucher/PRD.md).
-- New tables only. Guests, reservations and every existing RPC keep their structure;
-- two triggers read guest/reservation changes to finish or release a reserved voucher.
-- Clients get no table grants: every read and write goes through the voucher_* RPCs below.

-- ---------------------------------------------------------------- keys
-- Both keys live in Supabase Vault, outside the public/private/auth dump. Created once, never in this repo.
DO $keys$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'voucher_hmac_key') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'voucher_hmac_key', 'QR Voucher: HMAC key for token and short code lookup');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'voucher_enc_key') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'voucher_enc_key', 'QR Voucher: encryption key for reprinting');
  END IF;
END
$keys$;

-- ---------------------------------------------------------------- tables
CREATE TABLE public.voucher_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  prefix text NOT NULL CHECK (prefix ~ '^[A-Z0-9]{2,6}$'),
  is_default_manual boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Prefixes stay unique per outlet even when inactive, so a typed code never matches two categories.
CREATE UNIQUE INDEX voucher_categories_prefix_key ON public.voucher_categories (workspace_id, prefix);
CREATE UNIQUE INDEX voucher_categories_one_default ON public.voucher_categories (workspace_id) WHERE is_default_manual AND is_active;

CREATE TABLE public.voucher_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.voucher_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.voucher_templates(id),
  version_no integer NOT NULL CHECK (version_no >= 1),
  image_path text NOT NULL CHECK (image_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  image_width_px integer NOT NULL CHECK (image_width_px BETWEEN 1 AND 20000),
  image_height_px integer NOT NULL CHECK (image_height_px BETWEEN 1 AND 20000),
  print_width_cm numeric(6,2) NOT NULL CHECK (print_width_cm BETWEEN 2 AND 60),
  print_height_cm numeric(6,2) NOT NULL CHECK (print_height_cm BETWEEN 2 AND 60),
  qr_x_pct numeric(7,4) NOT NULL CHECK (qr_x_pct BETWEEN 0 AND 100),
  qr_y_pct numeric(7,4) NOT NULL CHECK (qr_y_pct BETWEEN 0 AND 100),
  qr_size_cm numeric(4,2) NOT NULL DEFAULT 2.5 CHECK (qr_size_cm BETWEEN 2 AND 5),
  show_short_code boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version_no)
);

CREATE TABLE public.voucher_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  category_id uuid NOT NULL REFERENCES public.voucher_categories(id),
  template_version_id uuid NOT NULL REFERENCES public.voucher_template_versions(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 500),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  idempotency_key uuid NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  CHECK (valid_until > valid_from)
);

CREATE TABLE public.vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  batch_id uuid NOT NULL REFERENCES public.voucher_batches(id),
  category_id uuid NOT NULL REFERENCES public.voucher_categories(id),
  short_code_hash bytea NOT NULL UNIQUE,
  short_code_ciphertext bytea NOT NULL,
  short_code_tail text NOT NULL CHECK (length(short_code_tail) = 4),
  token_hash bytea NOT NULL UNIQUE,
  token_ciphertext bytea NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'bound', 'redeemed', 'voided')),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  bound_reservation_id uuid,
  bound_at timestamptz,
  redeemed_guest_id uuid REFERENCES public.guests(id),
  redeemed_at timestamptz,
  redeemed_by uuid,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_until > valid_from),
  CHECK (status <> 'bound' OR bound_reservation_id IS NOT NULL),
  CHECK (status <> 'redeemed' OR (redeemed_guest_id IS NOT NULL AND redeemed_at IS NOT NULL))
);
CREATE INDEX vouchers_batch_idx ON public.vouchers (batch_id);
CREATE INDEX vouchers_workspace_idx ON public.vouchers (workspace_id, created_at DESC);
-- One reservation holds at most one voucher.
CREATE UNIQUE INDEX vouchers_one_per_reservation ON public.vouchers (bound_reservation_id) WHERE status = 'bound';

-- Layer 3 of the anti-duplicate rule: the database itself refuses a second live redemption,
-- and one visit (guest) can only carry one live voucher. Undo closes a row instead of deleting it.
CREATE TABLE public.voucher_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id uuid NOT NULL REFERENCES public.vouchers(id),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  guest_id uuid NOT NULL REFERENCES public.guests(id),
  reservation_id uuid,
  redeemed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  redeemed_by uuid,
  device_id uuid,
  undone_at timestamptz,
  undone_by uuid,
  undo_reason text
);
CREATE UNIQUE INDEX voucher_redemptions_one_live ON public.voucher_redemptions (voucher_id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX voucher_redemptions_one_per_guest ON public.voucher_redemptions (guest_id) WHERE undone_at IS NULL;

CREATE TABLE public.voucher_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  voucher_id uuid REFERENCES public.vouchers(id),
  batch_id uuid REFERENCES public.voucher_batches(id),
  event_type text NOT NULL CHECK (event_type IN (
    'created', 'downloaded', 'shared', 'bound', 'unbound', 'bind_rejected', 'redeemed', 'redeem_rejected',
    'voided', 'batch_voided', 'undone', 'valid_period_changed')),
  result_code text,
  guest_id uuid,
  reservation_id uuid,
  actor_id uuid,
  device_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX voucher_events_voucher_idx ON public.voucher_events (voucher_id, occurred_at);
CREATE INDEX voucher_events_workspace_idx ON public.voucher_events (workspace_id, occurred_at DESC);

-- Idempotency: a retried request returns the stored first answer instead of acting twice.
CREATE TABLE public.voucher_requests (
  request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  action text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Scan, manual lookup and preview share one budget per account per minute.
CREATE TABLE public.voucher_rate_limits (
  actor_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (actor_id, window_start)
);

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['voucher_categories', 'voucher_templates', 'voucher_template_versions', 'voucher_batches',
    'vouchers', 'voucher_redemptions', 'voucher_events', 'voucher_requests', 'voucher_rate_limits'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------- helpers (private, not callable by clients)
CREATE FUNCTION private.voucher_secret(p_name text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.decrypted_secret FROM vault.decrypted_secrets AS s WHERE s.name = p_name
$$;

CREATE FUNCTION private.voucher_hash(p_kind text, p_value text) RETURNS bytea
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT extensions.hmac(p_kind || ':' || p_value, private.voucher_secret('voucher_hmac_key'), 'sha256')
$$;

CREATE FUNCTION private.voucher_encrypt(p_value text) RETURNS bytea
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT extensions.pgp_sym_encrypt(p_value, private.voucher_secret('voucher_enc_key'), 'cipher-algo=aes256, s2k-mode=1')
$$;

CREATE FUNCTION private.voucher_decrypt(p_value bytea) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT extensions.pgp_sym_decrypt(p_value, private.voucher_secret('voucher_enc_key'))
$$;

-- Crockford base32 without I, L, O, U, read 5 bits at a time from crypto-random bytes.
CREATE FUNCTION private.voucher_random_b32(p_chars integer) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes((p_chars * 5 + 7) / 8);
  result text := '';
  v integer;
BEGIN
  FOR i IN 0 .. p_chars - 1 LOOP
    v := 0;
    FOR j IN 0 .. 4 LOOP
      v := v * 2 + get_bit(bytes, i * 5 + j);
    END LOOP;
    result := result || substr(alphabet, v + 1, 1);
  END LOOP;
  RETURN result;
END
$$;

-- Typed input forgives case, spaces, dashes, and O/I/L in the random part (read as 0/1/1).
CREATE FUNCTION private.voucher_fix_b32(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT translate(p_value, 'OIL', '011')
$$;

-- Returns {kind:'token'|'short', hash (hex)} or NULL when the input cannot be a voucher code.
CREATE FUNCTION private.voucher_parse(p_code text, p_prefix text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_raw text := upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'));
  v_prefix text := upper(btrim(coalesce(p_prefix, '')));
  v_body text;
BEGIN
  IF v_raw ~ '^BV1[0-9A-Z]{26}$' THEN
    v_body := private.voucher_fix_b32(substr(v_raw, 4));
    RETURN jsonb_build_object('kind', 'token', 'hash', encode(private.voucher_hash('t', 'BV1' || v_body), 'hex'));
  END IF;
  -- Manual entry: the staff member picks a prefix and may type only the 8 characters after it.
  IF v_prefix <> '' AND v_raw ~ '^[0-9A-Z]{8}$' THEN
    v_raw := v_prefix || v_raw;
  END IF;
  IF length(v_raw) < 10 OR length(v_raw) > 14 THEN
    RETURN NULL;
  END IF;
  -- A typed code that does not start with the chosen prefix is UNKNOWN (PRD 4.6).
  IF v_prefix <> '' AND left(v_raw, length(v_raw) - 8) <> v_prefix THEN
    RETURN NULL;
  END IF;
  v_body := private.voucher_fix_b32(right(v_raw, 8));
  RETURN jsonb_build_object('kind', 'short', 'hash', encode(private.voucher_hash('s', left(v_raw, length(v_raw) - 8) || v_body), 'hex'));
END
$$;

-- Redeem/bind gate: developers, or a service account that belongs to the outlet's Service division.
CREATE FUNCTION private.voucher_can_redeem(p_workspace_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.is_current_user_developer()
    OR (
      EXISTS (SELECT 1 FROM public.workspace_memberships AS m
              WHERE m.workspace_id = p_workspace_id AND m.user_id = auth.uid() AND m.role = 'service')
      AND EXISTS (SELECT 1 FROM public.workspace_division_memberships AS dm
                  JOIN public.divisions AS d ON d.id = dm.division_id AND d.workspace_id = dm.workspace_id
                  WHERE dm.workspace_id = p_workspace_id AND dm.user_id = auth.uid()
                    AND d.is_active AND lower(btrim(d.name)) = 'service')
    )
$$;

CREATE FUNCTION private.voucher_require_developer() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_current_user_developer() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Hanya developer yang bisa mengelola voucher.';
  END IF;
END
$$;

-- shortcut: fixed 30 per minute per account; move to a setting if outlets need a different budget.
CREATE FUNCTION private.voucher_take_rate() RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  v_hits integer;
  v_bucket timestamptz := date_trunc('minute', clock_timestamp());
BEGIN
  DELETE FROM public.voucher_rate_limits WHERE actor_id = auth.uid() AND window_start < v_bucket - interval '10 minutes';
  INSERT INTO public.voucher_rate_limits AS r (actor_id, window_start, hits) VALUES (auth.uid(), v_bucket, 1)
  ON CONFLICT (actor_id, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= 30;
END
$$;

-- Claims a request id. Returns the stored answer when this id already finished, else NULL (go ahead).
CREATE FUNCTION private.voucher_claim(p_request_id uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  existing public.voucher_requests%ROWTYPE;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan wajib diisi.';
  END IF;
  -- A parallel duplicate waits here on the unique key until the first one commits, then reads its answer.
  INSERT INTO public.voucher_requests (request_id, actor_id, action) VALUES (p_request_id, auth.uid(), p_action)
  ON CONFLICT (request_id) DO NOTHING;
  IF FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO existing FROM public.voucher_requests WHERE request_id = p_request_id;
  IF existing.actor_id <> auth.uid() OR existing.action <> p_action THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan sudah dipakai untuk aksi lain.';
  END IF;
  RETURN coalesce(existing.response, jsonb_build_object('result', 'PENDING'));
END
$$;

CREATE FUNCTION private.voucher_finish(p_request_id uuid, p_response jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  UPDATE public.voucher_requests SET response = p_response WHERE request_id = p_request_id;
  SELECT p_response;
$$;

CREATE FUNCTION private.voucher_display_status(v public.vouchers) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN v.status = 'voided' THEN 'voided'
    WHEN v.status = 'redeemed' THEN 'redeemed'
    WHEN now() >= v.valid_until THEN 'expired'
    ELSE v.status
  END
$$;

CREATE FUNCTION private.voucher_valid_phone(p_phone text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- Same rule as the reservation form (assets/js/guestops-reservations.js).
  SELECT coalesce(regexp_replace(p_phone, '[\s-]', '', 'g') ~ '^(\+?62|0)[0-9]{8,13}$', false)
$$;

-- Why a voucher cannot be used right now from this outlet; NULL when it can.
CREATE FUNCTION private.voucher_block_reason(v public.vouchers, p_workspace_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN v.workspace_id <> p_workspace_id THEN 'OTHER_OUTLET'
    WHEN v.status = 'voided' THEN 'VOIDED'
    WHEN v.status = 'redeemed' THEN 'ALREADY_USED'
    WHEN now() >= v.valid_until THEN 'EXPIRED'
    WHEN v.status = 'bound' THEN 'BOUND_ELSEWHERE'
    WHEN now() < v.valid_from THEN 'NOT_YET_ACTIVE'
    ELSE NULL
  END
$$;

-- What staff see in the preview and result popups. Never includes the token or the full short code.
CREATE FUNCTION private.voucher_public_view(v public.vouchers) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'category', c.name,
    'code_hint', c.prefix || '-····' || v.short_code_tail,
    'valid_from', v.valid_from,
    'valid_until', v.valid_until,
    'outlet', w.name,
    'used_at', v.redeemed_at,
    'used_outlet', CASE WHEN v.redeemed_at IS NOT NULL THEN w.name END)
  FROM public.voucher_categories AS c, public.workspaces AS w
  WHERE c.id = v.category_id AND w.id = v.workspace_id
$$;

CREATE FUNCTION private.voucher_lookup(p_code text, p_prefix text) RETURNS public.vouchers
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_parsed jsonb := private.voucher_parse(p_code, p_prefix);
  v_match public.vouchers;
BEGIN
  IF v_parsed IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_parsed->>'kind' = 'token' THEN
    SELECT * INTO v_match FROM public.vouchers WHERE token_hash = decode(v_parsed->>'hash', 'hex');
  ELSE
    SELECT * INTO v_match FROM public.vouchers WHERE short_code_hash = decode(v_parsed->>'hash', 'hex');
  END IF;
  RETURN v_match;
END
$$;

CREATE FUNCTION private.voucher_event(p_workspace_id uuid, p_voucher_id uuid, p_type text, p_result text,
  p_guest_id uuid, p_reservation_id uuid, p_device_id uuid, p_metadata jsonb) RETURNS void
LANGUAGE sql VOLATILE SET search_path = '' AS $$
  INSERT INTO public.voucher_events (workspace_id, voucher_id, event_type, result_code, guest_id, reservation_id, actor_id, device_id, metadata)
  VALUES (p_workspace_id, p_voucher_id, p_type, p_result, p_guest_id, p_reservation_id, auth.uid(), p_device_id, coalesce(p_metadata, '{}'::jsonb))
$$;

-- ---------------------------------------------------------------- developer: categories and templates
CREATE FUNCTION public.voucher_category_save(p_workspace_id uuid, p_id uuid, p_name text, p_prefix text,
  p_is_active boolean, p_is_default_manual boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.voucher_categories;
  v_prefix text := upper(btrim(coalesce(p_prefix, '')));
  v_active boolean := coalesce(p_is_active, true);
  v_default boolean := coalesce(p_is_default_manual, false) AND coalesce(p_is_active, true);
BEGIN
  PERFORM private.voucher_require_developer();
  IF v_default THEN
    UPDATE public.voucher_categories SET is_default_manual = false, updated_at = now()
    WHERE workspace_id = p_workspace_id AND is_default_manual AND id IS DISTINCT FROM p_id;
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.voucher_categories (workspace_id, name, prefix, is_active, is_default_manual, created_by)
    VALUES (p_workspace_id, btrim(p_name), v_prefix, v_active, v_default, auth.uid())
    RETURNING * INTO v_row;
  ELSE
    SELECT * INTO v_row FROM public.voucher_categories WHERE id = p_id AND workspace_id = p_workspace_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Kategori tidak ditemukan di outlet ini.';
    END IF;
    IF v_row.prefix <> v_prefix AND EXISTS (SELECT 1 FROM public.vouchers WHERE category_id = p_id) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Awalan kode terkunci karena kategori ini sudah punya voucher.';
    END IF;
    UPDATE public.voucher_categories AS c
    SET name = btrim(p_name), prefix = v_prefix, is_active = v_active, is_default_manual = v_default, updated_at = now()
    WHERE c.id = p_id
    RETURNING * INTO v_row;
  END IF;
  RETURN to_jsonb(v_row) - 'created_by';
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Awalan kode sudah dipakai kategori lain di outlet ini.';
END
$$;

-- Saving a template always writes a new version; batches keep the version they were made with.
CREATE FUNCTION public.voucher_template_save(p_workspace_id uuid, p_template_id uuid, p_name text, p_image_path text,
  p_image_width_px integer, p_image_height_px integer, p_print_width_cm numeric, p_print_height_cm numeric,
  p_qr_x_pct numeric, p_qr_y_pct numeric, p_qr_size_cm numeric, p_show_short_code boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_template public.voucher_templates;
  v_version public.voucher_template_versions;
BEGIN
  PERFORM private.voucher_require_developer();
  IF split_part(coalesce(p_image_path, ''), '/', 1) <> p_workspace_id::text THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Gambar template harus berada di folder outlet ini.';
  END IF;
  IF p_template_id IS NULL THEN
    INSERT INTO public.voucher_templates (workspace_id, name, created_by)
    VALUES (p_workspace_id, btrim(p_name), auth.uid()) RETURNING * INTO v_template;
  ELSE
    UPDATE public.voucher_templates SET name = btrim(p_name)
    WHERE id = p_template_id AND workspace_id = p_workspace_id RETURNING * INTO v_template;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan di outlet ini.';
    END IF;
  END IF;
  INSERT INTO public.voucher_template_versions (template_id, version_no, image_path, image_width_px, image_height_px,
    print_width_cm, print_height_cm, qr_x_pct, qr_y_pct, qr_size_cm, show_short_code, created_by)
  SELECT v_template.id, coalesce(max(v.version_no), 0) + 1, p_image_path, p_image_width_px, p_image_height_px,
    p_print_width_cm, p_print_height_cm, p_qr_x_pct, p_qr_y_pct, coalesce(p_qr_size_cm, 2.5), coalesce(p_show_short_code, true), auth.uid()
  FROM public.voucher_template_versions AS v WHERE v.template_id = v_template.id
  RETURNING * INTO v_version;
  RETURN jsonb_build_object('template', to_jsonb(v_template) - 'created_by', 'version', to_jsonb(v_version) - 'created_by');
END
$$;

CREATE FUNCTION public.voucher_template_set_active(p_template_id uuid, p_is_active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  UPDATE public.voucher_templates SET is_active = p_is_active WHERE id = p_template_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Template tidak ditemukan.';
  END IF;
END
$$;

-- ---------------------------------------------------------------- developer: batches
-- Internal so tests can generate more than the 500-per-batch UI limit when checking for duplicates.
CREATE FUNCTION private.voucher_issue(p_batch public.voucher_batches, p_category_prefix text) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE
  token text;
  short_body text;
  made integer := 0;
  tries integer;
BEGIN
  FOR i IN 1 .. p_batch.quantity LOOP
    tries := 0;
    LOOP
      tries := tries + 1;
      token := 'BV1' || private.voucher_random_b32(26);
      short_body := private.voucher_random_b32(8);
      BEGIN
        INSERT INTO public.vouchers (workspace_id, batch_id, category_id, short_code_hash, short_code_ciphertext,
          short_code_tail, token_hash, token_ciphertext, valid_from, valid_until)
        VALUES (p_batch.workspace_id, p_batch.id, p_batch.category_id,
          private.voucher_hash('s', p_category_prefix || short_body), private.voucher_encrypt(p_category_prefix || '-' || short_body),
          right(short_body, 4), private.voucher_hash('t', token), private.voucher_encrypt(token),
          p_batch.valid_from, p_batch.valid_until);
        made := made + 1;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- A 128-bit collision is practically impossible; retry with fresh randomness anyway.
        IF tries >= 5 THEN RAISE; END IF;
      END;
    END LOOP;
  END LOOP;
  INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, actor_id)
  SELECT v.workspace_id, v.id, v.batch_id, 'created', auth.uid() FROM public.vouchers AS v WHERE v.batch_id = p_batch.id;
  RETURN made;
END
$$;

CREATE FUNCTION public.voucher_batch_create(p_workspace_id uuid, p_category_id uuid, p_template_version_id uuid,
  p_quantity integer, p_valid_from timestamptz, p_valid_until timestamptz, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  category public.voucher_categories;
  batch public.voucher_batches;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan wajib diisi.';
  END IF;
  -- A double tap or retry with the same key returns the batch made the first time.
  INSERT INTO public.voucher_batches (workspace_id, category_id, template_version_id, quantity, valid_from, valid_until, idempotency_key, created_by)
  VALUES (p_workspace_id, p_category_id, p_template_version_id, p_quantity, p_valid_from, p_valid_until, p_request_id, auth.uid())
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING * INTO batch;
  IF batch.id IS NULL THEN
    SELECT * INTO batch FROM public.voucher_batches WHERE idempotency_key = p_request_id AND created_by = auth.uid();
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kunci permintaan sudah dipakai.';
    END IF;
    RETURN jsonb_build_object('batch_id', batch.id, 'created', false, 'quantity', batch.quantity);
  END IF;
  SELECT * INTO category FROM public.voucher_categories WHERE id = p_category_id AND workspace_id = p_workspace_id;
  IF NOT FOUND OR NOT category.is_active THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kategori tidak aktif atau bukan milik outlet ini.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.voucher_template_versions AS v JOIN public.voucher_templates AS t ON t.id = v.template_id
                 WHERE v.id = p_template_version_id AND t.workspace_id = p_workspace_id AND t.is_active) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Template tidak aktif atau bukan milik outlet ini.';
  END IF;
  PERFORM private.voucher_issue(batch, category.prefix);
  RETURN jsonb_build_object('batch_id', batch.id, 'created', true, 'quantity', batch.quantity);
END
$$;

-- ---------------------------------------------------------------- staff: preview, redeem, bind
CREATE FUNCTION public.voucher_preview(p_workspace_id uuid, p_code text, p_prefix text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v public.vouchers;
  reason text;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh memindai voucher di outlet ini.';
  END IF;
  IF NOT private.voucher_take_rate() THEN
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;
  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    RETURN jsonb_build_object('result', 'UNKNOWN');
  END IF;
  reason := private.voucher_block_reason(v, p_workspace_id);
  -- Another outlet's voucher reveals nothing about it beyond the verdict.
  IF reason = 'OTHER_OUTLET' THEN
    RETURN jsonb_build_object('result', reason);
  END IF;
  RETURN jsonb_build_object('result', coalesce(reason, 'OK'), 'voucher', private.voucher_public_view(v));
END
$$;

CREATE FUNCTION public.voucher_redeem(p_workspace_id uuid, p_code text, p_prefix text, p_guest_id uuid,
  p_request_id uuid, p_device_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  guest public.guests;
  v public.vouchers;
  v_id uuid;
  reason text;
  response jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh menukar voucher di outlet ini.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'redeem');
  IF previous IS NOT NULL THEN
    RETURN previous;
  END IF;
  IF NOT private.voucher_take_rate() THEN
    -- Not stored: a later retry with the same key may go through once the minute passes.
    DELETE FROM public.voucher_requests WHERE request_id = p_request_id;
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;

  SELECT * INTO guest FROM public.guests WHERE id = p_guest_id AND workspace_id = p_workspace_id;
  IF NOT FOUND OR btrim(guest.guest_name) = '' OR NOT private.voucher_valid_phone(guest.phone) THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'GUEST_INVALID'));
  END IF;

  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    PERFORM private.voucher_event(p_workspace_id, NULL, 'redeem_rejected', 'UNKNOWN', p_guest_id, NULL, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'UNKNOWN'));
  END IF;
  IF EXISTS (SELECT 1 FROM public.voucher_redemptions WHERE guest_id = p_guest_id AND undone_at IS NULL) THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeem_rejected', 'GUEST_HAS_VOUCHER', p_guest_id, NULL, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'GUEST_HAS_VOUCHER'));
  END IF;

  v_id := v.id;
  -- Layer 2: one atomic conditional update. Two phones racing on one code serialize on the row lock.
  UPDATE public.vouchers
  SET status = 'redeemed', redeemed_guest_id = p_guest_id, redeemed_at = clock_timestamp(), redeemed_by = auth.uid()
  WHERE id = v.id AND workspace_id = p_workspace_id AND status = 'active'
    AND now() >= valid_from AND now() < valid_until
  RETURNING * INTO v;

  IF FOUND THEN
    INSERT INTO public.voucher_redemptions (voucher_id, workspace_id, guest_id, redeemed_at, redeemed_by, device_id)
    VALUES (v.id, v.workspace_id, p_guest_id, v.redeemed_at, auth.uid(), p_device_id);
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeemed', 'OK', p_guest_id, NULL, p_device_id, NULL);
    response := jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v));
  ELSE
    SELECT * INTO v FROM public.vouchers WHERE id = v_id;
    reason := coalesce(private.voucher_block_reason(v, p_workspace_id), 'UNKNOWN');
    PERFORM private.voucher_event(p_workspace_id, v.id, 'redeem_rejected', reason, p_guest_id, NULL, p_device_id, NULL);
    response := jsonb_build_object('result', reason);
    IF reason <> 'OTHER_OUTLET' THEN
      response := response || jsonb_build_object('voucher', private.voucher_public_view(v));
    END IF;
  END IF;
  RETURN private.voucher_finish(p_request_id, response);
END
$$;

CREATE FUNCTION public.voucher_bind(p_workspace_id uuid, p_code text, p_prefix text, p_reservation_id uuid,
  p_request_id uuid, p_device_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  reservation public.reservations;
  v public.vouchers;
  v_id uuid;
  reason text;
  response jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akun ini tidak boleh memasang voucher di outlet ini.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'bind');
  IF previous IS NOT NULL THEN
    RETURN previous;
  END IF;
  IF NOT private.voucher_take_rate() THEN
    DELETE FROM public.voucher_requests WHERE request_id = p_request_id;
    RETURN jsonb_build_object('result', 'RATE_LIMITED');
  END IF;

  -- Lock the reservation so a cancel landing now waits for this bind (and then releases it).
  SELECT * INTO reservation FROM public.reservations WHERE id = p_reservation_id AND workspace_id = p_workspace_id FOR UPDATE;
  IF NOT FOUND OR reservation.status NOT IN ('pending', 'confirmed')
     OR btrim(reservation.guest_name) = '' OR NOT private.voucher_valid_phone(reservation.phone) THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'RESERVATION_INVALID'));
  END IF;

  v := private.voucher_lookup(p_code, p_prefix);
  IF v.id IS NULL THEN
    PERFORM private.voucher_event(p_workspace_id, NULL, 'bind_rejected', 'UNKNOWN', NULL, p_reservation_id, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'UNKNOWN'));
  END IF;
  IF v.status = 'bound' AND v.bound_reservation_id = p_reservation_id THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v)));
  END IF;
  IF EXISTS (SELECT 1 FROM public.vouchers WHERE bound_reservation_id = p_reservation_id AND status = 'bound') THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bind_rejected', 'RESERVATION_HAS_VOUCHER', NULL, p_reservation_id, p_device_id, NULL);
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'RESERVATION_HAS_VOUCHER'));
  END IF;

  v_id := v.id;
  UPDATE public.vouchers
  SET status = 'bound', bound_reservation_id = p_reservation_id, bound_at = clock_timestamp()
  WHERE id = v.id AND workspace_id = p_workspace_id AND status = 'active'
    AND now() >= valid_from AND now() < valid_until
  RETURNING * INTO v;

  IF FOUND THEN
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bound', 'OK', NULL, p_reservation_id, p_device_id, NULL);
    response := jsonb_build_object('result', 'OK', 'voucher', private.voucher_public_view(v));
  ELSE
    SELECT * INTO v FROM public.vouchers WHERE id = v_id;
    reason := coalesce(private.voucher_block_reason(v, p_workspace_id), 'UNKNOWN');
    PERFORM private.voucher_event(p_workspace_id, v.id, 'bind_rejected', reason, NULL, p_reservation_id, p_device_id, NULL);
    response := jsonb_build_object('result', reason);
    IF reason <> 'OTHER_OUTLET' THEN
      response := response || jsonb_build_object('voucher', private.voucher_public_view(v));
    END IF;
  END IF;
  RETURN private.voucher_finish(p_request_id, response);
END
$$;

-- Active prefixes for the manual-entry picker (staff) or every category (developer).
CREATE FUNCTION public.voucher_categories_list(p_workspace_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_current_user_developer() THEN
    RETURN coalesce((SELECT jsonb_agg(to_jsonb(c) - 'created_by' ORDER BY c.is_active DESC, c.name)
                     FROM public.voucher_categories AS c WHERE c.workspace_id = p_workspace_id), '[]');
  END IF;
  IF NOT private.voucher_can_redeem(p_workspace_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Akses voucher ditolak.';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('prefix', c.prefix, 'name', c.name, 'is_default_manual', c.is_default_manual) ORDER BY c.name)
                   FROM public.voucher_categories AS c WHERE c.workspace_id = p_workspace_id AND c.is_active), '[]');
END
$$;

-- ---------------------------------------------------------------- reservation link (triggers)
-- A reserved voucher becomes used when the reservation's guest is created (seat_guest_reservation).
-- It must never block seating, so any failure is logged and the voucher simply stays bound.
CREATE FUNCTION private.voucher_on_guest_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v public.vouchers;
BEGIN
  BEGIN
    UPDATE public.vouchers
    SET status = 'redeemed', redeemed_guest_id = NEW.id, redeemed_at = clock_timestamp(), redeemed_by = auth.uid()
    WHERE bound_reservation_id = NEW.reservation_id AND workspace_id = NEW.workspace_id AND status = 'bound'
      AND now() < valid_until
    RETURNING * INTO v;
    IF FOUND THEN
      INSERT INTO public.voucher_redemptions (voucher_id, workspace_id, guest_id, reservation_id, redeemed_at, redeemed_by)
      VALUES (v.id, v.workspace_id, NEW.id, NEW.reservation_id, v.redeemed_at, auth.uid());
      PERFORM private.voucher_event(v.workspace_id, v.id, 'redeemed', 'OK', NEW.id, NEW.reservation_id, NULL, '{"source":"reservation"}');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.voucher_events (workspace_id, event_type, result_code, guest_id, reservation_id, actor_id, metadata)
    VALUES (NEW.workspace_id, 'redeem_rejected', 'ERROR', NEW.id, NEW.reservation_id, auth.uid(), jsonb_build_object('source', 'reservation', 'error', SQLERRM));
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER guests_voucher_redeem_reserved
AFTER INSERT ON public.guests
FOR EACH ROW WHEN (NEW.reservation_id IS NOT NULL)
EXECUTE FUNCTION private.voucher_on_guest_insert();

-- Cancelling (or deleting) a reservation before the guest arrives releases its voucher.
CREATE FUNCTION private.voucher_on_reservation_release() RETURNS trigger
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
      jsonb_build_object('source', CASE WHEN TG_OP = 'DELETE' THEN 'reservation_deleted' ELSE 'reservation_cancelled' END));
  END LOOP;
  RETURN NULL;
END
$$;

CREATE TRIGGER reservations_voucher_release_on_cancel
AFTER UPDATE OF status ON public.reservations
FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
EXECUTE FUNCTION private.voucher_on_reservation_release();

CREATE TRIGGER reservations_voucher_release_on_delete
AFTER DELETE ON public.reservations
FOR EACH ROW EXECUTE FUNCTION private.voucher_on_reservation_release();

-- ---------------------------------------------------------------- developer: lists, detail, reveal
CREATE FUNCTION public.voucher_list(p_workspace_id uuid, p_status text DEFAULT NULL, p_category_id uuid DEFAULT NULL,
  p_batch_id uuid DEFAULT NULL, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM public.vouchers AS v
              WHERE v.workspace_id = p_workspace_id
                AND (p_category_id IS NULL OR v.category_id = p_category_id)
                AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
                AND (p_status IS NULL OR private.voucher_display_status(v) = p_status)),
    'rows', coalesce((
      SELECT jsonb_agg(r ORDER BY r->>'created_at' DESC) FROM (
        SELECT jsonb_build_object(
          'id', v.id, 'batch_id', v.batch_id, 'category_id', v.category_id, 'category', c.name,
          'code_hint', c.prefix || '-····' || v.short_code_tail,
          'status', private.voucher_display_status(v),
          'valid_from', v.valid_from, 'valid_until', v.valid_until,
          'used_at', v.redeemed_at, 'created_at', v.created_at) AS r
        FROM public.vouchers AS v JOIN public.voucher_categories AS c ON c.id = v.category_id
        WHERE v.workspace_id = p_workspace_id
          AND (p_category_id IS NULL OR v.category_id = p_category_id)
          AND (p_batch_id IS NULL OR v.batch_id = p_batch_id)
          AND (p_status IS NULL OR private.voucher_display_status(v) = p_status)
        ORDER BY v.created_at DESC, v.id
        LIMIT least(greatest(coalesce(p_limit, 100), 1), 500) OFFSET greatest(coalesce(p_offset, 0), 0)
      ) AS page), '[]'));
END
$$;

CREATE FUNCTION public.voucher_batches_list(p_workspace_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', b.id, 'category_id', b.category_id, 'category', c.name, 'quantity', b.quantity,
      'valid_from', b.valid_from, 'valid_until', b.valid_until, 'template_version_id', b.template_version_id,
      'created_at', b.created_at, 'cancelled_at', b.cancelled_at, 'cancel_reason', b.cancel_reason,
      'counts', (SELECT jsonb_object_agg(s, n) FROM (
        SELECT private.voucher_display_status(v) AS s, count(*) AS n FROM public.vouchers AS v WHERE v.batch_id = b.id GROUP BY 1) AS x))
      ORDER BY b.created_at DESC)
    FROM public.voucher_batches AS b JOIN public.voucher_categories AS c ON c.id = b.category_id
    WHERE b.workspace_id = p_workspace_id), '[]');
END
$$;

CREATE FUNCTION public.voucher_templates_list(p_workspace_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'is_active', t.is_active, 'created_at', t.created_at,
      'used', EXISTS (SELECT 1 FROM public.voucher_batches AS b JOIN public.voucher_template_versions AS x ON x.id = b.template_version_id WHERE x.template_id = t.id),
      'latest', (SELECT to_jsonb(v) - 'created_by' FROM public.voucher_template_versions AS v
                 WHERE v.template_id = t.id ORDER BY v.version_no DESC LIMIT 1))
      ORDER BY t.is_active DESC, t.created_at DESC)
    FROM public.voucher_templates AS t WHERE t.workspace_id = p_workspace_id), '[]');
END
$$;

CREATE FUNCTION public.voucher_template_version(p_version_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.voucher_require_developer();
  RETURN (SELECT to_jsonb(v) - 'created_by' FROM public.voucher_template_versions AS v WHERE v.id = p_version_id);
END
$$;

CREATE FUNCTION public.voucher_detail(p_voucher_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  SELECT * INTO v FROM public.vouchers WHERE id = p_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Voucher tidak ditemukan.';
  END IF;
  RETURN jsonb_build_object(
    'id', v.id, 'workspace_id', v.workspace_id, 'batch_id', v.batch_id, 'category_id', v.category_id,
    'short_code', private.voucher_decrypt(v.short_code_ciphertext),
    'status', private.voucher_display_status(v),
    'valid_from', v.valid_from, 'valid_until', v.valid_until,
    'bound_reservation_id', v.bound_reservation_id, 'redeemed_guest_id', v.redeemed_guest_id, 'redeemed_at', v.redeemed_at,
    'voided_at', v.voided_at, 'void_reason', v.void_reason,
    'view', private.voucher_public_view(v),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'type', e.event_type, 'result', e.result_code, 'at', e.occurred_at, 'device_id', e.device_id,
        'actor', coalesce(p.display_name, p.role), 'metadata', e.metadata,
        'guest', CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('id', g.id, 'name', g.guest_name, 'ticket', g.ticket, 'table', g.table_label) END,
        'reservation', CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id', r.id, 'code', r.code, 'name', r.guest_name, 'status', r.status) END)
        ORDER BY e.occurred_at)
      FROM public.voucher_events AS e
      LEFT JOIN public.profiles AS p ON p.id = e.actor_id
      LEFT JOIN public.guests AS g ON g.id = e.guest_id
      LEFT JOIN public.reservations AS r ON r.id = e.reservation_id
      WHERE e.voucher_id = v.id), '[]'));
END
$$;

-- Returns tokens for printing, downloading or sharing, and logs who took how many.
CREATE FUNCTION public.voucher_reveal(p_voucher_ids uuid[], p_purpose text, p_channel text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_out jsonb;
  v_n integer;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_purpose NOT IN ('print', 'download', 'share') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tujuan unduhan tidak dikenal.';
  END IF;
  IF coalesce(array_length(p_voucher_ids, 1), 0) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Pilih 1 sampai 500 voucher.';
  END IF;
  SELECT count(*), jsonb_agg(jsonb_build_object(
      'id', v.id, 'token', private.voucher_decrypt(v.token_ciphertext),
      'short_code', private.voucher_decrypt(v.short_code_ciphertext),
      'batch_id', v.batch_id, 'template_version_id', b.template_version_id,
      'valid_from', v.valid_from, 'valid_until', v.valid_until) ORDER BY v.created_at, v.id)
  INTO v_n, v_out
  FROM public.vouchers AS v JOIN public.voucher_batches AS b ON b.id = v.batch_id
  WHERE v.id = ANY (p_voucher_ids) AND v.status IN ('active', 'bound');
  INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, actor_id, metadata)
  SELECT v.workspace_id, v.id, v.batch_id, CASE WHEN p_purpose = 'share' THEN 'shared' ELSE 'downloaded' END, auth.uid(),
         jsonb_build_object('purpose', p_purpose, 'channel', p_channel, 'count', v_n)
  FROM public.vouchers AS v WHERE v.id = ANY (p_voucher_ids) AND v.status IN ('active', 'bound');
  RETURN coalesce(v_out, '[]');
END
$$;

-- ---------------------------------------------------------------- developer: corrections (all audited)
CREATE FUNCTION public.voucher_void(p_voucher_id uuid, p_reason text, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'void');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  UPDATE public.vouchers SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
  WHERE id = p_voucher_id AND status IN ('active', 'bound')
  RETURNING * INTO v;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  PERFORM private.voucher_event(v.workspace_id, v.id, 'voided', NULL, NULL, v.bound_reservation_id, NULL, jsonb_build_object('reason', btrim(p_reason)));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;

CREATE FUNCTION public.voucher_void_batch(p_batch_id uuid, p_reason text, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  batch public.voucher_batches;
  changed integer;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'void_batch');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO batch FROM public.voucher_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Batch tidak ditemukan.';
  END IF;
  WITH done AS (
    UPDATE public.vouchers SET status = 'voided', voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
    WHERE batch_id = p_batch_id AND status IN ('active', 'bound')
    RETURNING id, workspace_id, bound_reservation_id
  ), logged AS (
    INSERT INTO public.voucher_events (workspace_id, voucher_id, batch_id, event_type, reservation_id, actor_id, metadata)
    SELECT d.workspace_id, d.id, p_batch_id, 'voided', d.bound_reservation_id, auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'via', 'batch')
    FROM done AS d RETURNING 1
  )
  SELECT count(*) INTO changed FROM logged;
  IF batch.cancelled_at IS NULL THEN
    UPDATE public.voucher_batches SET cancelled_at = clock_timestamp(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason) WHERE id = p_batch_id;
  END IF;
  INSERT INTO public.voucher_events (workspace_id, batch_id, event_type, actor_id, metadata)
  VALUES (batch.workspace_id, p_batch_id, 'batch_voided', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'voided', changed));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK', 'voided', changed));
END
$$;

CREATE FUNCTION public.voucher_undo_redeem(p_voucher_id uuid, p_reason text, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  v public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alasan pembatalan pemakaian wajib diisi.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'undo');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO v FROM public.vouchers WHERE id = p_voucher_id AND status = 'redeemed' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  UPDATE public.voucher_redemptions SET undone_at = clock_timestamp(), undone_by = auth.uid(), undo_reason = btrim(p_reason)
  WHERE voucher_id = v.id AND undone_at IS NULL;
  UPDATE public.vouchers SET status = 'active', redeemed_guest_id = NULL, redeemed_at = NULL, redeemed_by = NULL,
    bound_reservation_id = NULL, bound_at = NULL
  WHERE id = v.id;
  PERFORM private.voucher_event(v.workspace_id, v.id, 'undone', NULL, v.redeemed_guest_id, NULL, NULL, jsonb_build_object('reason', btrim(p_reason)));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;

CREATE FUNCTION public.voucher_set_validity(p_voucher_id uuid, p_valid_from timestamptz, p_valid_until timestamptz,
  p_reason text, p_request_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous jsonb;
  v_before public.vouchers;
BEGIN
  PERFORM private.voucher_require_developer();
  IF p_valid_until <= p_valid_from THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tanggal berakhir harus setelah tanggal mulai.';
  END IF;
  previous := private.voucher_claim(p_request_id, 'validity');
  IF previous IS NOT NULL THEN RETURN previous; END IF;
  SELECT * INTO v_before FROM public.vouchers WHERE id = p_voucher_id AND status IN ('active', 'bound') FOR UPDATE;
  IF NOT FOUND THEN
    RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'NOT_CHANGED'));
  END IF;
  UPDATE public.vouchers SET valid_from = p_valid_from, valid_until = p_valid_until WHERE id = p_voucher_id;
  PERFORM private.voucher_event(v_before.workspace_id, v_before.id, 'valid_period_changed', NULL, NULL, NULL, NULL,
    jsonb_build_object('from', jsonb_build_array(v_before.valid_from, v_before.valid_until),
                       'to', jsonb_build_array(p_valid_from, p_valid_until), 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  RETURN private.voucher_finish(p_request_id, jsonb_build_object('result', 'OK'));
END
$$;

-- ---------------------------------------------------------------- grants
DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
           WHERE n.nspname = 'private' AND p.proname LIKE 'voucher\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'voucher\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$grants$;
