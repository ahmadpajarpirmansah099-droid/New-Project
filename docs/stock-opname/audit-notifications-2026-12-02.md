# Audit Stock Opname dan notifikasi — 2 Desember 2026

## 1. Perilaku yang disengaja

- Toast sukses hanya tampil setelah operasi database mengembalikan hasil berhasil. Simpan Stock Awal, Barang Masuk, Pengeluaran/Move, Produksi WIP, Sales, dan penyelesaian opname memakai jalur yang sama.
- Impor Excel hanya mengisi draft lokal; pesannya menyebut jumlah baris dan meminta pemeriksaan sebelum konfirmasi. Ekspor menampilkan hasil siap diunduh atau kegagalan.
- Batalkan transaksi, koreksi Move, buka ulang opname, konfirmasi Stock Awal, reset Stock Awal, dan perubahan aktivasi Stock Opname memberi hasil yang jelas.
- Kegagalan transaksi mempertahankan draft. Draft lokal yang gagal dihapus setelah komit database dilaporkan sebagai masalah pembersihan draft, bukan sebagai transaksi gagal.

## 2. Batas keamanan

- Audit Supabase awal dilakukan dengan query baca saja. Setelah user menyetujui point 2, migrasi `20261127101000_guard_master_item_base_unit.sql` diterapkan ke produksi pada 2 Desember 2026. Migrasi memasang trigger validasi satuan dasar dan tidak mengubah payload/data transaksi.
- Tabel status dan scope Stock Opname memiliki RLS aktif; kebijakan yang terlihat hanya memberi SELECT kepada anggota yang lolos pemeriksaan scope. RPC publik untuk Stock Opname menolak role `anon`; helper memeriksa user login, role admin divisi, keanggotaan workspace/divisi, dan status scope.
- `private.so_mutate` memakai kunci transaksi bersama, pemeriksaan revision, dan ID permintaan idempoten sebelum menulis. Batas ini dipertahankan.

## 3. Detail implementasi

- `assets/js/stock-opname-ui.js`: toast hasil berhasil/gagal untuk simpan, batal, koreksi Move, perubahan periode, impor/ekspor, pemulihan draft, dan tujuan Move. Pesan simpan membedakan transaksi baru dan edit.
- `tests/stock-opname-ui.test.js`: regresi untuk toast setiap tipe transaksi, aksi riwayat/periode, kegagalan ekspor, dan kasus draft lokal gagal dibersihkan setelah transaksi berhasil.
- Migrasi database terpisah memasang guard satuan dasar. Tidak ada perubahan pada autentikasi atau penyimpanan draft.

## 4. Keterbatasan yang diketahui

- Notifikasi adalah toast dan pesan dalam halaman. Tidak ada push notification atau notifikasi sistem perangkat.
- Toast ekspor berarti fungsi Excel selesai tanpa error; browser tetap menentukan apakah unduhan disimpan.
- Bila jaringan terputus setelah server menerima transaksi, pengguna perlu memuat ulang dan memeriksa riwayat. Retry atas draft dan ID permintaan yang sama tetap mengikuti pengaman idempotensi di server.

## 5. Risiko yang masih perlu ditindaklanjuti

- **Tinggi — saldo tujuan Move:** fungsi produksi `private.so_mutate` belum memuat perbaikan jalur `periods` untuk pembaruan saldo awal divisi tujuan. Migrasi sumber `20261127100000_stock_opname_move_target_opening_path.sql` sudah ada di repo; pengujian langsung atas transaksi Move lintas divisi belum dilakukan.
- **Ditangani — satuan dasar barang:** trigger `guard_master_item_base_unit` terpasang dan aktif di produksi. Ia menolak perubahan satuan dasar jika item sudah direferensikan oleh state/periode/dokumen Stock Opname, dengan kunci transaksi untuk mencegah race saat menulis.
- **Sedang — harga invoice:** fungsi produksi `private.so_mutate` belum memuat baseline harga invoice dari `20261126120000_stock_opname_invoice_price_baseline.sql`. Edit atau pembatalan penerimaan invoice berisiko mengembalikan harga Master Barang ke nilai yang tidak sesuai urutan invoice.
- Riwayat migrasi Supabase kini mencatat `20261202053722 guard_master_item_base_unit`. Patch invoice `20261126120000_stock_opname_invoice_price_baseline.sql` dan Move `20261127100000_stock_opname_move_target_opening_path.sql` masih belum diterapkan; perubahan tersebut tetap menunggu persetujuan terpisah.

## 6. Status verifikasi

- Pemeriksaan agregat baca-saja tidak menemukan bulan opname ganda, dokumen tanpa periode, atau rentang tanggal dokumen yang tidak valid pada state yang diperiksa. Log PostgreSQL 24 jam tidak menunjukkan error yang menyebut `stock_opname` atau `so_mutate`.
- `node --check assets/js/stock-opname-ui.js` dan `git diff --check` lulus.
- `node --test tests/*.test.js`: 209 lulus, 0 gagal.
- Notifikasi frontend dan status deploy dicatat pada PR #476. Hasil merge dan deploy dicatat setelah verifikasi.
