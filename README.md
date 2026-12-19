# X — toko pakaian + dashboard admin

Frontend tanpa build. Toko untuk pembeli ada di alamat utama, dashboard admin di `/admin`.
Halaman dan `config.js` disajikan lewat Vercel Functions agar respons melewati cache aset statis.
Data produk, foto, dan video disimpan di **Supabase** (gratis), situs di-host di **Vercel**.
Pesanan checkout disimpan di Supabase; pembayaran manual dan Midtrans Snap tersedia sesuai konfigurasi.

**V2 memerlukan [migrasi, pengisian stok dan langkah rilis di V2.md](V2.md).** Petunjuk schema 20261207 di bawah berlaku sebelum migrasi V2.

## Isi paket

- `index.html` — toko dan dashboard
- `admin.html` — pintu masuk dashboard (membuka `/admin`)
- `vercel.json` — pengaturan alamat bersih
- `config.js` — tempat mengisi data Supabase
- `supabase.sql` — pembuat tabel dan aturan keamanan
- `tests/storefront.test.cjs` — pengujian regresi lokal, tanpa dependency tambahan
- `tests/draft-cart.test.cjs` — regresi pembatalan draft dan keranjang saat katalog parsial
- `tests/browser-concurrency.cjs` — pengujian antartab dengan Chrome dan backend fixture localhost
- `tests/orders-guard.cjs` — pengujian trigger pesanan pada PostgreSQL test
- `tests/supabase-integration.cjs` — pengujian schema, RPC, dan RLS dengan fixture PostgreSQL
- `tests/orders-concurrency.cjs` — pengujian dua koneksi PostgreSQL pada batas pesanan
- `tests/site-concurrency.cjs` — pengujian perubahan Tampilan melalui dua koneksi PostgreSQL
- `tests/record-concurrency.cjs` — pengujian dua editor produk/arsip dengan revisi yang sama
- `tests/media-cleanup.cjs` — pengujian klaim media, RLS Storage, dan transaksi bersamaan
- `tests/live-readiness.cjs` — pemeriksaan situs live melalui pembacaan publik saja
- `migrations/20261207_atomic_site_config.sql` — pembaruan Tampilan untuk database yang sudah terpasang
- `migrations/20261207_order_rate_lock.sql` — penguncian batas pesanan tanpa mengganti pengaturan admin
- `migrations/20261207_safe_media_cleanup.sql` — penjagaan referensi dan penghapusan media
- `migrations/20261207_record_revisions.sql` — token revisi untuk mendeteksi konflik editor
- `migrations/20261207_verify_readiness.sql` — 73 pemeriksaan metadata tanpa membaca data pengguna

## Memperbarui instalasi yang sudah ada

Untuk database yang sudah memakai schema X, jalankan file berikut secara berurutan di **SQL Editor project Supabase yang sudah digunakan**. Tidak perlu membuat project Supabase baru; pengujian SQL pada laporan terbaru memakai PostgreSQL lokal terpisah.

1. [Migrasi batas pesanan](migrations/20261207_order_rate_lock.sql).
2. [Migrasi Tampilan](migrations/20261207_atomic_site_config.sql).
3. [Migrasi pembersihan media](migrations/20261207_safe_media_cleanup.sql).
4. [Migrasi revisi editor](migrations/20261207_record_revisions.sql).
5. [Pemeriksaan kesiapan](migrations/20261207_verify_readiness.sql): hasilnya harus **73 baris dengan `ready = true`**. Hasil `false` juga dapat menunjukkan definisi kustom; tinjau penyebabnya sebelum mengganti fungsi.

Pemeriksaan ini memvalidasi definisi dan role policy produk/arsip/Tampilan/pesanan/audit, menandai policy permisif tambahan yang berlaku bagi pengunjung atau akun login, serta memeriksa role yang dapat melewati RLS. Template `is_admin()` yang dikenal menerima email admin khusus; implementasi lain menghasilkan `admin:definition_matches = false` untuk ditinjau tanpa diubah. Status hijau tidak membuktikan email sesuai akun sebenarnya, MFA, seluruh konfigurasi layanan, atau operasi admin live.

Keempat migrasi dapat dijalankan ulang dan mempertahankan data serta fungsi/email admin yang sudah terpasang. Migrasi pesanan mempertahankan trigger dan hak akses fungsi lama. Migrasi Tampilan menambahkan RPC `admin_set_site` serta menolak penulisan langsung seluruh konfigurasi dari client lama. Migrasi media membatasi penghapusan Storage pada file yang sudah diklaim server dan mencegah editor lama memakai kembali nama tersebut. Migrasi revisi menambahkan kolom UUID `revision` pada produk/arsip dan menggantinya melalui trigger setiap kali baris ditulis. Pemasangan baru tetap memakai `supabase.sql`; jangan menjalankan ulang schema penuh dengan email admin bawaan pada instalasi yang sudah disesuaikan.

