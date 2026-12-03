# Implementation and rollout

## Bulan awal dan validasi transaksi — 2 Desember 2026

- **Perilaku yang disengaja** Saat halaman dibuka, Stock Opname mengutamakan bulan berjalan menurut waktu Jakarta. Jika bulan itu sudah selesai dan periode berikutnya tersedia, halaman membuka periode berikutnya. Panah tetap membuka bulan historis, dan Muat Ulang mempertahankan pilihan manual. Setelah simpan, tabel mengikuti bulan transaksi yang tercatat.
- **Batas keamanan** Perubahan pada frontend. Hak akses, aturan server, RLS, dan data Supabase tetap berlaku. Penutupan bulan dengan Stock Awal sementara meminta pengguna menyelesaikan koreksi bulan sebelumnya. Transaksi tetap tersedia pada periode aktif.
- **Implementasi** `assets/js/stock-opname-ui.js` memilih periode dan memvalidasi status menurut tanggal transaksi. `assets/js/app.js` memanggil pemilihan bulan saat halaman dibuka. `index.html` memperbarui versi aset. Konfirmasi tutup dan buka ulang mengirim tanggal awal bulan sebagai identitas periode, termasuk ketika Stock Awal pertama diisi di tengah bulan.
- **Draft dan riwayat** Draft hitung untuk bulan yang masih terbuka dapat dipulihkan ke bulan asal. Menggantinya dengan draft bulan lain memerlukan konfirmasi. Membuka edit transaksi yang sama melanjutkan draft. Riwayat Move menyembunyikan aksi yang sudah dikunci oleh penyesuaian.
- **Keterbatasan** Jika periode bulan berjalan belum dibuat, tampilan menggunakan periode yang tersedia sampai alur penutupan atau transaksi membuat bulan baru. Draft hitung tetap satu per divisi di perangkat. Uji perangkat admin setelah deploy masih diperlukan.
- **Verifikasi** Pemeriksaan baca saja pada Lazy Jennie · Bar menemukan November `reopened` dan Desember `active` dengan Stock Awal `provisional`. Tes frontend mencakup pemilihan periode, pergantian bulan, status tanggal transaksi, draft, dan Move. Perubahan dikirim lewat PR, belum diterapkan saat catatan ini dibuat.

## Tanggal draft transaksi dari bulan selesai — 1 Desember 2026

- Saat form Produksi WIP baru dibuka, tanggal awalnya hari ini menurut Asia/Jakarta. Membuka ulang draft Produksi WIP yang belum tercatat juga mengatur tanggal ke hari ini dan memberitahu pengguna agar memeriksa tanggal produksi sebenarnya. Jumlah draft tetap ada; edit transaksi tercatat tidak mengubah tanggal aslinya.
- Draft transaksi selain Produksi WIP dan Barang Masuk tetap mempertahankan tanggal aslinya saat dipulihkan. Jika tanggal yang dipilih berada di bulan yang sudah ditutup, form menampilkan peringatan dekat tombol simpan dan pengguna memilih tanggal transaksi yang benar melalui pemilih tanggal.
- Validasi sebelum simpan memberi alasan yang jelas tanpa mengubah jumlah draft atau mengirim transaksi ke server. Hak akses server dan aturan periode tetap berlaku.
- Perubahan frontend hanya pada `assets/js/stock-opname-ui.js`, versi aset `index.html`, dan tes regresi. Database, RLS, RPC, autentikasi, penyimpanan lokal, dan data operasional tidak diubah.
- Tes 198 lulus dan 0 gagal, termasuk draft November di tengah periode Desember aktif. Uji tampilan Android setelah penerapan masih diperlukan. Riwayat Produksi WIP 1 Desember pada divisi Bar dibaca tanpa perubahan dan belum memiliki transaksi saat pemeriksaan.

## Hasil fisik dan notifikasi aksi — 30 November 2026

- Tabel menampilkan jumlah dan satuan dari hasil akhir bulan yang dipilih setelah opname selesai. Angka nol tetap ditampilkan, termasuk untuk barang yang hanya ada di hasil historis. Periode yang belum ditutup menampilkan input saat form hitung dibuka.
- Unduh template, ekspor, impor, simpan draft dan simpan transaksi menggunakan notifikasi aplikasi. Impor menyebutkan jumlah baris yang masuk ke draft. Pesan gagal tetap memiliki rincian di halaman, dan keberhasilan simpan transaksi baru ditampilkan sesudah respons dari server.
- Perubahan mencakup `assets/js/stock-opname-ui.js`, versi aset di `index.html` dan pengujian di `tests/stock-opname-ui.test.js`. Sumber hasil tetap respons periode divisi yang berizin. Tidak ada perubahan database, RLS, RPC, autentikasi, hak akses, migrasi, atau penyimpanan lokal.
- Pengujian memeriksa isolasi hasil antarbulan, data historis, satuan hasil dan nol, serta notifikasi sukses dan gagal. Pemeriksaan Android dengan akun admin Bar diperlukan setelah deployment.

## Dialog and draft follow-up — 11 November 2026

See `dialog-draft-2026-11-11.md` for the Android confirmation fix, blank-draft behavior, operational transaction guidance, security boundaries, and remaining device checks. Merge/deploy status is recorded in its implementing PR. No database change is involved.

## Draft retention follow-up — 11 November 2026

See `draft-retention-2026-11-11.md` for the fix that keeps separate local drafts for each Stock Opname form type when users switch between forms. It retains the existing account/workspace/division-scoped localStorage key. PR and deployment status are recorded in that follow-up; there is no database change.

## Web picker follow-up — 11 November 2026

See `web-pickers-2026-11-11.md` for replacing Android-native date and selection popups in Stock Opname with web-styled in-app dialogs. Values and backend flows remain unchanged; rollout is tracked in its implementing PR.

## UI follow-up — 11 November 2026

