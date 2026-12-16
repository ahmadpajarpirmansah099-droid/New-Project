# Database schema baseline

`2026-12-16-baseline.sql` is a full snapshot of the production schema: tables,
row level security policies, triggers, the private helper functions, and the access
rights (GRANT, REVOKE, default privileges). It was taken right after migration
20261211090000 and replaces the 2026-12-08 snapshot, which is still in git history.

Why it exists: 17 historical migrations are missing from `../migrations/`, so the
migration folder alone cannot rebuild the database. This file can.

- It contains **no data** and no credentials.
- It assumes a Supabase project, which supplies the `auth` schema and the
  `anon`, `authenticated`, and `service_role` roles.
- `tests/run-sql-tests.sh` builds the CI test database from it, so the access rights
  the tests check must stay in it.
- New changes should still be written as migrations. Refresh this baseline after a
  migration that adds new tables, with one
  `supabase db dump --remote=<project-ref> -s public,private -f supabase/schema/<date>-baseline.sql`
  (needs `supabase login`; one dump, so pg_dump orders the cross-schema dependencies).
  Then point `tests/run-sql-tests.sh` at the new file and at the last migration it includes.