Setelah migrasi berhasil, muat ulang seluruh tab dashboard. RPC yang belum terpasang menghasilkan pesan pembaruan SQL; file media tetap disimpan apabila klaim/penghapusannya belum terkonfirmasi. Commit/push tidak menjalankan migrasi pada Supabase live. Pemeriksaan kesiapan hanya memeriksa metadata, sehingga login admin, unggahan, dan checkout live tetap perlu diverifikasi melalui akses yang sesuai.

Editor produk/arsip kini menyimpan hanya jika token revisi masih cocok. Jika baris berubah atau dihapus oleh editor lain, simpan ditolak dan draft tetap tersedia untuk diperiksa; buka ulang editor untuk mengambil versi terbaru. Produk baru memakai insert dengan ID UUID sehingga tidak mengganti produk yang kebetulan memiliki ID sama. Tanpa migrasi revisi, penyimpanan menampilkan instruksi penerapan SQL. Semua tab admin harus dimuat ulang agar memakai pemeriksaan revisi ini.

Produk dan arsip dibaca per halaman dengan jumlah total yang diperiksa. Jika halaman berikutnya gagal atau total berubah selama pemuatan, katalog menampilkan kegagalan tanpa menghapus keranjang. Barang yang tidak termuat dapat dihapus sendiri lewat tombol **Hapus** di drawer. Verifikasi checkout hanya meminta ID produk yang sedang dipesan.

Daftar pesanan admin juga membaca seluruh halaman dengan urutan waktu terbaru lalu ID. Tombol **Muat lagi** menampilkan data yang sudah diperoleh tanpa terpotong batas respons API. Kegagalan halaman atau perubahan jumlah selama pemuatan menampilkan error dan menyembunyikan aksi pesanan serta **Hapus semua**, sehingga data parsial tidak dianggap daftar lengkap.

Perubahan keranjang membaca penyimpanan terbaru di dalam Web Lock. Key yang sudah dihapus dianggap keranjang kosong, termasuk saat event dari tab lain belum diterima; menambah barang atau menekan tombol jumlah pada drawer lama tidak mengembalikan isi yang sudah dibuang. Data rusak atau kegagalan membaca penyimpanan tetap menghentikan perubahan.

Saat sumber video berubah, pemutaran lama dihentikan dan timer percobaan ulang serta observer dibatalkan. Event yang sudah mengantre hanya berlaku untuk instance video aktif, sehingga video lama tidak dapat menyembunyikan atau memutar ulang video penggantinya.

Unggahan baru dicatat pada draft asal. Membatalkan draft atau beralih tab/editor meminta pembersihan file tersebut melalui klaim server, termasuk foto yang sudah dikeluarkan dari galeri draft. Foto asli yang tersimpan di produk tetap dipertahankan. Penyimpanan yang masih berjalan diselesaikan dahulu sebelum pembersihan; jika akses sesi berakhir atau klaim gagal, file dapat tetap tersimpan dan tidak dianggap berhasil dibersihkan.

## Pengujian lokal

### Header keamanan dan temuan pemindai

`vercel.json` menerapkan CSP, `X-Frame-Options: DENY`, `nosniff`, HSTS,
`Referrer-Policy: no-referrer`, CORS untuk `https://x-official.vercel.app`, serta
`no-store, no-cache, must-revalidate` untuk browser serta `no-store` untuk CDN
pada seluruh path, termasuk `config.js` dan URL
dengan query. Jika domain utama diganti, sesuaikan origin CORS. Header ini baru
berlaku setelah perubahan diterapkan di Vercel; konfigurasi lokal tidak membuktikan
header respons production atau perilaku cache Vercel sudah berubah.

Seluruh form memakai POST. CSP `form-action` memblokir pengiriman form native;
checkout dan login tetap dikirim melalui SDK/JavaScript. Isian pembeli tidak boleh
ditaruh dalam query URL. SDK tidak memproses sesi dari URL karena aplikasi ini
memakai login kata sandi, tanpa alur OAuth/email callback.

