# Uji checkout manual sebelum rilis

CI memeriksa kode JavaScript, Chrome dengan backend fixture loopback, serta SQL pada PostgreSQL sementara (bukan project Supabase live). Tes SQL mencakup stok satu ukuran, checkout ganda/idempoten, bukti pembayaran manual ditolak dan diunggah ulang, verifikasi, pelacakan dengan resi, serta resi yang tidak muncul untuk email salah. Tes juga memastikan unggahan bukti tidak memperpanjang cadangan stok: setelah 12 jam stok dilepas tepat sekali dan admin tidak bisa menyetujui bukti lama lewat tombol biasa. GitHub Actions tidak menjalankan deploy, migrasi jaringan, tes live, atau memakai kredensial toko.

Untuk menjalankan ulang secara lokal:

```sh
CHROME_PATH=/path/to/chrome node --test tests/*.test.cjs
node tests/browser-concurrency.cjs /path/to/chrome
npm ci --ignore-scripts --prefix tests/fixtures
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres bash tests/verify-postgres.sh
```

Gunakan cluster PostgreSQL sementara dengan hak CREATEDB/CREATEROLE dan autentikasi lokal, bukan tunnel ke production. Skrip membuat database dengan nama acak lalu menghapusnya. Layanan hosted Auth, Storage, PostgREST, cron, dan pengiriman pesan tidak diklaim lulus dari tes fixture.

## Persiapan staging

1. Buat project Supabase test terpisah dan deployment Preview yang berisi commit kandidat. Cocokkan project ref pada konfigurasi server, `/config.js`, dan panel Network browser. Jika ada permintaan ke database production, hentikan sebelum mengisi form. Preview URL saja tidak berarti database staging. Di salinan staging, ubah URL dan anon key di `config.js` serta semua origin Supabase pada CSP `vercel.json` ke ref staging. Set variabel URL/kunci server hanya untuk Preview staging, bukan Production; jangan reuse kunci layanan production. Cek Network untuk beranda dan halaman produk. Jangan commit kunci layanan atau file .env.
2. Masukkan produk, ongkir, kredensial pengguna uji, dan alamat **fiktif**. Gunakan akun email uji yang bisa menerima verifikasi. Set stok ukuran M = 2. Matikan Midtrans, kurir berbayar, serta notifikasi eksternal, atau gunakan sandbox terpisah dengan kotak masuk uji. Jangan transfer uang. Sebelum mengaktifkan notifikasi di staging, periksa rute webhook dan rahasianya: migrasi setelan toko mereferensikan URL production; jangan mengisi rahasia produksi atau memicu trigger itu dari staging.
3. Terapkan migrasi pada project staging sesuai urutan rilis dan petunjuk repo. Pastikan penjadwalan kedaluwarsa berjalan di project staging. Jangan melakukan migrasi atau membuat pesanan pada production untuk checklist ini.

## Satu alur pembeli, dari HP

| Langkah                                                                                   | Yang harus terlihat                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buka produk fixture, pilih M, tambah ke keranjang                                         | Produk, ukuran, jumlah dan harga benar; stok belum berubah karena belum pesan.                                                                                                                                                                                                                                                      |
| Buka checkout, pilih alamat Indonesia, isi nama satu kata/uji, masukkan kontak uji        | Pilihan wilayah cocok; alamat tersimpan konsisten; ongkir dan total sama dengan ringkasan.                                                                                                                                                                                                                                          |
| Buat pesanan dengan transfer manual                                                       | Memperoleh nomor pesanan unik dan instruksi yang jelas. Dashboard menunjukkan Menunggu pembayaran. Stok M turun 2 → 1. Ulang kirim/retry tidak membuat pesanan kedua.                                                                                                                                                               |
| Masuk sebagai pembeli dengan email terverifikasi yang sama                                | Pesanan muncul. Unggah JPEG fiktif bertanda UJI; tidak ada transaksi bank. Status bukti menjadi Ditinjau.                                                                                                                                                                                                                           |
| Tolak bukti pertama lalu unggah ulang dan setujui sebagai admin                           | Pembeli melihat bukti ditolak lalu bisa unggah ulang. Admin melihat revisi baru, persetujuan berubah menjadi Lunas; stok tetap 1.                                                                                                                                                                                                   |
| Isi kurir dan resi contoh, proses, tandai Dikirim, lalu Selesai                           | Nomor dan email benar menampilkan progres serta resi. Email lain tidak menampilkan pesanan. Jika notifikasi diuji di sandbox, hanya alamat uji yang menerima.                                                                                                                                                                       |
| Buat pesanan kedua; uji pembatalan, kemudian buat pesanan kedaluwarsa yang memiliki bukti | Selama pesanan aktif stok ditahan. Pembatalan mengembalikannya sekali. Untuk skenario kedaluwarsa, ubah tenggat **hanya pada fixture/staging**; setelah cron berjalan stok kembali sekali dan bukti lama tidak bisa disetujui. Jika uang telanjur masuk, catat rekonsiliasi/refund manual, jangan mengirim sebelum memastikan stok. |

Catat commit, jenis perangkat/browser, ref project staging, nomor fixture, stok sebelum/sesudah, hasil tiap langkah, dan bukti layar tanpa alamat atau kontak asli. Tandai belum lolos bila salah satu integrasi tidak bisa dijalankan; jangan gunakan hasil CI sebagai pengganti uji staging.
