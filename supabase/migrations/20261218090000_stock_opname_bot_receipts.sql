-- Bot Barang Masuk: records WA receipts (read from the WA bot's Sheet by the barang-masuk-sync
-- function) as Stock Opname Barang Masuk. It saves through private.so_mutate as a dedicated bot
-- account, so every Stock Opname rule (units, open month, no double save) still applies.
-- Only the service role can call these functions; the bot account itself never signs in.

create table private.so_bot (
  division_id uuid primary key references public.divisions(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
revoke all on table private.so_bot from public, anon, authenticated;

-- Gives a fresh account (created by barang-masuk-sync) a Stock Opname admin seat in one division only.
create function public.stock_opname_bot_link(division uuid, bot uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare w uuid;
begin
  select workspace_id into w from public.divisions where id = division and is_active;
  if w is null then raise exception 'Divisi bot tidak ditemukan atau tidak aktif.'; end if;
  insert into public.profiles(id, display_name, role) values (bot, 'Bot Barang Masuk', 'admin')
    on conflict (id) do nothing;
  if not exists (select 1 from public.profiles where id = bot and role = 'admin') then
    raise exception 'Akun bot harus akun baru.';
  end if;
  insert into public.workspace_memberships(workspace_id, user_id, role) values (w, bot, 'division_admin')
    on conflict do nothing;
  insert into public.workspace_division_memberships(workspace_id, user_id, division_id) values (w, bot, division)
    on conflict do nothing;
  insert into private.so_bot(division_id, user_id) values (division, bot)
    on conflict (division_id) do update set user_id = excluded.user_id;
end $$;

-- Saves one new Barang Masuk as the division's bot. The same request id with the same input is a
-- no-op, so a retry never counts a Sheet row twice.
create function public.stock_opname_bot_receipt(division uuid, request uuid, input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare bot uuid; rev bigint;
begin
  select user_id into bot from private.so_bot where division_id = division;
  if bot is null then raise exception 'Bot Barang Masuk belum terhubung ke divisi ini.'; end if;
  if input->>'type' is distinct from 'receipt' or input ? 'id' then
    raise exception 'Bot hanya boleh mencatat Barang Masuk baru.';
  end if;
  -- so_mutate checks auth.uid(); act as the bot for the rest of this call only.
  perform set_config('request.jwt.claim.sub', bot::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', bot, 'role', 'authenticated')::text, true);
  select revision into rev from public.stock_opname_state where division_id = division;
  return private.so_mutate(division, coalesce(rev, 0), request, 'save', input || '{"_ack_only": true}');
end $$;

revoke all on function public.stock_opname_bot_link(uuid, uuid) from public, anon, authenticated;
revoke all on function public.stock_opname_bot_receipt(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.stock_opname_bot_link(uuid, uuid) to service_role;
grant execute on function public.stock_opname_bot_receipt(uuid, uuid, jsonb) to service_role;