Skrip Supabase tetap dikunci versi dan memakai SRI. Stylesheet Google Fonts yang
dinamis diganti dengan deklarasi font versi tetap di stylesheet halaman. CSP memakai
hash SHA-256 untuk skrip dan stylesheet inline, tanpa `unsafe-inline` atau
`unsafe-eval` pada skrip. `style-src-attr` masih mengizinkan style inline untuk
layout dinamis yang ada. Setelah mengubah isi `<script>` atau `<style>`, hitung ulang
hash SHA-256 base64 dari seluruh isi tag tersebut (termasuk whitespace) dan
perbarui hash yang sesuai di `vercel.json` dalam perubahan yang sama. Tes keamanan
akan gagal jika hash tertinggal. Jika endpoint Supabase diganti, sesuaikan origin
`connect-src`, `img-src`, dan `media-src` pada CSP juga.

Jalankan pemeriksaan keamanan lokal dengan Node.js 24 dan Chrome terpasang:

```sh
node --test tests/security.test.cjs
```

Set `CHROME_PATH` jika Chrome berada di luar lokasi standar macOS. Tes membaca
header konfigurasi, memeriksa hash/form/SRI, dan menjalankan halaman asli di server
localhost memakai header tersebut. Backend memakai fixture dan koneksi eksternal
diblokir. Tes ini memverifikasi CSP browser, bukan penerapan header oleh Vercel.

Komentar penanda bagian dashboard yang cocok dengan kata `ADMIN` pada aturan
bawaan ZAP sudah dihapus. Temuan timestamp masih memerlukan nilai Evidence dari
pemindai sebelum bisa dinyatakan selesai. Nama media lama memuat timestamp dan kunci anon publik memuat
waktu JWT; jangan mengubah nama objek atau token secara kosmetik karena dapat
memutus media/autentikasi. Unggahan baru sudah menggunakan UUID. “Modern Web
Application” adalah identifikasi aplikasi. “Retrieved from Cache” muncul jika
respons menyertakan `Age` yang valid atau `X-Cache: HIT`. Rewrite di `vercel.json`
mengarahkan `/`, `/index`, `/admin`, dan `/config.js` ke Function dengan header
`no-store` pada responsnya. `api/*.js` memilih berkas tetap melalui
`lib/serve-public.cjs`; query tidak digunakan untuk memilih atau mengubah berkas.
GET mengirim byte source asli, HEAD hanya header, dan metode lain ditolak dengan 405. Tidak ada dependency tambahan. Setiap request memakai Function sehingga
menambah pemakaian Function dan dapat menambah latensi dibanding aset statis.
`includeFiles` memastikan ketiga berkas sumber masuk bundle Function.
`outputDirectory: public` membatasi aset statis ke direktori kosong `public/`,
agar file sumber di root tidak mendahului rewrite Function.
Verifikasi production pada 13 Desember 2026 memperoleh `MISS` dan `Age: 0`
pada 12 GET berulang ke `/`, `/config.js`, `/admin`, dan `/index.html`;
semua body cocok dengan source. Vercel tetap menambahkan `Age: 0`, sehingga
aturan ZAP 10050-2 yang menerima nilai Age nonnegatif masih dapat muncul.
Perubahan ini menghindari penggunaan ulang respons cache, bukan menjamin nol
peringatan ZAP.
Header `Age`/status cache tidak dihapus untuk menyembunyikan temuan; verifikasi
ulang respons production dengan permintaan berulang setelah deployment. HTML dan
`config.js` publik tidak berisi sesi atau pesanan pembeli; respons data privat dari
Supabase perlu dinilai tersendiri. Cache media Supabase dan header layanan eksternal
diatur oleh layanan tersebut. Tidak ada push, deployment, atau migrasi database
yang dijalankan oleh pengujian ini.

Dengan Node.js 18 atau lebih baru, jalankan dari folder repo:

```sh
node --test tests/storefront.test.cjs tests/draft-cart.test.cjs
```

Pengujian menggunakan DOM dan Supabase tiruan di memori, tanpa akses jaringan atau perubahan database asli. Skenarionya mencakup kegagalan pustaka/koneksi, keranjang saat checkout, respons data yang datang tidak berurutan, transisi halaman, penghapusan media yang ditolak database, penyimpanan isian checkout, pergantian negara, serta pesanan berhasil dan gagal. Pemeriksaan sintaks JavaScript halaman juga termasuk di dalamnya. Tidak ada tahap build atau linter yang dikonfigurasi karena situs ini statis.

Untuk pengujian Chrome nyata, gunakan Node.js 24 dan Chrome yang sudah terpasang:

```sh
node tests/browser-concurrency.cjs "/path/to/google-chrome"
```

