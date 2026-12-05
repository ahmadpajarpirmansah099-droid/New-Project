# Backup database BarApp

Supabase paket gratis tidak punya backup. `backup.sh` jalan tiap hari jam 03:00 WIB di VPS backup (user `openbot`) dan menyimpan dump 14 hari terakhir.

- Isi dump: schema `public` + `private` (data aplikasi) dan `auth` (akun staf). Supabase Storage tidak dipakai.
- Lokasi di VPS: `~/barapp-backup/dumps/barapp-YYYY-MM-DD.dump`, log di `~/barapp-backup/backup.log`.
- Password database hanya ada di `~/.pgpass` di VPS (izin 600), tidak pernah di repo.

## Cek backup jalan

```bash
tail -5 ~/barapp-backup/backup.log   # tiap hari harus ada baris "OK"
ls -lh ~/barapp-backup/dumps
```

## Pulihkan

Teruji 2026-12-05: dump dipulihkan ke Postgres 17 kosong di Docker, 53/53 tabel dan 13.206 baris sama persis dengan database asli.

**Ke Postgres biasa (cek isi / ambil data lama):**

```bash
docker run -d --name barapp-restore -e POSTGRES_PASSWORD=pilih-sendiri -v "$PWD:/backup" postgres:17
# buat dulu role + schema yang dipakai Supabase, supaya policy dan default kolom ikut terbuat:
docker exec barapp-restore psql -U postgres -c "create role anon nologin; create role authenticated nologin; create role service_role nologin; create role supabase_admin nologin; create role supabase_auth_admin nologin; create schema extensions; create extension pgcrypto schema extensions; create extension \"uuid-ossp\" schema extensions;"
docker exec barapp-restore pg_restore -U postgres -d postgres --no-owner --no-acl /backup/barapp-YYYY-MM-DD.dump
```

Satu error `schema "public" already exists` itu normal.

**Ke project Supabase baru (kalau project lama hilang), belum pernah dites:**

```bash
CONN="host=<pooler-host-baru> port=5432 user=postgres.<ref-baru> dbname=postgres"
pg_restore --no-owner -n public -n private -d "$CONN" barapp-YYYY-MM-DD.dump
pg_restore --no-owner --data-only -n auth -t users -t identities -d "$CONN" barapp-YYYY-MM-DD.dump
```

Lalu ganti URL dan key Supabase di frontend dan deploy ulang edge function `auth-login`.

## Pasang ulang di VPS baru

1. Pasang `postgresql-client-17` dari repo resmi PostgreSQL (`postgresql-common`, lalu `/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y`).
2. Tulis `~/.pgpass` (izin 600): `<pooler-host>:5432:postgres:postgres.<ref>:<password>`.
3. Salin `backup.sh` ke `~/barapp-backup/`, `chmod 700`, jalankan sekali.
4. `crontab -e`: `0 3 * * * /home/<user>/barapp-backup/backup.sh >> /home/<user>/barapp-backup/backup.log 2>&1` (jam mengikuti zona waktu VPS).
