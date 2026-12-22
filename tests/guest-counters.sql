-- Ticket and reservation numbers only move through their functions. Service staff cannot write the
-- counters themselves: a lowered counter hands out numbers that are already taken.
DO $test$
DECLARE
 actor uuid := gen_random_uuid();
 outsider uuid := gen_random_uuid();
 workspace uuid := gen_random_uuid();
 today date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
 booking uuid;
 counter text;
 stmt text;
BEGIN
 INSERT INTO auth.users(id) VALUES (actor), (outsider);
 INSERT INTO public.profiles(id, role) VALUES (actor, 'service'), (outsider, 'service');
 INSERT INTO public.workspaces(id, name) VALUES (workspace, 'Uji Nomor Tiket');
 INSERT INTO public.workspace_memberships(workspace_id, user_id, role) VALUES (workspace, actor, 'service');

 PERFORM set_config('request.jwt.claim.sub', actor::text, true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 ASSERT public.next_guest_ticket(workspace, today) = 'WL-001', 'first ticket';
 ASSERT public.next_reservation_code(workspace, today) = 'RSV-001', 'first reservation code';

 FOREACH counter IN ARRAY ARRAY['guest_counters', 'reservation_counters'] LOOP
  FOREACH stmt IN ARRAY ARRAY[
   format('UPDATE public.%I SET last_number = 0', counter),
   format('DELETE FROM public.%I', counter),
   format('INSERT INTO public.%I(workspace_id, service_date, last_number) VALUES (%L, %L, 500)', counter, workspace, today + 1)
  ] LOOP
   BEGIN
    EXECUTE stmt;
    RAISE EXCEPTION 'Service staff can write a counter: %', stmt;
   EXCEPTION WHEN insufficient_privilege THEN NULL;
   END;
  END LOOP;
 END LOOP;

 -- Seating a reservation still takes the next number.
 INSERT INTO public.reservations(workspace_id, code, reservation_date, reservation_time, guest_name, pack, status)
  VALUES (workspace, 'RSV-001', today, '19:00', 'Tamu Uji', 2, 'pending') RETURNING id INTO booking;
 ASSERT public.seat_guest_reservation(booking, 'Meja 1')->'guest'->>'ticket' = 'WL-002', 'ticket of a seated reservation';

 PERFORM set_config('request.jwt.claim.sub', outsider::text, true);
 FOREACH stmt IN ARRAY ARRAY['next_guest_ticket', 'next_reservation_code'] LOOP
  BEGIN
   EXECUTE format('SELECT public.%I($1, $2)', stmt) USING workspace, today;
   RAISE EXCEPTION 'An outsider can use %', stmt;
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Akses workspace ditolak' THEN RAISE; END IF;
  END;
 END LOOP;
 EXECUTE 'RESET ROLE';
END $test$;