See `ui-polish-2026-11-11.md` for the FAB overlap/icon fix and shared form styling requested after rollout. This is a frontend-only follow-up with no new migration; its merge/deploy status is tracked separately in the implementing PR. It does not change the database deployment recorded below.

## Follow-up review — 11 November 2026

See `review-followup-2026-11-11.md` for user decisions, intended behavior, security boundaries, fixes, regression coverage, and remaining verification. Following explicit owner approval, PR #227 was merged as `e9b4f752648ac9a2b7001233bf80863afe3a4415`. The corrected `schema.sql` was installed as Supabase migration `20261110183229_stock_opname_phase_one_reviewed_v1` before the merge. Do not apply the original PR #226 SQL.

The follow-up adds guards for cancelled/targetless Moves, separates expense categories from receipt/production/Sales, protects local drafts from silent replacement, and completes the desktop counting columns/master-data guidance. Both SQL scripts passed locally and subsequently against the installed Supabase schema in separate transactions ending in ROLLBACK. Full authenticated browser and responsive verification remain pending.

## Deployment status — 11 November 2026 (Asia/Jakarta)

- Code: PR #226 and PR #227 merged.
- Frontend: [post-merge workflow 42876328652](https://github.com/ahmadpajarpirmansah099-droid/New-Project/actions/runs/42876328652) passed validation and GitHub Pages deployment. The public live login page loaded successfully in the browser. The live `stock-opname-ui.js` and `stock-opname.css` responses were HTTP 200 and matched the reviewed files byte-for-byte.
- Database: migration `20261110183229_stock_opname_phase_one_reviewed_v1` installed. Its SQL is exactly `docs/stock-opname/schema.sql` at PR #227 head `53603691cf909cfeabc33bc2092fd9b10f543068` (Git blob `738b81f8b4d5e81a9bea5af47282e870ed6a2241`).
- Activation: only Lazy Jennie / Bar enabled. One assigned admin and 159 valid inventory catalog rows were found; no other scope was enabled.
- Data: no opening quantities or operational transactions seeded; state/request tables and rollback test workspaces were empty after verification.
- Access: all three new tables have RLS, no anonymous SELECT, and no authenticated direct writes. The four public RPC wrappers are SECURITY INVOKER with authenticated-only execution. A transaction using the assigned admin's database role could read the enabled scope and could not read an unassigned scope.
- Remaining: browser session is unauthenticated. Database-role checks do not prove the complete login, operational UI, responsive layout, or real-account end-to-end flow. Phase two remains deferred.

## Deployment order

1. Review `schema.sql` and apply it as one additive Supabase migration before merging the frontend. The change creates only the Stock Opname tables/functions and enables the existing Lazy Jennie / Bar scope by name. No initial quantities or transactions are seeded.
2. Merge frontend after database checks pass. The navigation remains hidden when the schema is unavailable; other modules continue loading.
3. Verify with the existing Bar division administrator. Developer sees activation controls rather than operational stock data.

Production schema installation is complete. The database scenarios run after installation used isolated fixtures and transactions ending in ROLLBACK; test data did not persist. Operational inventory remains for the assigned administrator to initialize with real quantities.

## Integrity

- Server calculates stock movements, conversion, recipe consumption, invoice prices and variance from the protected master catalog.
- Only division_admin membership plus protected admin profile and explicit division assignment can operate enabled scopes.
- Private SECURITY DEFINER entry helpers check identity and scope; exposed RPC wrappers are SECURITY INVOKER. Tables have RLS and no authenticated write grants.
- Version checks prevent lost inventory updates. Request UUID + payload hash prevents duplicate or mismatched retries.
- Transfers and linked reversals update both scopes in one transaction under a serialization lock.
- Reopening the latest closed period holds the following period. Existing later transactions remain retained and are recomputed against the reconfirmed physical opening.
- Mapping inventory between divisions is explicit and requires the same base unit; independently maintained catalogs need not share IDs.
- Drafts are local to account/workspace/division. A pending-period draft is restored and explicitly saved after opening confirmation; it never silently posts while the opening is pending.

## Validation

- Node suite including the follow-up UI regression tests: 77 passing, 0 failures; syntax checks passed for 21 JavaScript files.
- Rollback database scenarios: initial/production/conversion/Sales without double consumption, overlap guard, invoice price update, WIP waste, atomic Move, optimistic conflict, required counts, variance, pending confirmation, rollover, reopen/hold/reconfirm, linked Move reversal, negative stock, authenticated read/direct-write denial, anonymous rejection.
- PR #226 reported browser fixture checks: direct quantity/unit entry, draft save/restoration after reload, compact form at a 320px iframe viewport (305px content area with scrollbar), equal scrollWidth/clientWidth. These checks use controlled fixtures, not a production account; follow-up visual changes have not been revalidated in an authenticated browser.
- Follow-up database regression scripts both passed on Supabase after migration, with ROLLBACK and no remaining test workspaces. See the follow-up record for cases and access checks.

## Limits and follow-up

- Excel intentionally deferred to phase two.
- Code deployment and database migration are complete; the authenticated production browser smoke test is still required before calling phase one fully verified.
- A single serialization lock favors correctness over throughput for the initial outlet. Full per-document catalog snapshots and JSON period storage should be measured before broad rollout.
- MasterDataStore now conditionally writes the version it loaded, so a stale master editing tab cannot overwrite an invoice price update. It asks the administrator to reload on a conflict.

## Design review

Dense operational ledger, inherited New-Project typography and lime/navy identity, 44px controls, functional transitions and reduced-motion support. AI-slop score 1/10; distinctiveness 8/10; implementation direction readiness 9/10. Remaining visual verification: the authenticated full app shell, beyond the isolated form fixture.

## Koreksi draft opname kosong (2026-11-11)

- **Perilaku yang disengaja:** Saat opname terakhir dibuka untuk koreksi, form mengambil angka fisik yang sudah tersimpan. Draft lokal untuk periode yang sama mempertahankan setiap angka yang sudah diisi, termasuk 0; barang dengan jumlah kosong atau belum ada di draft diisi dari opname tersimpan.
- **Batas keamanan:** Pemulihan memakai data periode dari pembacaan divisi yang sudah dibatasi server. Tidak ada perubahan pada RPC, RLS, autentikasi, data transaksi, atau kunci localStorage.
- **Implementasi:** `assets/js/stock-opname-ui.js` menggabungkan angka fisik tersimpan dengan draft koreksi saat membuka form dan saat menekan Pulihkan Draft. Draft yang diisi kembali disimpan pada perangkat; notifikasi menjelaskan sumber angka tersebut.
- **Keterbatasan:** Angka baru yang sudah tertimpa di penyimpanan perangkat dan belum pernah dikirim ke database tidak bisa dipulihkan dari database. Angka fisik opname terakhir masih tersedia, tetapi koreksi yang belum tersimpan di sana harus diperiksa ulang.
- **Risiko dan verifikasi:** Tes UI mencakup draft kosong, koreksi parsial, angka 0, kolom yang sengaja dikosongkan, dan pemulihan manual; suite lokal 87 lulus, 0 gagal, dan pemeriksaan sintaks lulus. Pengujian visual pada sesi Android admin Bar setelah deploy masih diperlukan. Perubahan frontend saja, tanpa migrasi database.

## Koreksi tanggal 8 November dan form aktif (2026-11-11)

- **Perilaku yang disengaja:** Opname Bar untuk transaksi hingga 8 November 2026 ditandai 8 November, dan periode berikutnya mulai pada batas yang sama. Saat form koreksi sudah terbuka, Muat Ulang mengisi jumlah fisik kosong dari opname tersimpan, mempertahankan jumlah yang sudah diketik (termasuk 0), serta mengembalikan tanggal form yang melewati akhir opname ke tanggal akhir tersebut.
- **Batas keamanan:** Perubahan tampilan hanya menggunakan state dari RPC yang dibatasi divisi. Tidak mengubah hak akses, autentikasi, RLS, RPC, struktur database, atau kunci draft.
- **Data:** Koreksi terarah pada `public.stock_opname_state` divisi Lazy Jennie · Bar dari revision 15 ke 16: `periods[0].end` dan `periods[1].start` diubah dari `2026-11-11` ke `2026-11-08`. Pembaruan memakai syarat revision, ID/status kedua periode, tanggal lama, tidak ada transaksi periode pertama setelah 8 November, dan tidak ada transaksi pada periode kedua. Verifikasi sesudahnya: 105 hasil, 105 stok fisik, 214 transaksi tetap ada.
- **Implementasi dan risiko:** `assets/js/stock-opname-ui.js` memperbaiki pemulihan pada draft yang berisi baris dengan jumlah kosong dan pada tombol Muat Ulang. Jumlah kosong yang sengaja dibersihkan akan kembali ke angka opname sebelumnya; pengguna perlu mengetik `0` untuk fisik nol. Angka koreksi yang sebelumnya sudah tertimpa sebelum masuk database tidak dapat dipulihkan persis.
- **Verifikasi:** 88 tes otomatis lokal lulus, 0 gagal; pemeriksaan sintaks lulus. Pemeriksaan form pada Android dengan akun admin Bar setelah deploy masih diperlukan. Perubahan antarmuka melalui PR lanjutan; data tanggal dikoreksi langsung tanpa migration.

## Pembatalan koreksi opname 8 November (2026-11-11)

- **Perilaku yang disengaja:** Atas permintaan admin Bar, opname terakhir tanggal 8 November kembali berstatus selesai, dan periode lanjutan aktif. Draft koreksi untuk periode lama diabaikan ketika halaman dimuat ulang agar tidak terbawa ke form periode berikutnya.
- **Batas keamanan:** Koreksi data hanya pada divisi Bar dengan revision guard dan pemeriksaan ID/status periode, tanggal, serta satu transaksi yang muncul sesudah opname ditutup. Tidak ada perubahan RLS, RPC, autentikasi, struktur database, atau kunci penyimpanan demo.
- **Implementasi data:** `stock_opname_state` revision 17 → 18. Status periode pertama `reopened → closed`, periode lanjutan `held → active`. Barang Masuk Scone Cake 600 GR tanggal 2 November yang tersimpan saat koreksi dipertahankan; satu baris hasil Scone Cake dihitung ulang: sistem 97 → 697 GR, fisik 568 GR, selisih 471 → −129 GR, nilai Rp76.537,5 → Rp−20.962,5. Seluruh 215 transaksi dipertahankan.
- **Verifikasi:** 105 hasil dan 105 stok fisik tetap ada. Pengecekan seluruh barang terhadap perhitungan saldo, fisik, selisih unit, selisih rupiah, dan stok awal periode berikutnya menghasilkan 0 ketidakcocokan. Tes frontend lokal 89 lulus, 0 gagal; sintaks lulus.
- **Keterbatasan dan risiko:** Draft koreksi lokal perangkat tidak dapat dihapus dari database; frontend menghapusnya saat pengguna memuat ulang atau mencoba membuka form lama. Angka yang hanya ada di draft lama tidak digunakan dalam hasil opname yang sudah selesai. Pemeriksaan langsung pada Android admin Bar setelah deploy masih diperlukan.

## Riwayat per fitur — 11 November 2026

1. Perilaku disengaja: Riwayat Stock Awal, Pengeluaran (termasuk Move), Barang Masuk, Produksi WIP, Sales, dan hasil Stock Opname dipilih masing-masing. Membuka form memilih riwayatnya; daftar lain dapat dipilih tanpa mengubah draft. Setiap daftar menampilkan 10 catatan terlebih dahulu, lalu tombol untuk menampilkan lebih banyak.
2. Batas keamanan: tampilan hanya memfilter data lingkup yang sudah diperoleh lewat akses Stock Opname; hak Edit, Batalkan, dan penyesuaian Move tetap mengikuti batas periode dan status sebelumnya. Tidak mengubah otorisasi server.
3. Implementasi: `assets/js/stock-opname-ui.js`, `assets/css/stock-opname.css`, `index.html`, dan `tests/stock-opname-ui.test.js`. Stock Awal dibaca dari snapshot periode; rincian transaksi dan hasil opname tetap dapat dibuka. Cache URL aset diperbarui.
4. Keterbatasan: pilihan riwayat kembali ke Stock Opname setelah halaman/login dimuat ulang; hal ini tidak memengaruhi data. Tidak ada migrasi, RPC, RLS, autentikasi, atau kunci penyimpanan yang berubah.
5. Risiko yang masih perlu diuji: tampilan fisik pada akun admin Bar dan perangkat Android 320px setelah deploy; Chromium lokal tidak dapat dijalankan karena sandbox menolak socket.
6. Verifikasi: 91 tes Node lulus, 0 gagal; `node --check` lulus. Status PR, merge, dan Pages dilaporkan terpisah setelah penerapan.

## 11 November 2026: pergantian Stock Awal harian dan pencarian Barang Masuk

1. Intended behavior: hasil Stock Opname tanggal X menjadi Stock Awal tanggal X+1. Barang Masuk memilih nama barang satu per satu melalui saran pencarian; beberapa barang tetap disimpan bersama sebagai satu transaksi.
2. Security boundaries: tidak ada perubahan role, RLS, hak akses, RPC publik, struktur tabel, atau data historis transaksi. Fungsi private.so_mutate tetap SECURITY DEFINER dan privilege lama. Kunci waitlist_frontend_demo_v1 tidak disentuh.
3. Implementation: migrasi Supabase 20261111072028 / stock_opname_next_day_opening_and_lj_bar_date_fix_20261111 memperbaiki activate dan reactivate. Koreksi terjaga pada Bar / Lazy Jennie mengubah hanya tanggal mulai periode kedua dari 2026-11-08 ke 2026-11-09, dan menaikkan revision dari 18 ke 19. Sumber aturan di docs/stock-opname/schema.sql. Form receipt mencari katalog divisi yang sudah berizin dan memelihara pilihan dalam draft lokal; pencarian tidak mengubah stok sebelum submit.
4. Known limitations: saran pencarian menampilkan hingga delapan barang cocok sekaligus; katalog bergantung pada data yang dimuat untuk divisi aktif. Data lama tidak didistribusikan ulang.
5. Risk checks: sebelum perubahan, 105 barang tepat sama dengan hasil fisik opname dan belum ada transaksi periode baru. Migrasi mengunci state dan memeriksa revision, status, outlet/divisi, hubungan periode, kesamaan jumlah stok dan ketiadaan transaksi sebelum memperbaiki tanggal. Reactivation menolak transaksi yang lebih awal daripada tanggal Stock Awal baru.
6. Verification: setelah migrasi tanggal 2026-11-09, 105 barang tidak berubah, total 215 dokumen historis tetap tersimpan, tanpa transaksi pada periode kedua, serta privilege fungsi tetap authenticated:EXECUTE dan postgres:EXECUTE. Pengujian UI ada di tests/stock-opname-ui.test.js. Pemeriksaan manual mobile/desktop masih diperlukan; PR/merge/deploy frontend dicatat di GitHub.

## Riwayat dan form aktif (14 November 2026)

Perpindahan kategori riwayat dan tombol tampilkan lebih banyak hanya memperbarui panel riwayat, sehingga form dan draft yang sedang terbuka tidak digambar ulang. Berlaku untuk seluruh kategori riwayat. Tidak ada perubahan alur data, akses, database, RLS, RPC, autentikasi, atau penyimpanan. Tes otomatis memeriksa pergantian kategori dan penambahan riwayat tanpa render ulang form atau transaksi baru; pemeriksaan visual di browser tetap diperlukan.

## Pencarian barang Pengeluaran (14 November 2026)

Form Pengeluaran memakai pencarian untuk memilih bahan atau WIP satu per satu; barang terpilih dapat dilepas dari draft. Draft lama dipulihkan dari item yang sudah memiliki jumlah, termasuk nol. Penghapusan item dari draft juga membersihkan padanan Move untuk item itu; transaksi tersimpan tidak dihapus. Kategori, pilihan satuan, tujuan Move, alur konfirmasi dan hak akses tetap mengikuti mekanisme semula. Tidak ada perubahan database, RLS, RPC, autentikasi atau nama kunci penyimpanan. Uji otomatis mencakup pencarian, pemilihan WIP, pemulihan draft lama, penghapusan pilihan dan pengiriman Move; pemeriksaan visual browser serta data asli belum dilakukan.

Pilihan kategori Pengeluaran menggunakan dropdown web di dekat kolom pada HP dan desktop. Pergantian kategori tetap disimpan di draft dan kategori Move tetap menggunakan pemeriksaan tujuan/padanan yang sama. Tes otomatis memeriksa pilihan kategori, draft dan blokir Move tanpa tujuan; interaksi browser dan tampilan visual belum terverifikasi.

## Stabilitas form Pengeluaran (14 November 2026)

Memilih/menghapus barang, memilih kategori, dan memilih satuan pada Pengeluaran memperbarui bagian form terkait tanpa membangun ulang halaman atau kartu form. Dialog pilihan satuan/tujuan di HP juga tidak membangun ulang halaman ketika dibuka atau dipilih. Draft tetap disimpan dengan mekanisme yang ada; jika penyimpanan gagal, halaman menampilkan kesalahan menggunakan alur sebelumnya. Tidak ada perubahan akses, database, RPC, RLS atau perhitungan. Tes otomatis memeriksa bagian yang diperbarui, isi draft dan tidak ada transaksi baru; pengujian visual browser masih diperlukan.

## Kartu riwayat Produksi WIP dan Pengeluaran — 1 Desember 2026

- **Perilaku yang disengaja:** mengikuti referensi Riwayat Barang Masuk: kelompok tanggal lime, kartu item, jumlah di kanan, nomor transaksi/jam Jakarta, dan aksi di bawah. Pengeluaran tetap dikelompokkan berdasarkan kategori; jumlah keluar ditandai minus, hasil WIP ditandai plus. Item berulang tetap dijumlahkan per tanggal/satuan, dengan rincian tiap transaksi dan jumlah produksi tetap tersedia.
- **Batas keamanan:** Edit/Batalkan tetap mengikuti bulan dan status periode. Pembatalan tetap untuk seluruh transaksi dan melalui konfirmasi yang sudah ada; transaksi ditutup dan transaksi masuk dari Move tidak mendapat akses edit baru.
- **Implementasi:** `assets/js/stock-opname-ui.js` memakai rincian item bersama; `assets/css/style.css` membagikan gaya kartu riwayat yang sudah ada; versi aset di `index.html` diperbarui. Tidak ada perubahan database, RLS, RPC, autentikasi, kunci penyimpanan, atau perhitungan stok.
- **Keterbatasan:** waktu tidak ditampilkan pada catatan lama tanpa `created_at`. Uji visual browser belum tersedia di lingkungan ini karena executable Chromium tidak terpasang.
- **Risiko yang diperiksa:** pengelompokan hasil WIP tidak memasukkan bahan yang dipakai; tiap tombol tetap memakai ID transaksi asal. Pengeluaran dan penyesuaian masuk tetap dibedakan.
- **Verifikasi:** seluruh 200 tes lulus, termasuk jumlah hasil gabungan, rincian transaksi, dan target Edit. Perubahan disiapkan melalui PR; belum digabung atau diterapkan.

## Dropdown kategori Pengeluaran — 2 Desember 2026

- Pencarian menampilkan hasil saat ada kata kunci. Setelah barang atau WIP dipilih, kolom kembali kosong dan panel hasil ditutup. Dropdown Kategori yang terbuka tampil di atas kolom dan hasil pencarian pada HP serta desktop.
- Perubahan ada di `assets/js/stock-opname-ui.js` dan `assets/css/style.css`. Versi kedua aset dinaikkan di `index.html` agar browser memuat perbaikan.
- Cakupan perubahan hanya tampilan Pengeluaran. Hak akses, autentikasi, database, RPC, kunci draft, dan alur simpan transaksi mengikuti implementasi yang berlaku.
- `tests/stock-opname-ui.test.js` memeriksa panel hasil kosong sebelum pencarian dan setelah kata kunci dihapus. Tes yang sudah ada mencakup kategori, pilihan barang dan WIP, draft, serta Move. Status PR dan deploy dicatat di GitHub.

## Respons RPC Stock Opname — 2 Desember 2026

- Migrasi `20261202093152_stock_opname_compact_rpc_response.sql` memperkecil respons baca, simpan, dan konfirmasi ulang Stock Awal melalui `private.so_view`. Riwayat dan urutannya tetap lengkap. Riwayat Sales dan ekspor memakai daftar menu serta urutan bahan resep yang tercatat saat transaksi.
- Snapshot katalog lengkap masih tersimpan untuk koreksi resep dan harga. Perhitungan, izin, batas divisi, penguncian transaksi, validasi revisi, dan ID percobaan ulang mengikuti mekanisme yang berlaku.
- Proyeksi baca-saja pada 429 transaksi menghasilkan bagian state 1.837.547 byte dari 9.481.116 byte sebelum kompresi, turun 80,6%. Pada enam pengulangan simpan Pengeluaran sintetis di Postgres lokal, median dari permintaan database sampai hasil diterima berubah dari 453 menjadi 400 ms. Pengukuran eksekusi SQL sendiri bervariasi. Hasil lokal belum mengukur pengaruh antrean produksi atau jaringan HP.
- Verifikasi Postgres lokal mencakup baca, simpan, edit resep historis, retry, pembatalan, isi ulang Stock Awal, izin divisi, penghitungan bulanan dan dashboard. Suite frontend 209 tes lulus. Satu kasus Move terlambat gagal juga pada skema sebelum migrasi ini, sesuai temuan audit pembaruan saldo awal di tujuan.
- Produksi diterapkan sebagai versi Supabase 20261202093152. Verifikasi baca melalui peran admin mengonfirmasi urutan dokumen, rincian Sales, dan data periode. Pengujian staging memakai Postgres lokal dengan data sintetis.

## Indikator simpan Stock Opname — 2 Desember 2026

- Dialog menampilkan status simpan setelah pengguna mengonfirmasi. Dialog mengunci klik ulang dan menunggu hasil server. Jika gagal, form dan draft tetap bisa dipakai untuk mencoba lagi. Konfirmasi tambahan Sales tetap diwajibkan pada rentang bertumpuk.
- `assets/js/stock-opname-ui.js` dan `assets/css/style.css` memakai indikator yang sama untuk transaksi baru, edit, batal, penyesuaian Move dan perubahan periode. Gerakan spinner mengikuti preferensi perangkat. Halaman dirender sekali per pembaruan, dan pencocokan kunci katalog memakai Set.
- Barang Masuk baru melewati pemuatan ulang Master Barang jika barang terkait tidak mempunyai invoice baru atau riwayat invoice aktif. Jika harga mungkin berubah, dialog menunjukkan tahap pemuatan Master Barang setelah server menyimpan transaksi.
- Hak akses, autentikasi, RPC, database, dan kunci draft mengikuti implementasi sebelumnya. Optimasi ini memangkas pekerjaan browser. Waktu RPC produksi masih bergantung pada antrean dan pemrosesan server.
- Verifikasi mencakup 212 tes Node serta Chromium pada 360, 412, dan 1024 piksel dengan jaringan sintetis tertahan dan gagal. Status PR dan deploy dicatat di GitHub.

## Timeout pembatalan Produksi WIP — 2 Desember 2026

- Log produksi menunjukkan timeout pada penghitungan Stock Awal dan saldo sewaktu RPC simpan berjalan. Pada periode yang hitung fisik bulan sebelumnya selesai sebelum periode aktif, pemanggil kini meneruskan daftar periode dan transaksi secara terpisah sehingga riwayat lengkap tidak perlu digabung sebelum membaca Stock Awal. Hitung fisik yang terlambat tetap dinormalisasi.
- Perhitungan saldo pada respons RPC memakai dokumen ringkas yang sudah dibangun. Nomor periode, tanggal, jumlah, dan status batal masih sama. Migrasi tidak mengubah isi riwayat, hak akses transaksi, revisi, atau batas waktu server.
- Tes SQL memverifikasi pembatalan WIP, pemulihan saldo bahan dan hasil WIP, riwayat, serta percobaan ulang untuk hitung tepat waktu dan terlambat. Pada 435 dokumen sintetis, median enam percobaan lokal berubah dari 79,5 ke 66 ms dan dari 109,5 ke 89 ms. Pengaruh pada timeout dan durasi produksi belum diukur.
- Migrasi produksi tercatat sebagai `20261202104150_stock_opname_reduce_write_timeout`. Pembatalan WIP diuji pada data sintetis.

## Pemberitahuan di atas form Stock Opname — 3 Desember 2026

- Semua form Stock Opname membuka draft secara otomatis tanpa pemberitahuan di atas form. Tombol Pulihkan Draft tetap memberi umpan balik. Tanggal dan isi draft mengikuti aturan sebelumnya.
- Stok sistem minus ditandai merah pada angkanya di tabel. Peringatan periode yang perlu dikoreksi dan pesan kegagalan tetap tersedia.
- Perubahan ada di `assets/js/stock-opname-ui.js` tanpa migrasi atau perubahan cara penyimpanan. Tes regresi di `tests/stock-opname-ui.test.js` memeriksa tanggal pemulihan draft dan penanda stok minus.

## Tanggal form Pengeluaran — 3 Desember 2026

- Saat membuka Pengeluaran, draft otomatis yang belum diubah memakai tanggal hari ini menurut WIB. Tanggal yang sudah dipilih, draft berisi transaksi seperti Move, dan tanggal transaksi yang dibuka untuk diedit tetap dipertahankan.
- Perubahan frontend ada di `assets/js/stock-opname-ui.js`. Kunci penyimpanan dan aturan simpan transaksi mengikuti implementasi sebelumnya. Tes memeriksa buka ulang draft kosong dari hari sebelumnya serta pemulihan tanggal yang sengaja dipilih dan draft berisi barang.

## Tata letak Barang Masuk — 3 Desember 2026

- Cari nama barang berada di samping tanggal pada layar lebar dan di bawah tanggal pada layar sempit. Form hanya menampilkan Jumlah, Satuan, dan Total Invoice untuk barang yang sudah dipilih.
- Kolom Catatan / nomor invoice tidak tampil lagi di form. Catatan yang sudah ada di draft atau transaksi tetap dipertahankan. Harga invoice per barang, penyimpanan draft, dan riwayat mengikuti alur sebelumnya.
- Perubahan frontend ada di `assets/js/stock-opname-ui.js` dan `assets/css/style.css`. Tes di `tests/stock-opname-ui.test.js` memeriksa keadaan kosong, pencarian, penambahan dan penghapusan barang, serta catatan lama.

## Versi draft edit dan peringatan penerimaan serupa — 3 Desember 2026

- Edit Barang Masuk, Pengeluaran termasuk Move, Produksi WIP, dan Sales menyimpan ID serta versi transaksi saat form pertama dibuka. Muat ulang dan pemulihan draft mempertahankan keduanya. Draft yang versinya sudah berbeda atau belum memiliki versi tetap tersedia sampai staf meninjau transaksi terbaru dan memilih mulai edit baru.
- `20261203143049_stock_opname_document_edit_version.sql` memeriksa dan mengganti versi dokumen di `private.so_mutate` di bawah kunci ledger yang sudah ada. Edit mengikuti versi dokumen, sedangkan transaksi baru dan aksi periode tetap memakai revisi divisi. Retry atas permintaan yang sudah tercatat tetap memakai ID permintaan yang sama. Transaksi lama bisa dibuka ulang dari riwayat dengan versi awal `0`.
- Batas akses admin per divisi, RLS, autentikasi, dan kunci penyimpanan draft mengikuti aturan sebelumnya. Migrasi mengubah isi fungsi simpan dan menambahkan versi pada dokumen saat ditulis.
- Barang Masuk memperingatkan saat isi penerimaan aktif pada tanggal yang sama cocok dengan barang dan jumlah dalam satuan dasar. Staf bisa memeriksa nomor transaksi yang cocok dan memilih tetap simpan untuk penerimaan lain. Total invoice tetap opsional untuk harga. Aturan unik berdasarkan nomor penerimaan menunggu referensi fisik yang bisa dipakai konsisten.
- `assets/js/stock-opname-ui.js` menangani versi draft, tinjau ulang, dan peringatan. `assets/js/stock-opname-service.js` meneruskan kode kegagalan database. `index.html` memuat versi terbaru kedua aset. Tes regresi ada di `tests/stock-opname-ui.test.js` dan `tests/stock-opname-edit-version.sql`.
- Verifikasi lokal mencakup 218 tes Node dan tujuh skrip SQL. Dua sesi Chromium dengan ukuran HP dan laptop menguji form, penyimpanan draft setelah reload, peninjauan versi terbaru, dan simpan sesudah perubahan transaksi lain menggunakan database uji.
- PR #487 sudah digabung. Setelah ACC dan izin deploy, migrasi diterapkan di Supabase produksi pada 3 Desember 2026 pukul 21.30 WIB. Supabase mencatat versi `20261203143049` untuk SQL yang semula bernomor `20261203032230`. Pemeriksaan baca saja mengonfirmasi isi fungsi sesuai dengan SQL yang diuji, hak akses tetap sama, dan respons simpan ringkas tetap aktif. Browser dengan frontend lama perlu memuat ulang sebelum menyimpan edit.
- Tes ulang menggunakan fungsi produksi pada database lokal mengonfirmasi edit usang ditolak, transaksi lama dapat diedit, percobaan ulang tidak menggandakan transaksi, dan rollback mengembalikan definisi fungsi beserta hak aksesnya. Tes pembatalan invoice gagal dengan hasil yang sama sebelum dan sesudah migrasi. Verifikasi di produksi memakai pemeriksaan baca saja.

## Jarak form Pengeluaran di layar sempit — 3 Desember 2026

- Tanggal, Kategori, dan pencarian memakai tepi yang sejajar dan jarak antarbagiannya 10 piksel. Tujuan Move mengisi satu baris. Tombol aksi berukuran seragam dalam satu baris. Pada layar hingga 600 piksel, tombol Simpan Transaksi mendapat satu baris penuh.
- Perubahan tampilan ada di `assets/css/style.css` dengan versi aset baru di `index.html`. Perilaku simpan, draft, dan hak akses mengikuti alur yang berlaku.
- Chromium memeriksa lebar 320, 390, 600, 601, 711, 899, 900, dan 1280 piksel, termasuk pencarian, dropdown kategori, pilihan barang, dan Move. Semua 218 tes Node lulus.

## Tombol Hapus pada baris Pengeluaran — 3 Desember 2026

- Tombol Hapus memakai gaya teks merah dari Barang Masuk dan berada di atas Satuan pada setiap baris. Input Jumlah sejajar dengan dropdown. Tombol menghapus item dari isian transaksi saat ini.
- `assets/js/stock-opname-ui.js` mengatur posisi tombol dan `assets/css/style.css` memakai gaya bersama. `index.html` memperbarui versi kedua aset. Penyimpanan, database, dan akses mengikuti alur yang berlaku.
- Semua 218 tes Node lulus. Chromium memeriksa lebar 320 hingga 1280 piksel, pilihan satuan, hapus satu item, dan pembersihan padanan barang pada draft Move.

## Form Stock Opname tanpa draft — 3 Desember 2026

- Stock Awal, Barang Masuk, Pengeluaran termasuk Move, Produksi WIP, Sales, dan hitung opname memakai satu form aktif. Tombol simpan dan pulihkan draft beserta penyimpanan otomatis di perangkat telah dihapus. Versi ini mengabaikan draft lama yang tersisa di perangkat.
- Menutup form, mengganti form, atau memilih bulan lain meminta konfirmasi jika ada isian yang belum disimpan. Muat Ulang di dalam aplikasi dan kegagalan simpan mempertahankan isian selama form masih terbuka. Reload browser dan pergantian sesi mengosongkan form. Impor Excel mengisi form aktif.
- `assets/js/stock-opname-ui.js` mengelola isian aktif dan `assets/js/stock-opname-service.js` menjalankan panggilan database. CSS dan versi aset diperbarui. Versi transaksi untuk edit dan ID permintaan untuk percobaan ulang tetap digunakan. Hak akses dan skema database mengikuti implementasi sebelumnya.
- Semua 219 tes Node lulus. Chromium lokal pada lebar 343 dan 1280 piksel memeriksa keenam form, draft lama yang diabaikan, pembuangan isian, reload, percobaan simpan ulang, dan hasil impor pada form. Status PR dan deploy dicatat di GitHub.

## Konfirmasi simpan Stock Opname sebelum pemuatan riwayat — 3 Desember 2026

- Ketujuh timeout yang ditemukan pada 14.49–15.14 WIB terjadi di fungsi simpan bersama. Database menghentikan proses pada batas 8 detik, termasuk saat menulis state dan saat membuat respons riwayat.
- `20261203101349_stock_opname_fast_write_acknowledgment.sql` memberi pilihan respons konfirmasi berisi revisi pada kedua jalur simpan. Klien yang masih menggunakan kontrak lama menerima respons lengkap. Validasi, akses divisi, kunci transaksi, histori, dan pencatatan ID permintaan tetap berlaku. Retry Isi Ulang Stock Awal memakai parameter aksi yang disebut secara eksplisit untuk menghindari konflik nama kolom.
- `assets/js/stock-opname-service.js` meminta konfirmasi ringkas. `assets/js/stock-opname-ui.js` menampilkan hasil simpan setelah server mengonfirmasi, lalu mengambil data terbaru. Bila pemuatan gagal, pengguna dapat menekan Muat Ulang tanpa mengirim transaksi lagi. Aksi baru tersedia sesudah aplikasi menerima revisi stok yang sesuai. Versi aset diperbarui di `index.html`.
- PostgreSQL lokal 17.11 diuji dengan 445 transaksi sintetis dan state 13,0 MB sebelum kompresi. Median lima percobaan per mode untuk konfirmasi Pengeluaran turun dari 340,5 ke 278,3 ms, tutup periode dari 306,2 ke 260,7 ms, dan isi ulang Stock Awal dari 247,2 ke 198,6 ms. Pengambilan data setelah konfirmasi memerlukan sekitar 47–48 ms secara terpisah. Respons konfirmasi 38 byte. Pengukuran lokal mencakup eksekusi panggilan database dan pembacaan respons, dengan fixture dibatalkan setelah setiap percobaan.
- 221 tes Node dan delapan skrip SQL lulus. Penulisan state stok masih menjadi bagian terbesar dari waktu simpan. Dampak pada batas waktu dan beban Supabase produksi diukur dari transaksi setelah rilis.
- Migrasi `20261203101349` diterapkan di Supabase produksi pada 3 Desember 2026 pukul 17.13 WIB. Pemeriksaan baca-saja mengonfirmasi kedua fungsi memakai respons ringkas, revisi yang dikembalikan sama dengan revisi yang tersimpan, dan fungsi internal hanya dapat dipanggil melalui jalur berizin. Status frontend tercatat di PR #491 dan GitHub Actions.

## Kompresi penulisan Stock Opname — 3 Desember 2026

- Percobaan Barang Masuk pukul 17.26 WIB mencapai batas 8 detik saat `stock_opname_state` diperbarui. Snapshot katalog menyumbang sekitar 11,0 MB dari 12,6 MB JSON stok sebelum kompresi. Pemeriksaan baca-saja mengonfirmasi PostgreSQL produksi mendukung LZ4.
- `20261203110422_stock_opname_ledger_lz4.sql` memilih LZ4 khusus untuk penulisan baru pada `stock_opname_state.payload`. DDL ini mempertahankan isi, versi, dan kompresi baris lama. Fungsi simpan, kunci transaksi, jejak permintaan, hak akses, dan pengaturan timeout API tetap sama. Migrasi gagal setelah sekitar satu detik jika tabel sedang dikunci. Perintah `ALTER TABLE public.stock_opname_state ALTER COLUMN payload SET COMPRESSION DEFAULT` dapat memulihkan pengaturan awal sambil tetap membaca data yang telah dikompresi dengan LZ4.
- Pengukuran PostgreSQL 17.12 lokal memakai 445 transaksi sintetis, 118 snapshot katalog, dan 12,0 MB JSON sebelum kompresi. Median 16 percobaan per metode untuk Barang Masuk dengan invoice turun dari 320,3 ke 220,8 ms. Median seluruh aksi yang diukur turun 31–54%. Ukuran data setelah simpan turun dari sekitar 3,61 MB ke 0,98 MB. P90 Sales pada sampel ini naik dari 395,1 ke 424,8 ms. Durasi lokal mencakup panggilan simpan dan respons sampai ke klien, dengan transaksi dibatalkan setelah setiap pengukuran. Dampak pada timeout produksi masih perlu diukur.
- 221 tes Node dan delapan skrip SQL lulus. Dua koneksi lokal yang mengirim ulang ID permintaan yang sama menghasilkan satu dokumen, satu catatan permintaan, dan satu penambahan stok. Uji migrasi memeriksa isi dan revisi baris lama, pembatalan saat lock sibuk, serta pembacaan data LZ4 setelah pengaturan awal dipulihkan.
- Migrasi `20261203110422` aktif di Supabase produksi sejak 3 Desember 2026 pukul 18.04 WIB. Pemeriksaan baca-saja sesudah migrasi mengonfirmasi konfigurasi LZ4, kecocokan checksum SQL, serta isi dan revisi stok yang sama dengan sebelum migrasi. Riwayat penggabungan dan deploy tercatat di PR #492.

## Penyimpanan katalog historis Stock Opname

- Migrasi `20261203170137_stock_opname_catalog_snapshots.sql` menyimpan satu salinan untuk setiap katalog identik di dalam ledger masing-masing divisi. Transaksi menyimpan referensi ke katalog yang dipakai saat pencatatan. Jumlah, harga, urutan, revisi, dan waktu perubahan ledger dipertahankan saat konversi.
- Fungsi simpan memakai katalog lama untuk edit dan pembatalan. Fungsi baca dan dashboard tetap mengirim detail Sales yang diperlukan tanpa ikut mengirim daftar katalog atau referensi internal. Nama RPC, akses divisi, dan kunci transaksi mengikuti implementasi yang sudah ada.
- Sebelum menerapkan, cocokkan definisi fungsi dengan versi yang diuji dan pilih waktu aktivitas rendah. Migrasi menggunakan kunci transaksi Stock Opname dengan batas tunggu satu detik. Jika bentuk fungsi berbeda, format data tidak dikenali, atau pengembalian data tidak sama persis, satu migrasi dibatalkan.
- Untuk rollback, jalankan [rollback-catalog-snapshots.sql](rollback-catalog-snapshots.sql) sebagai satu transaksi setelah ACC. Skrip mengembalikan katalog ke setiap transaksi, termasuk transaksi yang dibuat atau diedit setelah migrasi, dan memulihkan fungsi sebelumnya. Catat rollback terpisah dalam riwayat migrasi. Skrip menghentikan transaksi bila ada referensi katalog yang hilang atau pola fungsi sudah berubah.
- Pada database uji dengan fungsi produksi, 221 tes Node lulus. Tes SQL simpan, edit, histori, dashboard, reset Stock Awal, pembatalan WIP, dan rollback lulus. Tes Move terlambat dan pembatalan harga invoice gagal dengan cara yang sama sebelum dan sesudah migrasi pada salinan fungsi produksi. Setelah dua perbaikan historis terkait dari repo dipasang pada salinan lain, ketujuh skrip SQL yang diuji lulus sebelum dan sesudah migrasi ini.
- Uji lokal dengan 449 transaksi sintetis dan LZ4 mengukur median 12 sampel RPC Barang Masuk tanpa invoice. Waktu simpan turun dari 272,4 ke 87,2 ms dan baca ulang dari 89,3 ke 43,8 ms. Ukuran ledger terkompresi turun dari 2,72 MB ke 0,86 MB. Angka ini belum mencakup jaringan atau waktu dari klik sampai pemberitahuan di aplikasi.
- PR #494 sudah digabung dan migrasi diterapkan pada 4 Desember 2026 pukul 00.01 WIB setelah izin deploy. Supabase mencatat versi `20261203170137` dengan isi SQL yang sama dari file semula `20261203145023`. Pemeriksaan data produksi mencocokkan checksum isi ledger setelah katalog dikembalikan ke setiap transaksi pada saat baca. Seluruh 453 transaksi, 2 periode, revisi 107, waktu perubahan, dan hak akses cocok dengan kondisi sebelum migrasi. Ukuran ledger turun dari 3,31 MB ke 0,90 MB. Waktu simpan di aplikasi setelah penerapan masih perlu diukur dengan transaksi operasional berikutnya.
