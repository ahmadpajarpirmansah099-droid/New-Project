# Backup database BarApp

Supabase paket gratis tidak punya backup. `backup.sh` jalan tiap hari jam 03:00 WIB di VPS backup (user `openbot`) dan menyimpan dump 14 hari terakhir.

- Isi dump: schema `public` + `private` (data aplikasi) dan `auth` (akun staf).
- Tidak ikut dump (cara mengembalikannya di bagian Pulihkan):
  - Dua kunci QR Voucher di Supabase Vault, `voucher_hmac_key` dan `voucher_enc_key`. Tanpa nilai yang sama, semua voucher yang sudah dicetak terbaca "tidak dikenal" dan kodenya tidak bisa dicetak ulang. Simpan salinannya sekali (kuncinya tidak pernah berganti) di password manager, jangan di repo, VPS, atau chat.
  - Gambar template voucher di Supabase Storage, bucket `voucher-templates`. Simpan file aslinya tiap kali upload template baru.
  - Jadwal otomatis `pg_cron`: tutup waiting list jam 00:00 WIB dan bersih-bersih sesi User Monitoring.
- Lokasi di VPS: `~/barapp-backup/dumps/barapp-YYYY-MM-DD.dump`, log di `~/barapp-backup/backup.log`.
- Password database hanya ada di `~/.pgpass` di VPS (izin 600), tidak pernah di repo.
- `supabase-ca.crt` adalah sertifikat publik Supabase (bukan rahasia). `backup.sh` menolak server yang tidak cocok dengan sertifikat ini.

## Cek backup jalan

```bash
tail -5 ~/barapp-backup/backup.log   # tiap hari harus ada baris "OK"
ls -lh ~/barapp-backup/dumps
```

Kalau log berisi `certificate verify failed`, Supabase mungkin mengganti sertifikatnya. Unduh yang baru dari dashboard (Database Settings → SSL Configuration), lalu tambahkan ke `~/barapp-backup/supabase-ca.crt` dan ke repo.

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
CONN="host=<pooler-host-baru> port=5432 user=postgres.<ref-baru> dbname=postgres sslmode=verify-full sslrootcert=$HOME/barapp-backup/supabase-ca.crt"
pg_restore --no-owner -n public -n private -d "$CONN" barapp-YYYY-MM-DD.dump
pg_restore --no-owner --data-only -n auth -t users -t identities -d "$CONN" barapp-YYYY-MM-DD.dump
```

Lalu ganti URL dan key Supabase di frontend dan deploy ulang edge function `auth-login`. Sebelum app dipakai lagi, buat ulang yang tidak ikut dump:

1. **Kunci voucher**, dengan nilai dari password manager. Paling aman lewat halaman Vault di dashboard (nama secret persis seperti di bawah). Kalau lewat SQL Editor, hapus query-nya setelah dijalankan, karena SQL Editor menyimpan query.
   ```sql
   select vault.create_secret('<nilai voucher_hmac_key>', 'voucher_hmac_key', 'QR Voucher: HMAC key for token and short code lookup');
   select vault.create_secret('<nilai voucher_enc_key>', 'voucher_enc_key', 'QR Voucher: encryption key for reprinting');
   ```
2. **Bucket template**: jalankan `../migrations/20261208100100_qr_voucher_template_bucket.sql`. Supaya batch lama bisa dicetak ulang, upload file asli tiap template ke path yang sama dengan kolom `image_path` di tabel `voucher_template_versions`. Kalau filenya tidak ada, upload ulang lewat halaman QR Voucher sebagai template baru.
3. **Jadwal otomatis**: aktifkan extension `pg_cron` (Database → Extensions), lalu jalankan blok `select cron.schedule(...)` dari:
   - `../migrations/20261109030000_auto_close_unresolved_guest_waitlist_v1.sql` (tutup waiting list)
   - `../migrations/20261106135100_user_monitoring_sessions_and_activity_v1.sql` (hapus data monitoring lama)
   - `../migrations/20261106141500_user_monitoring_offline_timestamp_v1.sql` (tandai sesi offline)

## Pasang ulang di VPS baru

1. Pasang `postgresql-client-17` dari repo resmi PostgreSQL (`postgresql-common`, lalu `/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y`).
2. Tulis `~/.pgpass` (izin 600): `<pooler-host>:5432:postgres:postgres.<ref>:<password>`.
3. Salin `backup.sh` dan `supabase-ca.crt` ke `~/barapp-backup/`, `chmod 700 backup.sh`, jalankan sekali.
4. `crontab -e`: `0 3 * * * /home/<user>/barapp-backup/backup.sh >> /home/<user>/barapp-backup/backup.log 2>&1` (jam mengikuti zona waktu VPS).
