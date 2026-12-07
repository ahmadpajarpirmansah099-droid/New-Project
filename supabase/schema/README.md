# Database schema baseline

`2026-12-08-baseline.sql` is a full snapshot of the production schema: tables,
row level security policies, triggers, and the private helper functions. It was taken
right after the QR voucher migrations (20261208100000, 20261208100100, 20261208120000) and replaces the
2026-11-20 snapshot, which is still in git history.

Why it exists: 17 historical migrations are missing from `../migrations/`, so the
migration folder alone cannot rebuild the database. This file can.

- It contains **no data** and no credentials.
- It assumes a Supabase project, which supplies the `auth` schema and the
  `anon`, `authenticated`, and `service_role` roles.
- New changes should still be written as migrations. Refresh this baseline after a
  migration that adds new tables, with one `pg_dump --schema-only --no-owner --no-privileges
  -n private -n public` (one dump, so pg_dump orders the cross-schema dependencies).