Argumen path boleh dihilangkan pada macOS dengan Chrome di lokasi standar. Runner memakai profil sementara, Web Locks browser asli, form checkout dan input file asli, serta backend fixture di `127.0.0.1`; permintaan ke layanan eksternal diblokir. Profil dan proses yang dibuat runner dibersihkan setelah selesai. Runner tidak memasang software atau memakai konfigurasi/kredensial Supabase.

Perbaikan antartab mencakup konfirmasi checkout yang terikat pada rincian pesanan dan perubahan jumlah keranjang dari penyimpanan terbaru. Perubahan keranjang di tab lain memperbarui badge, drawer, dan ringkasan checkout tanpa memuat ulang halaman; isian checkout dipertahankan. Pengurangan keranjang menyimpan penanda UUID bersama isinya supaya retry setelah kegagalan penyimpanan tidak mengurangi barang dua kali. Format keranjang lama tetap dapat dibaca. Keranjang/checkout memakai Web Locks pada HTTPS/localhost, dalam browser/profil dan origin yang sama. Penyimpanan Tampilan memakai transaksi RPC di database, sehingga perubahan slot berbeda dari profil/perangkat berbeda digabungkan tanpa bergantung pada Web Locks browser.

Setelah migrasi media terpasang, penghapusan produk/foto dan reset Tampilan meminta klaim server sebelum menghapus file. Server memeriksa seluruh referensi produk tersembunyi, foto arsip, dan konfigurasi bersarang dengan kunci transaksi yang sama dengan penulisan referensi. File bersama dan tiga media bawaan tetap dilindungi. Nama yang sudah diklaim tidak dapat digunakan kembali; jika editor lama menyimpan foto tersebut, unggah ulang agar mendapat nama UUID baru. Path folder/format yang tidak didukung dipertahankan dan URL yang meragukan ditolak. Jika RPC atau konfirmasi Storage gagal, dashboard memberi pemberitahuan dan tidak menganggap pembersihan berhasil. Tidak ada penyapuan otomatis seluruh file yatim yang terkumpul sebelum migrasi.

Jika PostgreSQL dan `psql` sudah tersedia, gunakan database test terpisah yang namanya berakhiran `_test`:

```sh
node tests/orders-guard.cjs <nama_database_test>
```

Runner trigger memakai fungsi dari `supabase.sql` pada tabel sementara, lalu membatalkan transaksinya. Skenarionya meliputi ongkir, ukuran, jumlah, kontak/alamat wajib, total, dan rincian nama/harga dari server. Jangan arahkan runner ke database production.

Untuk pemeriksaan integrasi SQL, gunakan database test **kosong** dengan role pemilik yang dapat membuat role/schema:

```sh
node tests/supabase-integration.cjs x_local_test
```

Runner integrasi membuat fixture `auth`/`storage`, memasang seluruh schema dua kali, dan menguji RPC/RLS dalam transaksi yang dibatalkan di akhir. Tidak ada PostgreSQL atau dependency yang dipasang oleh runner. Hasil ini memeriksa SQL lokal, bukan layanan Auth/Storage/PostgREST Supabase live.

Pengujian konkurensi juga memakai database test **kosong** tersendiri:

```sh
node tests/orders-concurrency.cjs x_concurrency_test
node tests/site-concurrency.cjs x_site_concurrency_test
node tests/media-cleanup.cjs x_media_cleanup_test
node tests/record-concurrency.cjs x_record_concurrency_test
```

Gunakan database kosong tersendiri untuk masing-masing runner. Keempatnya memasang fixture/schema dan menyimpan data uji agar dua koneksi dapat saling melihat transaksi; data fixture tetap berada di database test setelah selesai. Jangan gunakan database development berisi data pengguna atau database production. Runner menolak database yang sudah memiliki tabel public/schema auth/storage. Runner Tampilan memeriksa insert pertama, merge slot berbeda, reset, update slot sama, serta rollback transaksi yang sedang ditunggu. Runner media memeriksa klaim/referensi, retry, alias URL, policy permisif tambahan, serta urutan commit/rollback antara penyimpanan referensi dan klaim/pembaruan Storage. Runner revisi memastikan editor kedua ditolak setelah transaksi pertama commit, dan dapat menyimpan setelah transaksi pertama rollback. Ini menguji metadata dan RLS lokal, bukan penghapusan byte melalui API Storage live.

Pemeriksaan publik live juga memakai Node.js 24 dan Chrome yang sudah terpasang:

```sh
node tests/live-readiness.cjs
```

