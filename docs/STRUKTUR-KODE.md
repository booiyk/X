# Struktur kode X

- `index.html`: halaman publik, checkout, akun pembeli, dan layar admin. Alur utama ditandai per bagian di skrip; CSS berada di bagian atas.
- `admin.html`: pintu masuk ke layar admin. `public/` berisi aset statis, service worker, halaman 404, dan snapshot wilayah.
- `api/`: endpoint Vercel untuk halaman, katalog publik, tarif kirim, pembayaran, dan notifikasi. `lib/` berisi helper yang dipakai endpoint.
- `supabase.sql` dan `migrations/`: schema dan riwayat perubahan database. Jangan memformat ulang migrasi yang sudah terpasang. Buat migrasi baru untuk perubahan schema.
- `tests/`: regresi JavaScript, browser lokal, dan PostgreSQL fixture. `scripts/`: alat operasional seperti audit katalog.

## Format dan pemeriksaan

Gunakan Node.js 24 dari root repo:

```sh
npm ci --ignore-scripts --prefix tools/format
npm --prefix tools/format run write
npm --prefix tools/format run check
```

`write` merapikan sumber dan memperbarui hash skrip serta stylesheet inline di CSP `vercel.json`. `check` dipakai CI; perintah ini tidak mengubah file. Paket formatter hanya untuk pengembangan, bukan dependensi situs. Snapshot wilayah, lockfile, aset biner, dan riwayat SQL tidak diformat ulang.

Jalankan tes browser dan PostgreSQL sesuai [panduan staging](STAGING-CHECKOUT.md) jika perubahan menyentuh alur belanja, katalog, atau admin.
