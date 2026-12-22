#!/usr/bin/env bash
# While one division saves a Move, an unrelated division must not wait. Both divisions of the Move
# must still wait, so a base-unit change cannot slip in between.
# Isolated test database only: the fixtures are committed. Connection comes from PG* env vars.
set -euo pipefail
PSQL=(psql -X -q -t -A -v ON_ERROR_STOP=1)
U=5e000000-0000-4000-8000-000000000001
W=5e000000-0000-4000-8000-000000000002
FROM=5e000000-0000-4000-8000-00000000000a
TO=5e000000-0000-4000-8000-00000000000b
OTHER=5e000000-0000-4000-8000-00000000000c
DAY="date_trunc('month', now() at time zone 'Asia/Jakarta')::date"
LOGIN="set request.jwt.claim.sub = '$U'; set role authenticated;"
OPENING="jsonb_build_object('date', $DAY, 'counts', '{\"m:a\":{\"qty\":\"20\",\"unit\":\"ML\"}}'::jsonb)"

"${PSQL[@]}" >/dev/null <<SQL
insert into auth.users(id) values ('$U');
insert into public.profiles(id, role) values ('$U', 'admin');
insert into public.workspaces(id, name) values ('$W', 'Uji kunci per divisi');
insert into public.divisions(id, workspace_id, name, is_active) values
 ('$FROM', '$W', 'Asal', true), ('$TO', '$W', 'Tujuan', true), ('$OTHER', '$W', 'Lain', true);
insert into public.workspace_memberships(workspace_id, user_id, role) values ('$W', '$U', 'division_admin');
insert into public.workspace_division_memberships(workspace_id, user_id, division_id)
 select workspace_id, '$U', id from public.divisions where workspace_id = '$W';
insert into public.stock_opname_scopes(division_id, workspace_id, enabled)
 select id, workspace_id, true from public.divisions where workspace_id = '$W';
insert into public.workspace_module_state(workspace_id, division_id, module_key, payload)
 select workspace_id, id, 'master_data:' || id, '{
  "active_scope_id":"test","masterItems":[{"id":"a","scope_id":"test","status":"active","nama_barang":"Susu",
  "satuan_dasar":"ML","konversi_satuan":[{"unit":"ML","factor":1}],"harga_per_satuan_dasar":2}],
  "wips":[],"menus":[],"wipRecipeLines":[],"menuRecipeLines":[]
 }'::jsonb from public.divisions where workspace_id = '$W';
$LOGIN
select public.stock_opname_write('$FROM', 0, gen_random_uuid(), 'initial', $OPENING);
select public.stock_opname_write('$TO', 0, gen_random_uuid(), 'initial', $OPENING);
SQL

"${PSQL[@]}" >/dev/null 2>&1 <<SQL &
$LOGIN
begin;
select public.stock_opname_write('$FROM', 1, gen_random_uuid(), 'save', jsonb_build_object(
 'type', 'expense', 'category', 'Move', 'target', '$TO', 'start', $DAY, 'end', $DAY,
 'lines', '[{"key":"m:a","qty":"1","unit":"ML"}]'::jsonb, 'mapping', '[{"source":"m:a","target":"m:a"}]'::jsonb));
select pg_sleep(30);
SQL
HOLDER="select pid from pg_stat_activity where query like 'select pg_sleep(30)%' and state = 'active'"
for _ in $(seq 100); do [ -n "$("${PSQL[@]}" -c "$HOLDER")" ] && break; sleep 0.1; done
[ -n "$("${PSQL[@]}" -c "$HOLDER")" ] || { echo "stock-opname-division-lock: FAIL (the Move was not saved)" >&2; exit 1; }

# Prints the error of one statement that may wait at most half a second.
try() { "${PSQL[@]}" -c "set lock_timeout = '500ms'" -c "$1" 2>&1 >/dev/null || true; }
unit_change() { try "update public.workspace_module_state set payload = jsonb_set(payload, '{masterItems,0,satuan_dasar}', '\"GR\"') where division_id = '$1'"; }

free=$(try "$LOGIN select public.stock_opname_write('$OTHER', 0, gen_random_uuid(), 'initial', $OPENING)")
from=$(unit_change "$FROM")
to=$(unit_change "$TO")
"${PSQL[@]}" -c "select pg_terminate_backend(pid) from ($HOLDER) h" >/dev/null
wait || true

if [ -z "$free" ] && [[ $from == *"lock timeout"* ]] && [[ $to == *"lock timeout"* ]]; then
  echo "stock-opname-division-lock: PASS"
else
  printf 'stock-opname-division-lock: FAIL\n other division: %s\n origin: %s\n destination: %s\n' "${free:-did not wait}" "$from" "$to" >&2
  exit 1
fi