Runner hanya mengizinkan GET/HEAD, memeriksa status pembacaan publik dan keberadaan form login, serta membandingkan hash HTML dengan source lokal. Dua HEAD tambahan memeriksa ketersediaan kolom `revision` tanpa mengambil baris produk/arsip. Kolom yang tidak tersedia atau percobaan request tulis membuat runner gagal; OPTIONS dijawab lokal. Ia tidak login, membaca nilai kredensial, mengunggah media, atau membuat pesanan. Hash yang berbeda dapat berarti perubahan lokal belum dirilis; kolom yang tersedia belum membuktikan trigger, policy, atau seluruh migrasi benar.

Pengujian alat pemeriksaan tersebut memakai Chrome dan server fixture localhost:

```sh
node --test tests/live-readiness.test.cjs
```

Pada pemeriksaan 7 Desember 2026, HEAD kolom `id` produk/arsip berhasil **200**, sedangkan HEAD `revision` ditolak **400**. Schema API live belum kompatibel dengan editor revisi. Jalankan atau periksa migrasi revisi pada project Supabase yang dipakai situs, termasuk pemuatan ulang schema API, lalu ulangi pemeriksaan 73 kondisi dan runner live. Perubahan ini tidak dijalankan otomatis oleh commit/push.

Hasil putaran terbaru dicatat di [laporan verifikasi](VERIFICATION-2026-12-07.md). Pengujian JavaScript mencakup pergantian UID, respons admin terlambat, penguncian status setelah render ulang, dua tab berbagi storage, kegagalan penyimpanan konfirmasi/keranjang, checkout baru setelah pesanan lama, serta penyimpanan Tampilan melalui RPC. Pengujian PostgreSQL memakai database test terpisah; pengujian browser memakai backend fixture localhost dan mencakup profil browser yang terisolasi untuk Tampilan.

Chrome nyata pada localhost dengan backend fixture juga lulus untuk form checkout, dua tab saat respons hilang/sukses, draft sesuai UID, status tetap terkunci setelah render, serta overflow rute utama pada viewport 390 × 844. Tidak ada exception browser yang tidak tertangani. Pengujian tersebut tidak menjalankan login atau operasi tulis Supabase production.

## Perbaikan 7 Desember 2026

- Keranjang dipertahankan saat pustaka Supabase tidak tersedia, konfigurasi client gagal, atau koneksi terputus; keranjang juga diperbarui saat checkout.
- Respons pemuatan lama dan transisi halaman tertunda tidak lagi menimpa data/tampilan terbaru; daftar pesanan lama dibersihkan setelah keluar dari akun.
- Isian checkout dan metode pembayaran tersimpan saat diubah; pergantian negara memperbarui kolom wilayah dan format kode pos.
- Penghapusan produk/arsip disimpan ke database; file media lama dipertahankan untuk melindungi perubahan admin bersamaan.
- Arsip yang gagal dimuat menampilkan pesan error, data contoh ditandai, dan konfirmasi pesanan tidak lagi mengklaim email otomatis sudah terkirim.

### Susulan pemeriksaan bug

- Tombol checkout tetap terkunci selama verifikasi/penyimpanan, termasuk setelah tampilan dirender ulang. Data pesanan diambil saat pengiriman dimulai; tambahan belanja selama proses tetap berada di keranjang setelah sukses.
- Penyimpanan admin memakai daftar foto yang dihapus milik form asal. Respons simpan lama tidak menutup atau menimpa form produk lain, baik penyimpanan berhasil maupun gagal.
- Keranjang tetap tersimpan jika `config.js` gagal dimuat atau backend belum dikonfigurasi. Perubahan harga memuat ulang katalog agar pembeli dapat meninjau harga baru lalu mencoba kembali.
- Trigger pesanan menolak ongkir kosong dan ukuran habis/tidak terdaftar, dengan ukuran bawaan yang sama seperti toko. Perubahan ini baru aktif di server setelah diterapkan ke database.

### Penyelesaian 12 temuan audit

- Checkout menyimpan UUID dan rincian pesanan sebelum mengirim. RPC `place_order` mengunci UUID, membandingkan hash payload, dan mengembalikan nomor yang sama saat dicoba ulang; data pembeli tetap tidak dapat dibaca publik. Jika browser tidak dapat menyimpan identitas permintaan, pengiriman dihentikan. Rincian pesanan dikunci sampai hasil pengiriman diketahui.
- Server mewajibkan nomor, kontak/alamat, negara, metode pembayaran, serta kode pos yang valid. Nama/harga item diambil dari produk di database; jumlah `null` juga ditolak. Pesanan lama tidak diubah oleh validasi insert ini.
- Batch media terikat pada editor asal, form dikunci selama simpan/unggah, draft dipertahankan di memori saat login berakhir, dan status pesanan memperbarui cache setelah sukses atau dipulihkan saat gagal.
- Pemeriksaan media mencakup produk, arsip, tampilan, dan draft aktif. Pembersihan file tak terpakai membutuhkan klaim server dari migrasi media terbaru; pembacaan gagal/terpotong tidak menghapus file. Hapus semua memakai RPC `admin_delete_all`, sehingga audit dan penghapusan data berhasil atau dibatalkan bersama.
- Pengguna nonadmin yang login dapat membaca produk publik. Produk asli tanpa deskripsi memakai teks netral, dan halaman produk membedakan proses memuat, koneksi gagal, serta 404.

