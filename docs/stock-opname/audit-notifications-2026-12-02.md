# Audit Stock Opname dan notifikasi — 2 Desember 2026

## 1. Perilaku yang disengaja

- Toast sukses hanya tampil setelah operasi database mengembalikan hasil berhasil. Simpan Stock Awal, Barang Masuk, Pengeluaran/Move, Produksi WIP, Sales, dan penyelesaian opname memakai jalur yang sama.
- Impor Excel hanya mengisi draft lokal; pesannya menyebut jumlah baris dan meminta pemeriksaan sebelum konfirmasi. Ekspor menampilkan hasil siap diunduh atau kegagalan.
- Batalkan transaksi, koreksi Move, buka ulang opname, konfirmasi Stock Awal, reset Stock Awal, dan perubahan aktivasi Stock Opname memberi hasil yang jelas.
- Kegagalan transaksi mempertahankan draft. Draft lokal yang gagal dihapus setelah komit database dilaporkan sebagai masalah pembersihan draft, bukan sebagai transaksi gagal.

## 2. Batas keamanan

- Audit Supabase dilakukan dengan query baca saja. Tidak ada perubahan tabel, payload Stock Opname, migrasi, RLS, RPC, akun, atau konfigurasi proyek.
- Tabel status dan scope Stock Opname memiliki RLS aktif; kebijakan yang terlihat hanya memberi SELECT kepada anggota yang lolos pemeriksaan scope. RPC publik untuk Stock Opname menolak role `anon`; helper memeriksa user login, role admin divisi, keanggotaan workspace/divisi, dan status scope.
- `private.so_mutate` memakai kunci transaksi bersama, pemeriksaan revision, dan ID permintaan idempoten sebelum menulis. Batas ini dipertahankan.

## 3. Detail implementasi

- `assets/js/stock-opname-ui.js`: toast hasil berhasil/gagal untuk simpan, batal, koreksi Move, perubahan periode, impor/ekspor, pemulihan draft, dan tujuan Move. Pesan simpan membedakan transaksi baru dan edit.
- `tests/stock-opname-ui.test.js`: regresi untuk toast setiap tipe transaksi, aksi riwayat/periode, kegagalan ekspor, dan kasus draft lokal gagal dibersihkan setelah transaksi berhasil.
- Tidak ada migrasi database atau perubahan pada autentikasi dan penyimpanan draft.

## 4. Keterbatasan yang diketahui

- Notifikasi adalah toast dan pesan dalam halaman. Tidak ada push notification atau notifikasi sistem perangkat.
- Toast ekspor berarti fungsi Excel selesai tanpa error; browser tetap menentukan apakah unduhan disimpan.
- Bila jaringan terputus setelah server menerima transaksi, pengguna perlu memuat ulang dan memeriksa riwayat. Retry atas draft dan ID permintaan yang sama tetap mengikuti pengaman idempotensi di server.

## 5. Risiko yang masih perlu ditindaklanjuti

- **Tinggi — saldo tujuan Move:** fungsi produksi `private.so_mutate` belum memuat perbaikan jalur `periods` untuk pembaruan saldo awal divisi tujuan. Migrasi sumber `20261127100000_stock_opname_move_target_opening_path.sql` sudah ada di repo; pengujian langsung atas transaksi Move lintas divisi belum dilakukan.
- **Tinggi — satuan dasar barang:** trigger `guard_master_item_base_unit` belum ditemukan pada database produksi, meskipun migrasi `20261127101000_guard_master_item_base_unit.sql` ada di repo. Perubahan satuan dasar barang yang sudah memiliki riwayat stok berisiko mengubah arti angka historis.
- **Sedang — harga invoice:** fungsi produksi `private.so_mutate` belum memuat baseline harga invoice dari `20261126120000_stock_opname_invoice_price_baseline.sql`. Edit atau pembatalan penerimaan invoice berisiko mengembalikan harga Master Barang ke nilai yang tidak sesuai urutan invoice.
- Riwayat migrasi Supabase tercatat sampai `20261119144948`; pemeriksaan fungsi menunjukkan sebagian logika kalender-bulan dan batas Sales sudah aktif, sedangkan tiga patch di atas tidak ada. Karena itu, riwayat migrasi saja tidak cukup untuk menyimpulkan kode database yang sedang berjalan. Rekonsiliasi/apply patch perlu persetujuan karena memengaruhi perhitungan stok dan harga produksi.

## 6. Status verifikasi

- Pemeriksaan agregat baca-saja tidak menemukan bulan opname ganda, dokumen tanpa periode, atau rentang tanggal dokumen yang tidak valid pada state yang diperiksa. Log PostgreSQL 24 jam tidak menunjukkan error yang menyebut `stock_opname` atau `so_mutate`.
- `node --check assets/js/stock-opname-ui.js` dan `git diff --check` lulus.
- `node --test tests/*.test.js`: 209 lulus, 0 gagal.
- PR #476 terbuka; perubahan notifikasi frontend belum digabung atau diterapkan ke Pages.
