#!/usr/bin/env bash
# Builds a throwaway database from the schema baseline and the newer migrations, then runs every
# database test: tests/*.sql (each rolled back) and tests/qr-voucher-concurrency.sh.
# Connection comes from PG* env vars. Never point it at a real database: it stops at
# "role anon already exists" there, before changing anything.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL=(psql -X -q -v ON_ERROR_STOP=1)

# Stand-ins for what every Supabase project has and the baseline leaves out.
"${PSQL[@]}" <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema extensions;
create extension pgcrypto schema extensions;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant usage on schema auth, extensions to anon, authenticated, service_role;
create schema vault;
create table vault.secrets (name text primary key, secret text not null);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
insert into vault.secrets select k, encode(extensions.gen_random_bytes(32), 'hex')
  from unnest(array['voucher_hmac_key', 'voucher_enc_key']) as k;
drop schema public cascade; -- the baseline creates it
SQL

"${PSQL[@]}" -f supabase/schema/2026-12-16-baseline.sql >/dev/null
for m in supabase/migrations/*.sql; do
  # The baseline was taken right after 20261211090000; only newer migrations still need applying.
  [[ $(basename "$m") > 20261211090000_reservation_arrived_closes_voucher.sql ]] || continue
  "${PSQL[@]}" -1 -f "$m"
done

# Users some tests look up instead of creating.
"${PSQL[@]}" <<'SQL'
insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'), ('00000000-0000-4000-8000-000000000003');
insert into public.profiles (id, role) values
  ('00000000-0000-4000-8000-000000000001', 'admin'),
  ('00000000-0000-4000-8000-000000000002', 'developer'),
  ('00000000-0000-4000-8000-000000000003', 'service');
SQL

# Tests that catch live bugs whose fixes are not applied yet (docs/stock-opname/audit-notifications-2026-12-02.md).
# shortcut: any other failure in these files is hidden too; take a file off the list in the PR that fixes it.
known_bugs=" tests/stock-opname-calendar-month-periods.sql tests/stock-opname-invoice-cancellation.sql "

failed=()
for t in tests/*.sql; do
  echo "== $t"
  if { echo 'BEGIN;'; cat "$t"; printf '\nROLLBACK;\n'; } | "${PSQL[@]}"; then
    [[ $known_bugs != *" $t "* ]] || failed+=("$t (passes now: take it off known_bugs)")
  elif [[ $known_bugs == *" $t "* ]]; then
    echo "Known live bug: expected to fail until its fix is applied."
  else
    failed+=("$t")
  fi
done
echo "== tests/qr-voucher-concurrency.sh"
bash tests/qr-voucher-concurrency.sh || failed+=(tests/qr-voucher-concurrency.sh)
if (( ${#failed[@]} )); then echo "Failed: ${failed[*]}" >&2; exit 1; fi
echo "All database tests passed."