**Urutan penerapan:** pasang dan verifikasi `supabase.sql` terbaru sebelum merilis frontend ini. Checkout dan hapus semua kini membutuhkan kedua RPC di atas; versi database lama belum mendukungnya. Commit/push file tidak menerapkan SQL ke Supabase live. Lihat [laporan audit dan status perbaikan](AUDIT-2026-12-07.md).

### Perbaikan empat temuan verifikasi lanjutan

- Draft/cache admin diikat ke UID. Sesi yang berakhir dapat dipulihkan oleh UID yang sama; logout eksplisit/pergantian UID membuang state privat. Respons operasi lama tidak diterapkan pada sesi baru.
- Penguncian status disimpan per ID pesanan sehingga tetap berlaku setelah render ulang. Penyelesaian update juga membatalkan pemuatan data lama yang dapat mengembalikan status sebelumnya.
- Checkout memakai Web Locks untuk menyelaraskan tab pada origin yang sama, membaca ulang permintaan tertunda di dalam kunci, dan menyimpan tanda konfirmasi tanpa data pembeli. Browser yang tidak mendukung kunci ini diminta memakai browser terbaru; pengiriman dihentikan untuk mencegah duplikasi. Jalankan situs melalui HTTPS atau localhost.
- Trigger pesanan memakai kunci transaksi bersama sebelum menghitung jumlah pesanan, termasuk insert langsung. Waktu server diambil setelah memperoleh kunci. Pada batas 19 pesanan, request ke-20 diterima dan request bersamaan berikutnya ditolak; retry UUID yang sama tetap diterima.

**SQL perlu diterapkan ulang** meskipun versi sebelumnya sudah berhasil dijalankan: fungsi `orders_insert_guard()` kini memiliki penguncian batas pesanan. Perubahan ini tidak menghapus data lama. Rincian reproduksi dan hasil perbaikannya ada di [laporan verifikasi](VERIFICATION-2026-12-07.md).

## 1. Siapkan Supabase (sekali saja)

1. Daftar di supabase.com, lalu **New project**. Simpan kata sandi database-nya.
2. Buka **SQL Editor → New query**, tempel seluruh isi `supabase.sql`, klik **Run**.
3. Buka **Authentication → Users → Add user → Create new user**. Isi surel dan kata sandi Anda. Centang auto-confirm. Ini akun admin Anda. **Catat surelnya** — surel inilah yang harus diisi sebagai `ADMIN_EMAIL` di `supabase.sql` (lihat "Menerapkan perbaikan keamanan" di bawah).
4. Buka **Authentication → Sign In / Providers**, matikan **Allow new users to sign up** supaya orang lain tidak bisa mendaftar.
5. Buka **Project Settings → API**. Salin **Project URL** dan kunci **anon public**, lalu tempel ke `config.js`.

## 2. Unggah ke GitHub

1. Buat repository baru di github.com.
2. **Add file → Upload files**, seret semua isi folder ini, lalu **Commit changes**. (Tidak ada folder `media` di repo ini — foto hero dan video diatur lewat dashboard Supabase di menu Tampilan.)

## 3. Pasang di Vercel

1. Di vercel.com klik **Add New → Project → Import** repository tadi.
2. Framework Preset: **Other**. Biarkan kolom Build Command dan Output Directory kosong. Klik **Deploy**.
3. Situs aktif di `nama-proyek.vercel.app`. Domain sendiri bisa ditambah di **Settings → Domains**.

## 4. Memakai dashboard

Buka `alamat-situs/admin` (tidak ada tautannya di toko, hanya Anda yang tahu), lalu masuk dengan akun tadi.

