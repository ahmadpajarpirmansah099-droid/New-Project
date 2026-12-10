-- Run with the qr_voucher migrations (20261208100000 onward, incl. 20261208140000 and 20261211090000)
-- and 20261119054415 seating in an isolated test database.
-- Everything rolls back. Concurrency (50 parallel redeems) lives in tests/qr-voucher-concurrency.sh.
BEGIN;

CREATE FUNCTION pg_temp.act(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'RESET ROLE';
  DELETE FROM public.voucher_rate_limits;
  PERFORM set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  IF p_user IS NOT NULL THEN
    EXECUTE 'SET LOCAL ROLE authenticated';
  END IF;
END $$;

CREATE FUNCTION pg_temp.expect(p_ok boolean, p_message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', p_message; END IF;
END $$;

CREATE FUNCTION pg_temp.denied(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END $$;

DO $test$
DECLARE
  dev uuid := gen_random_uuid();
  svc uuid := gen_random_uuid();
  svc_bar uuid := gen_random_uuid();
  adm uuid := gen_random_uuid();
  svc_b uuid := gen_random_uuid();
  ws uuid := gen_random_uuid();
  ws_b uuid := gen_random_uuid();
  div_service uuid := gen_random_uuid();
  div_bar uuid := gen_random_uuid();
  div_service_b uuid := gen_random_uuid();
  today date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  cat uuid;
  cat_kkn uuid;
  ver uuid;
  ver2 uuid;
  res jsonb;
  batch uuid;
  batch_b uuid;
  ids uuid[];
  revealed jsonb;
  tok text[];
  codes text[];
  g uuid[];
  r1 uuid;
  r2 uuid;
  key uuid;
  n integer;
  b public.voucher_batches;
  tpl_a uuid;
  tpl_b uuid;
  out_ids uuid[];
  out_tok text[];
BEGIN
  -- ------------------------------------------------ fixtures (as postgres)
  INSERT INTO auth.users (id) VALUES (dev), (svc), (svc_bar), (adm), (svc_b);
  INSERT INTO public.profiles (id, role) VALUES (dev, 'developer'), (svc, 'service'), (svc_bar, 'service'), (adm, 'admin'), (svc_b, 'service');
  INSERT INTO public.workspaces (id, name) VALUES (ws, 'Outlet A'), (ws_b, 'Outlet B');
  INSERT INTO public.divisions (id, workspace_id, name) VALUES (div_service, ws, 'Service'), (div_bar, ws, 'Bar'), (div_service_b, ws_b, 'Service');
  INSERT INTO public.workspace_memberships (workspace_id, user_id, role)
  VALUES (ws, svc, 'service'), (ws, svc_bar, 'service'), (ws, adm, 'admin'), (ws_b, svc_b, 'service');
  INSERT INTO public.workspace_division_memberships (workspace_id, user_id, division_id)
  VALUES (ws, svc, div_service), (ws, svc_bar, div_bar), (ws, adm, div_service), (ws_b, svc_b, div_service_b);

  PERFORM set_config('request.jwt.claim.sub', svc::text, true);
  INSERT INTO public.guests (id, workspace_id, ticket, guest_name, pack, phone, created_by)
  SELECT gen_random_uuid(), ws, 'T' || i, 'Tamu ' || i, 2, CASE WHEN i = 1 THEN '12' ELSE '0812-3456-78' || lpad(i::text, 2, '0') END, svc
  FROM generate_series(1, 8) AS i;
  SELECT array_agg(id ORDER BY ticket) INTO g FROM public.guests WHERE workspace_id = ws;
  -- g[1] has an invalid phone; ticket order is T1, T2, ... T8.
  INSERT INTO public.reservations (id, workspace_id, code, reservation_date, reservation_time, guest_name, pack, phone, status, created_by)
  VALUES (gen_random_uuid(), ws, 'R1', today, '19:00', 'Reservasi Satu', 2, '+6281234567890', 'pending', svc),
         (gen_random_uuid(), ws, 'R2', today, '20:00', 'Reservasi Dua', 2, '081234567891', 'pending', svc);
  SELECT id INTO r1 FROM public.reservations WHERE code = 'R1';
  SELECT id INTO r2 FROM public.reservations WHERE code = 'R2';

  -- ------------------------------------------------ developer setup
  PERFORM pg_temp.act(dev);
  res := public.voucher_category_save(ws, NULL, 'Promo Lebaran', ' vch ', true, true);
  cat := (res->>'id')::uuid;
  PERFORM pg_temp.expect(res->>'prefix' = 'VCH' AND (res->>'is_default_manual')::boolean, 'prefix normalized and default set');
  cat_kkn := (public.voucher_category_save(ws, NULL, 'Kopi Kenangan', 'KKN', true, true)->>'id')::uuid;
  PERFORM pg_temp.expect((SELECT count(*) FROM jsonb_array_elements(public.voucher_categories_list(ws)) AS c WHERE (c->>'is_default_manual')::boolean) = 1,
    'only one default category');
  BEGIN
    PERFORM public.voucher_category_save(ws, NULL, 'Dobel', 'VCH', true, false);
    RAISE EXCEPTION 'FAILED: duplicate prefix accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ver := ((public.voucher_template_save(ws, NULL, 'Template A', ws || '/a.png', 1000, 600, 8.5, 5.1, 70, 30, 2.5, true))->'version'->>'id')::uuid;

  key := gen_random_uuid();
  res := public.voucher_batch_create(ws, cat, ver, 6, now() - interval '1 hour', now() + interval '1 day', key);
  batch := (res->>'batch_id')::uuid;
  PERFORM pg_temp.expect((res->>'created')::boolean AND (res->>'quantity')::int = 6, 'batch created');
  res := public.voucher_batch_create(ws, cat, ver, 6, now() - interval '1 hour', now() + interval '1 day', key);
  PERFORM pg_temp.expect(NOT (res->>'created')::boolean AND (res->>'batch_id')::uuid = batch, 'same key returns the same batch');

  -- ------------------------------------------------ template delete: unused goes, used stays
  tpl_a := (public.voucher_template_version(ver)->>'template_id')::uuid;
  tpl_b := (public.voucher_template_save(ws, NULL, 'Template B', ws || '/b.png', 1000, 600, 8.5, 5.1, 70, 30, 2.5, true)->'template'->>'id')::uuid;
  PERFORM public.voucher_template_delete(ws, tpl_b);
  PERFORM pg_temp.expect(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.voucher_templates_list(ws)) AS t WHERE (t->>'id')::uuid = tpl_b), 'unused template deleted');
  BEGIN
    PERFORM public.voucher_template_delete(ws, tpl_a);
    RAISE EXCEPTION 'FAILED: template used by a batch was deleted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM pg_temp.expect(EXISTS (SELECT 1 FROM jsonb_array_elements(public.voucher_templates_list(ws)) AS t WHERE (t->>'id')::uuid = tpl_a), 'used template kept');
  BEGIN
    PERFORM public.voucher_template_delete(ws_b, tpl_a);
    RAISE EXCEPTION 'FAILED: template deleted from another outlet';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  BEGIN
    PERFORM public.voucher_category_save(ws, cat, 'Promo Lebaran', 'ABC', true, false);
    RAISE EXCEPTION 'FAILED: prefix changed after vouchers exist';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  SELECT array_agg((x->>'id')::uuid ORDER BY x->>'id') INTO ids FROM jsonb_array_elements(public.voucher_list(ws, NULL, NULL, batch)->'rows') AS x;
  PERFORM pg_temp.expect(array_length(ids, 1) = 6, 'list shows the 6 vouchers');
  PERFORM pg_temp.expect((SELECT bool_and(x->>'code_hint' ~ '^VCH-····[0-9A-Z]{4}$' AND x->>'status' = 'active' AND x->>'token' IS NULL)
                          FROM jsonb_array_elements(public.voucher_list(ws)->'rows') AS x), 'list masks codes and hides tokens');

  revealed := public.voucher_reveal(ids, 'print');
  SELECT array_agg(x->>'token' ORDER BY x->>'id'), array_agg(x->>'short_code' ORDER BY x->>'id') INTO tok, codes
  FROM jsonb_array_elements(revealed) AS x;
  PERFORM pg_temp.expect((SELECT bool_and(t ~ '^BV1[0-9A-HJKMNP-TV-Z]{26}$') FROM unnest(tok) AS t), 'token format BV1 + 26 Crockford chars');
  PERFORM pg_temp.expect((SELECT bool_and(c ~ '^VCH-[0-9A-HJKMNP-TV-Z]{8}$') FROM unnest(codes) AS c), 'short code format');

  -- ------------------------------------------------ access
  PERFORM pg_temp.act(adm);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_preview(%L, %L)', ws, tok[1])), 'admin cannot scan');
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_list(%L)', ws)), 'admin cannot list');
  PERFORM pg_temp.act(svc_bar);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_preview(%L, %L)', ws, tok[1])), 'service outside the Service division cannot scan');
  PERFORM pg_temp.act(svc_b);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_preview(%L, %L)', ws, tok[1])), 'other outlet service cannot scan this outlet');
  PERFORM pg_temp.expect(public.voucher_preview(ws_b, tok[1])->>'result' = 'OTHER_OUTLET', 'voucher from another outlet');
  PERFORM pg_temp.expect(public.voucher_preview(ws_b, tok[1]) - 'result' = '{}'::jsonb, 'other outlet learns nothing else');
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_reveal(ARRAY[%L]::uuid[], %L)', ids[1], 'print')), 'service cannot reveal tokens');
  PERFORM pg_temp.expect(pg_temp.denied('SELECT count(*) FROM public.vouchers'), 'service cannot read the vouchers table');

  -- ------------------------------------------------ preview is read-only
  PERFORM pg_temp.act(NULL);
  SELECT count(*) INTO n FROM public.voucher_events;
  PERFORM pg_temp.act(svc);
  res := public.voucher_preview(ws, tok[1]);
  PERFORM pg_temp.expect(res->>'result' = 'OK' AND res->'voucher'->>'category' = 'Promo Lebaran', 'preview OK');
  PERFORM pg_temp.expect(res::text NOT LIKE '%' || tok[1] || '%' AND res::text NOT LIKE '%' || codes[1] || '%', 'preview never echoes the code');
  PERFORM pg_temp.act(NULL);
  PERFORM pg_temp.expect((SELECT count(*) FROM public.voucher_events) = n, 'preview writes no history');

  -- ------------------------------------------------ redeem (walk-in)
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[1], NULL, g[1], gen_random_uuid())->>'result' = 'GUEST_INVALID', 'invalid phone blocks redeem');
  key := gen_random_uuid();
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[1], NULL, g[2], key)->>'result' = 'OK', 'redeem OK');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[1], NULL, g[2], key)->>'result' = 'OK', 'retry with the same key returns the original OK');
  res := public.voucher_redeem(ws, tok[1], NULL, g[3], gen_random_uuid());
  PERFORM pg_temp.expect(res->>'result' = 'ALREADY_USED' AND res->'voucher'->>'used_at' IS NOT NULL, 'second redeem says already used, with time');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[2], NULL, g[2], gen_random_uuid())->>'result' = 'GUEST_HAS_VOUCHER', 'one voucher per visit');

  -- guest detail: which voucher this guest used (migration 20261208120000)
  res := public.voucher_for_guest(ws, g[2]);
  PERFORM pg_temp.expect(res->>'code_hint' ~ '^VCH-····[0-9A-Z]{4}$' AND res->>'category' = 'Promo Lebaran' AND res->>'redeemed_at' IS NOT NULL, 'guest detail shows the masked voucher');
  PERFORM pg_temp.expect(public.voucher_for_guest(ws, g[4]) IS NULL, 'guest without a voucher shows nothing');
  PERFORM pg_temp.act(svc_bar);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_for_guest(%L, %L)', ws, g[2])), 'service outside the Service division cannot look up');
  PERFORM pg_temp.act(svc_b);
  PERFORM pg_temp.expect(pg_temp.denied(format('SELECT public.voucher_for_guest(%L, %L)', ws, g[2])), 'other outlet cannot look up');
  PERFORM pg_temp.act(svc);

  -- manual entry: chosen prefix + 8 characters, case, spaces and dashes forgiven
  PERFORM pg_temp.expect(public.voucher_preview(ws, lower(substr(codes[2], 5, 4)) || ' - ' || lower(substr(codes[2], 9)), 'VCH')->>'result' = 'OK', 'manual body with prefix');
  PERFORM pg_temp.expect(public.voucher_preview(ws, lower(codes[2]), NULL)->>'result' = 'OK', 'manual full code');
  PERFORM pg_temp.expect(public.voucher_preview(ws, substr(codes[2], 5), 'KKN')->>'result' = 'UNKNOWN', 'wrong prefix is unknown');
  PERFORM pg_temp.expect(public.voucher_preview(ws, 'VCH-ZZZZZZZZ', NULL)->>'result' = 'UNKNOWN', 'made-up code is unknown');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, substr(codes[2], 5), 'VCH', g[3], gen_random_uuid())->>'result' = 'OK', 'manual redeem OK');

  -- ------------------------------------------------ reservation: bind, release on cancel, use on arrival
  PERFORM pg_temp.expect(public.voucher_bind(ws, tok[3], NULL, r1, gen_random_uuid())->>'result' = 'OK', 'bind to reservation');
  PERFORM pg_temp.expect(public.voucher_bind(ws, tok[3], NULL, r1, gen_random_uuid())->>'result' = 'OK', 'binding again to the same reservation is fine');
  PERFORM pg_temp.expect(public.voucher_bind(ws, tok[4], NULL, r1, gen_random_uuid())->>'result' = 'RESERVATION_HAS_VOUCHER', 'one voucher per reservation');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[3], NULL, g[4], gen_random_uuid())->>'result' = 'BOUND_ELSEWHERE', 'bound voucher cannot be used by a walk-in');
  PERFORM pg_temp.act(NULL);
  PERFORM set_config('request.jwt.claim.sub', svc::text, true);
  UPDATE public.reservations SET status = 'cancelled' WHERE id = r1;
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_preview(ws, tok[3])->>'result' = 'OK', 'cancelled reservation releases the voucher');
  PERFORM pg_temp.expect(public.voucher_bind(ws, tok[3], NULL, r2, gen_random_uuid())->>'result' = 'OK', 'released voucher binds to another reservation');
  res := public.seat_guest_reservation(r2, 'Meja 5');
  PERFORM pg_temp.act(dev);
  res := public.voucher_detail((SELECT x.id FROM unnest(ids) AS x(id) WHERE x.id = ids[3]));
  PERFORM pg_temp.expect(res->>'status' = 'redeemed' AND (res->>'redeemed_guest_id')::uuid = (SELECT id FROM public.guests WHERE reservation_id = r2),
    'seating the reservation uses its voucher');
  PERFORM pg_temp.expect(EXISTS (SELECT 1 FROM jsonb_array_elements(res->'events') AS e WHERE e->>'type' = 'unbound')
                     AND EXISTS (SELECT 1 FROM jsonb_array_elements(res->'events') AS e WHERE e->>'type' = 'redeemed' AND e->'guest'->>'table' = 'Meja 5'),
    'history shows release and use with the table');

  -- ------------------------------------------------ past reservation answered in Rekap: "Tidak datang" frees, "Datang" closes
  res := public.voucher_batch_create(ws, cat, ver, 2, now() - interval '1 hour', now() + interval '1 day', gen_random_uuid());
  revealed := public.voucher_reveal(ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(public.voucher_list(ws, NULL, NULL, (res->>'batch_id')::uuid)->'rows') AS x), 'print');
  SELECT array_agg((x->>'id')::uuid ORDER BY x->>'id'), array_agg(x->>'token' ORDER BY x->>'id') INTO out_ids, out_tok FROM jsonb_array_elements(revealed) AS x;
  PERFORM pg_temp.act(NULL);
  INSERT INTO public.reservations (workspace_id, code, reservation_date, reservation_time, guest_name, pack, phone, status, created_by)
  VALUES (ws, 'R4', today, '22:00', 'Reservasi Empat', 2, '081234567893', 'pending', svc),
         (ws, 'R5', today, '22:30', 'Reservasi Lima', 2, '081234567894', 'pending', svc);
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_bind(ws, out_tok[1], NULL, (SELECT id FROM public.reservations WHERE workspace_id = ws AND code = 'R4'), gen_random_uuid())->>'result' = 'OK', 'bind before no-show');
  PERFORM pg_temp.expect(public.voucher_bind(ws, out_tok[2], NULL, (SELECT id FROM public.reservations WHERE workspace_id = ws AND code = 'R5'), gen_random_uuid())->>'result' = 'OK', 'bind before arrival');
  PERFORM pg_temp.act(NULL);
  PERFORM set_config('request.jwt.claim.sub', svc::text, true);
  UPDATE public.reservations SET status = 'no_show' WHERE workspace_id = ws AND code = 'R4';
  UPDATE public.reservations SET status = 'arrived' WHERE workspace_id = ws AND code = 'R5';
  PERFORM pg_temp.expect((SELECT status FROM public.vouchers WHERE id = out_ids[1]) = 'active'
    AND EXISTS (SELECT 1 FROM public.voucher_events WHERE voucher_id = out_ids[1] AND event_type = 'unbound' AND metadata->>'source' = 'reservation_no_show'),
    'no-show frees the voucher (20261208140000)');
  PERFORM pg_temp.expect((SELECT status = 'voided' AND bound_reservation_id IS NOT NULL AND voided_by = svc FROM public.vouchers WHERE id = out_ids[2])
    AND EXISTS (SELECT 1 FROM public.voucher_events WHERE voucher_id = out_ids[2] AND event_type = 'voided' AND metadata->>'source' = 'reservation_arrived'),
    'arrival without seating closes the voucher instead of freeing it (20261211090000)');
  PERFORM pg_temp.act(dev);

  -- ------------------------------------------------ undo, then the voucher can be used once more
  PERFORM pg_temp.expect(public.voucher_undo_redeem(ids[1], 'salah scan', gen_random_uuid())->>'result' = 'OK', 'developer undo');
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_for_guest(ws, g[2]) IS NULL, 'undone redemption no longer shows on the guest');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[1], NULL, g[5], gen_random_uuid())->>'result' = 'OK', 'undone voucher redeems again once');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[1], NULL, g[6], gen_random_uuid())->>'result' = 'ALREADY_USED', 'and only once');

  -- ------------------------------------------------ validity edges (now() is fixed inside this transaction)
  PERFORM pg_temp.act(dev);
  PERFORM public.voucher_set_validity(ids[5], now(), now() + interval '1 hour', NULL, gen_random_uuid());
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_preview(ws, tok[5])->>'result' = 'OK', 'valid exactly at start');
  PERFORM pg_temp.act(dev);
  PERFORM public.voucher_set_validity(ids[5], now() - interval '1 hour', now(), NULL, gen_random_uuid());
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_preview(ws, tok[5])->>'result' = 'EXPIRED', 'expired exactly at end');
  PERFORM pg_temp.act(dev);
  PERFORM public.voucher_set_validity(ids[5], now() + interval '1 second', now() + interval '1 hour', NULL, gen_random_uuid());
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_preview(ws, tok[5])->>'result' = 'NOT_YET_ACTIVE', 'not yet active');

  -- ------------------------------------------------ void batch: twice, used ones untouched, bound reservation kept
  PERFORM public.voucher_bind(ws, tok[6], NULL, (SELECT id FROM public.reservations WHERE code = 'R1'), gen_random_uuid());
  PERFORM pg_temp.act(NULL);
  INSERT INTO public.reservations (workspace_id, code, reservation_date, reservation_time, guest_name, pack, phone, status, created_by)
  VALUES (ws, 'R3', today, '21:00', 'Reservasi Tiga', 2, '081234567892', 'pending', svc);
  PERFORM pg_temp.act(svc);
  PERFORM pg_temp.expect(public.voucher_bind(ws, tok[6], NULL, (SELECT id FROM public.reservations WHERE code = 'R3'), gen_random_uuid())->>'result' = 'OK', 'bind before batch void');
  PERFORM pg_temp.act(dev);
  res := public.voucher_void_batch(batch, 'promo dihentikan', gen_random_uuid());
  PERFORM pg_temp.expect((res->>'voided')::int = 3, 'void batch hits active and bound only (ids 4, 5, 6)');
  res := public.voucher_void_batch(batch, 'promo dihentikan', gen_random_uuid());
  PERFORM pg_temp.expect((res->>'voided')::int = 0, 'second void changes nothing');
  PERFORM pg_temp.expect((SELECT count(*) FROM jsonb_array_elements(public.voucher_list(ws, 'redeemed', NULL, batch)->'rows')) = 3, 'used vouchers stay used');
  PERFORM pg_temp.act(NULL);
  PERFORM pg_temp.expect((SELECT status FROM public.reservations WHERE code = 'R3') = 'pending', 'reservation survives the void');
  PERFORM pg_temp.expect((SELECT count(*) FROM public.voucher_events WHERE batch_id = batch AND event_type = 'batch_voided') = 2, 'each void call is audited');

  -- ------------------------------------------------ layer 3: database refuses a second live redemption even if code is bypassed
  BEGIN
    INSERT INTO public.voucher_redemptions (voucher_id, workspace_id, guest_id) VALUES (ids[1], ws, g[7]);
    RAISE EXCEPTION 'FAILED: second live redemption accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- ------------------------------------------------ rate limit: 30 lookups per minute per account
  PERFORM pg_temp.act(svc);
  FOR i IN 1 .. 30 LOOP
    PERFORM public.voucher_preview(ws, 'VCH-' || lpad(i::text, 8, '0'));
  END LOOP;
  PERFORM pg_temp.expect(public.voucher_preview(ws, tok[2])->>'result' = 'RATE_LIMITED', '31st lookup is limited');
  PERFORM pg_temp.expect(public.voucher_redeem(ws, tok[2], NULL, g[7], gen_random_uuid())->>'result' = 'RATE_LIMITED', 'redeem shares the budget');

  -- ------------------------------------------------ duplicates: 10,000 codes, none repeated
  PERFORM pg_temp.act(dev);
  batch_b := (public.voucher_batch_create(ws, cat_kkn, ver, 1, now(), now() + interval '30 days', gen_random_uuid())->>'batch_id')::uuid;
  PERFORM pg_temp.act(NULL);
  SELECT * INTO b FROM public.voucher_batches WHERE id = batch_b;
  b.quantity := 10000;
  PERFORM private.voucher_issue(b, 'KKN');
  PERFORM pg_temp.expect((SELECT count(DISTINCT token_hash) = count(*) AND count(DISTINCT short_code_hash) = count(*) AND count(*) = 10001
                          FROM public.vouchers WHERE batch_id = batch_b), '10,001 distinct tokens and short codes');

  RAISE NOTICE 'qr-voucher.sql: all checks passed';
END
$test$;

ROLLBACK;
