#!/usr/bin/env bash
# 50 service accounts redeem the same voucher at the same instant: exactly one may get OK.
# Isolated test database only: the fixtures are committed. Connection comes from PG* env vars.
set -euo pipefail
PSQL=(psql -X -q -t -A -v ON_ERROR_STOP=1)
N=50

read -r WS TOK < <("${PSQL[@]}" -F ' ' <<SQL
SET client_min_messages = warning;
CREATE TEMP TABLE race_out (ws uuid, tok text);
DO \$\$
DECLARE
  dev uuid := gen_random_uuid(); ws uuid := gen_random_uuid(); div uuid := gen_random_uuid();
  u uuid; cat uuid; ver uuid; vid uuid;
BEGIN
  INSERT INTO auth.users (id) VALUES (dev);
  INSERT INTO public.profiles (id, role) VALUES (dev, 'developer');
  INSERT INTO public.workspaces (id, name) VALUES (ws, 'Race outlet');
  INSERT INTO public.divisions (id, workspace_id, name) VALUES (div, ws, 'Service');
  FOR i IN 1..$N LOOP
    u := gen_random_uuid();
    INSERT INTO auth.users (id) VALUES (u);
    INSERT INTO public.profiles (id, role) VALUES (u, 'service');
    INSERT INTO public.workspace_memberships (workspace_id, user_id, role) VALUES (ws, u, 'service');
    INSERT INTO public.workspace_division_memberships (workspace_id, user_id, division_id) VALUES (ws, u, div);
    PERFORM set_config('request.jwt.claim.sub', u::text, true);
    INSERT INTO public.guests (id, workspace_id, ticket, guest_name, pack, phone, created_by)
    VALUES (gen_random_uuid(), ws, 'C' || i, 'Tamu ' || i, 2, '08123456' || lpad(i::text, 4, '0'), u);
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub', dev::text, true);
  cat := (public.voucher_category_save(ws, NULL, 'Race', 'RCE', true, true)->>'id')::uuid;
  ver := (public.voucher_template_save(ws, NULL, 'T', ws || '/t.png', 1000, 600, 8.5, 5.1, 70, 30, 2.5, true)->'version'->>'id')::uuid;
  PERFORM public.voucher_batch_create(ws, cat, ver, 1, now() - interval '1 hour', now() + interval '1 day', gen_random_uuid());
  SELECT id INTO vid FROM public.vouchers WHERE workspace_id = ws;
  INSERT INTO race_out VALUES (ws, public.voucher_reveal(ARRAY[vid], 'print')->0->>'token');
END \$\$;
SELECT ws, tok FROM race_out;
SQL
)

GO=$("${PSQL[@]}" -c "SELECT (clock_timestamp() + interval '3 seconds')::text")
OUT=$(mktemp -d)
for i in $(seq 1 $N); do
  "${PSQL[@]}" -v ws="$WS" -v tok="$TOK" -v t="C$i" -v go="$GO" > "$OUT/$i" <<'SQL' &
SELECT set_config('request.jwt.claim.sub', created_by::text, false) AS uid, id AS gid
FROM public.guests WHERE workspace_id = :'ws'::uuid AND ticket = :'t' \gset
SET ROLE authenticated;
SELECT pg_sleep_until(:'go'::timestamptz) \gset
SELECT public.voucher_redeem(:'ws'::uuid, :'tok', NULL, :'gid'::uuid, gen_random_uuid())->>'result';
SQL
done
wait

cat "$OUT"/* | sort | uniq -c
OK=$(grep -c '^OK$' "$OUT"/* | awk -F: '{s+=$2} END {print s}')
USED=$(grep -c '^ALREADY_USED$' "$OUT"/* | awk -F: '{s+=$2} END {print s}')
ROWS=$("${PSQL[@]}" -c "SELECT count(*) FROM public.voucher_redemptions r JOIN public.vouchers v ON v.id = r.voucher_id WHERE v.workspace_id = '$WS'")
rm -rf "$OUT"
if [ "$OK" = 1 ] && [ "$USED" = $((N - 1)) ] && [ "$ROWS" = 1 ]; then
  echo "qr-voucher-concurrency: PASS (1 OK, $USED ALREADY_USED, 1 redemption row)"
else
  echo "qr-voucher-concurrency: FAIL (OK=$OK ALREADY_USED=$USED rows=$ROWS)" >&2
  exit 1
fi