- **Produk**: klik _Impor produk contoh_ sekali untuk mengisi contoh, lalu ubah atau hapus. Foto diunggah langsung dari komputer atau ponsel.
- **Kronologi**: kelola barang arsip untuk Pria dan Wanita. Pilih Untuk, Kategori (Siap Pakai, Sepatu, Tas, Aksesoris, Perhiasan), dan foto. Tiap kategori menjadi satu carousel di halaman Kronologi.
- **Tampilan**: ganti foto hero Pria dan Wanita serta video layar penuh. Ada dua kolom video: satu untuk laptop (lebar) dan satu khusus HP (potret 9:16).
- **Pesanan**: lihat pesanan masuk dan ubah statusnya.

## Catatan

- Ukuran file maksimal di Supabase gratis 50 MB. Untuk video, pakai mp4 sekitar 5–15 detik dan di bawah 50 MB. Foto sebaiknya di bawah 500 KB.
- Kunci `anon` boleh publik. **Jangan** pernah menaruh kunci `service_role` di file mana pun.
- Alamat pembeli tersimpan di tabel `orders` dan hanya bisa dibaca admin.
- Foto hero bawaan adalah karya seniman lain. Pastikan Anda punya izin memakainya, atau ganti lewat dashboard.
- Sebelum `config.js` diisi, toko tetap tampil dengan produk contoh, tetapi dashboard belum bisa dipakai.
- Pembayaran V2 mengikuti panduan [V2.md](V2.md).
- Foto hero bawaan adalah mockup kaos dari Pngtree. Pastikan Anda punya izin memakainya, atau ganti lewat dashboard.

## Menerapkan perbaikan keamanan (wajib, sekali saja)

Perbaikan bug 27–28 Nov dan 7 Desember 2026 mengubah `supabase.sql`. File di repo saja tidak mengubah database. **Untuk instalasi X yang sudah diperbarui, gunakan migrasi khusus pada bagian awal README agar email admin kustom tetap terjaga.** Langkah schema penuh berikut ditujukan untuk pemasangan awal atau instalasi lama yang belum memiliki schema keamanan dasar; tinjau perubahan sebelum menjalankannya:

1. Buka `supabase.sql`, ganti `halo@heritiersduvide.id` di fungsi `is_admin()` dengan **surel login admin Supabase Anda** (akun dari langkah 1.3).
2. Buka **SQL Editor → New query**, tempel seluruh isi `supabase.sql`, klik **Run**.
3. Uji: masuk dashboard admin, ubah satu produk dan simpan. Kalau gagal menyimpan, surel di langkah 1 salah — ulangi dengan surel yang benar.
4. Aktifkan MFA untuk akun admin: **Authentication → Users → akun admin → Factors**.
5. Jangan hidupkan lagi "Allow new users to sign up".

Yang berubah di database: hanya akun admin yang boleh menulis (termasuk membaca produk tersembunyi dan menulis `audit_log`); kedua role pengunjung/pengguna login dapat membaca produk publik; pesanan dibatasi dan kontak/alamat divalidasi (status dipaksa 'baru', waktu dari server, nomor/UUID unik, nama/harga items dari database, total diperiksa, ongkir hanya Rp25.000/Rp60.000, maks 20 pesanan per menit); RPC pesanan dapat dicoba ulang tanpa pesanan kedua; upload hanya gambar/video oleh admin (mimetype + ekstensi diperiksa); harga produk tidak boleh negatif dan nama tidak boleh kosong; aksi "hapus semua" dan pencatatannya di `audit_log` dilakukan dalam satu transaksi.

## Perubahan 27 Nov 2026 (perbaikan bug, ronde 2)

