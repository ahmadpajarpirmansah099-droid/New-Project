#!/bin/bash
# Daily dump of BarApp's Supabase database, run by cron on the backup VPS. The password comes from ~/.pgpass.
# shortcut: no alert when a run fails, only backup.log; add a notification if nobody reads the log.
set -euo pipefail
umask 077

dir="$HOME/barapp-backup/dumps"
file="$dir/barapp-$(date +%F).dump"
mkdir -p "$dir"
chmod 700 "$dir"

# auth holds staff logins; public + private hold the app data. Not in here: the voucher Vault keys,
# the voucher-templates Storage files and the pg_cron jobs; README.md says how they come back.
# verify-full: stop unless the server proves it is Supabase, so nobody in between can read the dump.
pg_dump -w -Fc -n public -n private -n auth -f "$file.tmp" \
  "host=aws-0-ap-southeast-1.pooler.supabase.com port=5432 user=postgres.niwapjafzaizlnenuyui dbname=postgres sslmode=verify-full sslrootcert=$HOME/barapp-backup/supabase-ca.crt"
mv "$file.tmp" "$file"

# Prune only after a good dump, so a run of failures never deletes the last working backups.
find "$dir" -name 'barapp-*.dump' -mtime +14 -delete
echo "$(date '+%F %T') OK $file $(du -h "$file" | cut -f1)"
