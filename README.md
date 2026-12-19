# X · Héritiers du Vide

Toko pakaian online dengan katalog, keranjang, checkout, pelacakan pesanan, dan dashboard admin. Frontend tidak memerlukan build. Vercel menyajikan halaman dan API; Supabase menangani data, media, dan akun.

- [Buka toko](https://x-official.vercel.app/)
- [Dashboard admin](https://x-official.vercel.app/admin) · login diperlukan
- [Struktur kode dan formatter](docs/STRUKTUR-KODE.md)
- [Checklist uji sebelum rilis](docs/STAGING-CHECKOUT.md)

## Mulai dari sini

**Mau mengelola toko?** Buka dashboard. Lengkapi nama, deskripsi, foto asli, panduan ukuran, dan stok per ukuran sebelum produk dipromosikan. Gunakan [panduan katalog](CATALOG-LAUNCH.md) untuk menemukan isian yang masih kosong.

**Mau mengembangkan kode?** Gunakan Node.js 24 dan kerjakan di branch terpisah. Ikuti langkah format dan tes di bawah. Untuk mencoba membuat pesanan, gunakan fixture lokal atau staging dengan database terpisah.

**Mau memasang di akun baru?** Gunakan panduan pemasangan di bawah. Jangan menyalin kredensial toko atau mengarahkan salinan uji ke database produksi.

## Cara kerja toko

- **Pembeli:** pilih produk dan ukuran, cek biaya kirim, lalu buat pesanan. Untuk alamat Indonesia, kabupaten/kota mengikuti provinsi. Kecamatan dan desa/kelurahan opsional.
- **Transfer manual:** setelah mendapat instruksi toko, pembeli masuk dengan email terverifikasi yang sama dengan email pesanan untuk mengunggah bukti. Admin mencocokkan mutasi bank sebelum menandai lunas. Reservasi stok tetap 12 jam meski bukti sedang ditinjau. Lihat [alur dan penanganan pembayaran terlambat](V8-V10.md#pembayaran).
- **Admin:** kelola katalog, stok, konfirmasi pembayaran, status pesanan, kurir, dan resi. Isi kontak resmi toko supaya pembeli tahu harus menghubungi siapa.
- **Integrasi opsional:** Midtrans dan tarif kurir otomatis memerlukan konfigurasi dan pengujian tersendiri. Tanpa otomatisasi tarif kurir, checkout memakai tarif toko yang tersedia untuk tujuan tersebut.

## Pemasangan dan rilis

1. **Supabase.** Untuk instalasi baru, siapkan project terpisah dan tentukan akun admin yang akan dipakai oleh fungsi otorisasi di [schema dasar](supabase.sql) sebelum menjalankannya. Ikuti urutan migrasi pada panduan versi di bawah. Untuk instalasi yang sudah ada, cadangkan database dan terapkan hanya migrasi yang belum terpasang. Jangan jalankan ulang schema dasar untuk memperbarui toko.
2. **Konfigurasi.** Sesuaikan URL project dan kunci publik di [`config.js`](config.js), lalu sesuaikan origin Supabase di kebijakan keamanan [`vercel.json`](vercel.json). Kunci privat seperti `SUPABASE_SERVICE_ROLE_KEY`, kredensial penyedia pembayaran, dan rahasia webhook hanya boleh ada di pengaturan server, bukan di repo atau JavaScript browser.
3. **Vercel.** Impor repo, gunakan preset **Other**, dan pertahankan pengaturan rute dan direktori keluaran dari `vercel.json`. Cocokkan project Supabase yang dipakai frontend dan API. Preview tidak otomatis memakai database terpisah.
4. **Uji sebelum tayang.** Jalankan [checklist staging](docs/STAGING-CHECKOUT.md): cek checkout dari HP, bukti transfer, verifikasi admin, stok, dan pelacakan resi dengan data fiktif. Cek pengaturan konfirmasi email dan URL pengalihan Supabase jika fitur akun pembeli digunakan. Jangan mengirim notifikasi nyata atau menjalankan pembayaran live saat tes.

### Urutan panduan versi

Mulai dari versi yang sesuai dengan kondisi database, bukan dari tanggal file saja. Tinjau instruksi khusus sebelum menerapkan SQL.

1. [Schema dasar dan pembaruan awal](https://github.com/booiyk/X/blob/30f7aecb83a7e81483fb53777e10e0bfba49eb4e/README.md) · untuk instalasi awal atau database sebelum V2.
2. [V2: stok, checkout, dan tarif](V2.md).
3. [V3: operasional, reservasi, dan notifikasi](V3.md).
4. [V4: layanan pelanggan dan snapshot](V4.md).
5. [V5: anggota, promo, dan refund manual](V5.md).
6. [V6–V7: akun dan operasional toko](V67.md).
7. [V8–V10: bukti transfer, voucher, dan pengaturan checkout](V8-V10.md).

## Pengembangan lokal

Dari direktori repo:

```sh
npm ci --ignore-scripts --prefix tools/format
npm --prefix tools/format run check
CHROME_PATH=/path/to/chrome node --test tests/*.test.cjs
node tests/browser-concurrency.cjs /path/to/chrome
```

Gunakan `npm --prefix tools/format run write` setelah mengubah kode. Perintah itu merapikan sumber dan memperbarui hash pengamanan untuk skrip dan CSS di `index.html`. Untuk pengujian PostgreSQL lokal dan cara menyiapkan staging, lihat [panduan tes](docs/STAGING-CHECKOUT.md).

## Letak file utama

- [`index.html`](index.html): tampilan toko, akun pembeli, checkout, dan admin.
- [`api/`](api/): endpoint Vercel.
- [`public/`](public/): aset publik, service worker, dan data pilihan wilayah.
- [`supabase.sql`](supabase.sql) dan [`migrations/`](migrations/): schema dasar dan migrasi.
- [`tests/`](tests/): tes JavaScript, browser, dan PostgreSQL.
- [`scripts/`](scripts/): alat pemeliharaan, termasuk audit katalog.

Catatan historis: [audit terdahulu](AUDIT-2026-12-07.md) · [hasil verifikasi terdahulu](VERIFICATION-2026-12-07.md).