- Halaman Wanita tidak lagi kosong: kalau Supabase belum punya produk wanita, katalog contoh wanita ikut tampil.
- Kronologi tidak lagi menggandakan item sampai 12x; tiap barang arsip tampil 1x per putaran carousel.
- Ukuran "habis" kini hanya dari data stok admin, bukan rumus acak.
- Kode diskon `X10` dihapus; kolom diskon di checkout dihapus.
- Tombol pembayaran cepat (Shop Pay/PayPal/Apple Pay/G Pay) yang tidak berfungsi dihapus; checkout kini jelas menyatakan pesanan dicatat dulu dan pembayaran dikonfirmasi manual, tombolnya "Buat pesanan".
- Video koleksi kini ada kontrolnya; fallback hero/video tidak lagi menunjuk file `media/` yang tidak ada di repo.
- Pencarian produk ditambahkan di halaman toko; footer dilengkapi tautan navigasi + surel; ditambahkan meta Open Graph; banner cookie tidak lagi menutupi footer.
- Keranjang produk asli tidak lagi terhapus saat halaman di-reload (dulu `drawCart` jalan sebelum data Supabase siap).
- Checkout tidak lagi "berhasil" saat Supabase tidak tersambung; checkout yang produknya sudah dihapus admin tidak lagi crash.
- Total tidak lagi tertulis "IDR Rp 225.000"; provinsi tidak lagi default Aceh (ada pilihan "Pilih provinsi", negara non-Indonesia memakai isian wilayah).
- Isian form checkout tidak lagi hilang saat jumlah diubah dari drawer; ukuran yang dipilih di halaman produk tidak lagi ke-reset saat data dimuat ulang; pilihan pembayaran dipertahankan kalau simpan gagal; data pembeli tidak lagi terbawa ke pesanan berikutnya.
- Keranjang divalidasi ulang ke server sebelum pesanan disimpan (produk dihapus/disembunyikan/berubah harga ditolak).
- Arsip kosong kini memakai data contoh (seperti produk); arsip format lama tidak lagi berubah gender saat disimpan; video gagal load kini bisa dicoba lagi; admin tidak bisa menyimpan produk tanpa nama seharga Rp 0; tipe barang tak dikenal tidak lagi tampil "undefined"; pencarian direset saat pindah gender.
- Keamanan: aturan akses diperketat (lihat "Menerapkan perbaikan keamanan"), script Supabase memakai SRI, ID produk di-escape di HTML, gambar rusak diganti placeholder, file media lama dipertahankan untuk melindungi perubahan bersamaan, "hapus semua" tercatat di `audit_log`, katalog contoh diberi penanda.
- Layout: judul toko + pencarian bisa wrap di HP, carousel diberi fade di tepi, menu dropdown bisa dibuka dengan keyboard, kutipan boleh wrap di layar kecil, banner cookie tidak menutupi footer.

## Perubahan 28 Nov 2026 (perbaikan audit bug, ronde 3)

- **Keamanan (penting):** daftar pesanan admin tidak lagi menelan mentah jumlah item pesanan (stored XSS) — semua field kini di-escape. Total pesanan kini divalidasi dan dihitung ulang di server dari harga produk di database (trigger); ongkir hanya Rp25.000/Rp60.000; pesanan dibatasi maks 20 per menit. Kebijakan baca produk admin dan tulis audit_log kini hanya untuk akun admin; harga produk tidak boleh negatif dan nama tidak boleh kosong; upload media diperiksa ekstensi filenya juga.
- **Checkout:** validasi keranjang kini fail-closed (gagal verifikasi = pesanan ditolak, bukan diloloskan) dan memeriksa ukuran masih tersedia; produk contoh tidak bisa dipesan; isi form checkout tersimpan saat halaman di-refresh; telepon wajib diisi dan kode pos harus 5 digit; fokus kursor tidak lagi hilang saat halaman checkout di-render ulang; header tidak lagi menutupi bagian atas checkout.
- **Toko:** katalog contoh hanya tampil kalau database benar-benar kosong (bukan saat koneksi gagal — kalau gagal, tampil pesan error); tautan produk yang sudah dihapus menampilkan "Produk tidak ditemukan".
- **Admin:** hapus foto di form edit baru benar-benar menghapus file setelah simpan berhasil; gagal simpan tidak lagi menghapus isian form; "hapus semua" kini ikut membersihkan file media; daftar pesanan dibatasi 50 terbaru dengan tombol "Muat lagi"; harga desimal ditolak dengan benar (step 1).
- **Lainnya:** label batas video disamakan jadi 50 MB; font yang tidak dipakai dihapus; carousel Kronologi dengan 1 item tidak lagi bercelah; `og:url` diperbaiki ke x-official.vercel.app; kode mati dibersihkan.
- **Masih perlu Anda:** jalankan `supabase.sql` baru di SQL Editor (lihat "Menerapkan perbaikan keamanan") — tanpa itu, validasi server di atas belum aktif di database live; ubah tipe arsip "Hoodie" dari tee menjadi hood lewat dashboard; sediakan gambar Open Graph yang lebih kecil (saat ini 2,4 MB).

## Verifikasi rilis dan staging

GitHub Actions menjalankan regresi JavaScript, Chrome, dan PostgreSQL fixture tanpa akses production. Gunakan [checklist checkout manual staging](docs/STAGING-CHECKOUT.md) untuk memverifikasi alur dari HP hingga bukti, pengiriman, dan resi.

## Pemeriksaan katalog sebelum promosi

Lihat [pemeriksaan isi katalog](CATALOG-LAUNCH.md) untuk membuat lembar kerja deskripsi, ukuran, dan aset asli. Data contoh tidak dianggap materi siap jual.

## Pemeliharaan kode

Lihat [peta kode dan cara menjalankan formatter](docs/STRUKTUR-KODE.md).
