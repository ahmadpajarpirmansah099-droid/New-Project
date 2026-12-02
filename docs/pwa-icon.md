# Icon aplikasi PWA Barapp — 2 Desember 2026

## Perilaku yang disengaja

Icon aplikasi yang dipasang dari barapp.site memakai maskot hijau pilihan pengguna. Gambar mendatar diadaptasi menjadi bidang persegi berlatar navy; versi maskable memberi ruang di sekeliling maskot agar tidak terpotong oleh bentuk icon Android. Manifest menyediakan PNG 192 dan 512 piksel, dan halaman menyediakan icon layar utama Apple 180 piksel.

## Batas keamanan

Perubahan hanya pada aset gambar, metadata PWA di `index.html`, dan `manifest.webmanifest`. Alur autentikasi, data tamu, database, RLS, RPC, service worker, dan cakupan cache tidak berubah.

## Implementasi

Gambar pengguna `273902.png` menjadi referensi visual; adaptasi persegi menghasilkan `assets/images/barapp-icon-192.png`, `barapp-icon-512.png`, `barapp-icon-maskable-512.png`, dan `barapp-apple-touch-icon.png`. Nama berkas baru membuat browser mengambil icon baru tanpa mengubah versi cache service worker. Icon SVG lama tetap ada sebagai aset historis, tetapi tidak dirujuk lagi dari manifest.

Nama PWA pada manifest (`name` dan `short_name`), judul tab, dan judul aplikasi web Apple menggunakan nama merek `Barapp`.

## Keterbatasan dan risiko yang perlu diuji

Perubahan icon tidak mengubah status instalasi yang sudah ada pada perangkat. Tampilan akhir dan pembaruan icon aplikasi yang terpasang perlu diperiksa di perangkat Android dan iPhone setelah PR diterapkan; browser dapat menunda pembaruan icon sampai instalasi ulang.

## Status verifikasi

Dimensi PNG dan rujukan manifest diverifikasi lokal. PR serta deploy belum dilakukan saat catatan ini dibuat.
