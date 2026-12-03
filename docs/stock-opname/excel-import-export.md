# Ekspor dan impor Excel Stock Opname dan Sales

## Perilaku yang disengaja

- Admin divisi dapat mengunduh template opname dengan kolom jumlah fisik kosong untuk tanggal terpilih, meskipun form sudah terisi. Nama barang dan satuan tetap tercantum. Template Sales memuat daftar menu dengan jumlah terjual kosong. Ekspor riwayat mencakup satu hasil opname atau satu catatan Sales pada tanggal atau rentang yang tercatat.
- Impor menerima template aplikasi dalam format `.xlsx` untuk jenis, divisi, tanggal dan (untuk opname) periode yang sesuai. Hasil impor mengisi form yang terbuka. Aplikasi meminta konfirmasi sebelum mengganti jumlah yang sudah diisi.
- Hasil opname berisi stok sistem, fisik, selisih dan harga. Saat impor, hanya jumlah fisik dan satuan dipakai; data hasil perhitungan tidak mengubah stok secara langsung.

## Batas keamanan dan implementasi

- Tidak ada perubahan database, RLS, RPC, autentikasi, hak akses atau nama kunci penyimpanan. Hak akses dan pemeriksaan periode tetap mengikuti alur Stock Opname yang ada.
- File dibaca di browser menggunakan SheetJS 0.20.3 yang dimuat saat diperlukan. File dibatasi 2 MB. Identitas item, satuan, angka, duplikasi, rumus, jenis, divisi, tanggal, dan periode diperiksa sebelum isian diganti. Otorisasi server tetap memeriksa lingkup pengguna.
- Data impor dikirim ke server saat pengguna menyimpan transaksi atau mengonfirmasi opname. Jika impor gagal, isian semula tetap ada di form.

## Keterbatasan dan verifikasi

- Hanya file dari template aplikasi yang didukung. Hasil historis opname dapat diimpor kembali hanya saat periode yang sama aktif untuk koreksi. Item/menu yang tidak lagi tersedia atau satuan yang berubah ditolak.
- File ditangani di perangkat pengguna; hindari file dari sumber tidak dikenal. Batas ukuran file bukan jaminan terhadap semua file berbahaya atau penggunaan memori tinggi.
- Uji otomatis mencakup konteks, format, rumus, duplikasi, jumlah, konfirmasi penggantian isian, dan kegagalan simpan transaksi.
