# Verifikasi ulang X — 7 Desember 2026

## Perbaikan tiga temuan tambahan

Pemeriksaan setelah commit `9f5d5fb` membuktikan tiga bug tambahan. Perbaikan berikut telah diuji pada source terbaru:

| Temuan | Perbaikan dan bukti |
| --- | --- |
| Konfirmasi pesanan lama dianggap keberhasilan checkout baru pada tab yang sudah terbuka | Receipt dibandingkan dengan keadaan saat submit dan fingerprint SHA-256 rincian item, harga, pengiriman, serta informasi checkout. Receipt menyimpan UUID, nomor, dan fingerprint; tidak menambah salinan alamat/kontak. Checkout baru mengirim request baru, sedangkan checkout sama yang sedang antre tetap memakai satu pesanan. Perbedaan rincian pada pesanan tertunda ditampilkan untuk ditinjau sebelum retry. |
| Tambahan barang/jumlah dari tab lain hilang ketika checkout pertama selesai | Semua mutasi memakai kunci `x_cart` dan membaca penyimpanan terbaru; render tidak menulis state lama. Pengurangan barang beserta penanda UUID disimpan dalam satu nilai, sehingga retry setelah kegagalan tulis/penghapusan pending tidak mengurangi dua kali. Array keranjang versi lama tetap dapat dibaca. |
| Dua unggahan Tampilan menimpa slot masing-masing | Penyimpanan memakai kunci `x_site_config`, membaca konfigurasi terbaru di dalam kunci, lalu mengubah satu key. Reset juga mempertahankan slot lain dan memakai referensi media terbaru. Kegagalan baca/tulis tidak mengunci operasi berikutnya; pergantian identitas membatalkan operasi yang mengantre. |

**Hasil terbaru: 81/81 tes JavaScript dan 5/5 skenario Chrome nyata lulus.** Lima reproduksi utama dijalankan terhadap source `9f5d5fb` melalui salinan sementara dan semuanya gagal sebagaimana diharapkan; pada source perbaikan seluruh tes lulus. Skenario Chrome menggunakan dua tab yang sudah terbuka, respons checkout tertahan, penambahan barang/jumlah, dua unggahan file bersamaan, satu unggahan ditolak, serta deduplikasi checkout. Tidak ditemukan exception browser yang tidak tertangani. Runner tersimpan di `tests/browser-concurrency.cjs` dan memakai fixture localhost tanpa mengakses kredensial atau layanan production. SHA-256 HTML fixture pada verifikasi: `49fed435e075d948a6d106fdb0ee173125b2c71944a238da036989edef00c0e7`.

Pemeriksaan sintaks kedua runner dan `git diff --check` lulus. Project tidak memiliki build/linter. SQL tidak diubah dalam perbaikan ini; pengujian PostgreSQL yang dicatat di bagian berikut merupakan hasil putaran sebelumnya dan tidak dijalankan ulang. Semua proses/profil browser dan fixture sementara yang dibuat untuk pengujian telah dihentikan/dibersihkan.

**Batas:** Web Locks mengoordinasikan tab pada origin dan profil browser yang sama. Penyimpanan Tampilan serentak dari profil/perangkat berbeda belum memiliki merge atomik di server. Login admin, unggahan, serta checkout pada Supabase production tidak diuji atau diubah dalam putaran ini. Catatan kebutuhan penerapan SQL pada putaran sebelumnya tetap berlaku.

**Hasil verifikasi awal:** pengujian yang sudah ada lulus, tetapi pemeriksaan skenario tambahan membuktikan empat masalah berikut. Bagian reproduksi di bawah mencatat versi sebelum perbaikan.

## Status setelah perbaikan lanjutan

Keempat temuan telah diperbaiki pada source dan SQL lokal:

| Temuan | Perbaikan dan bukti |
| --- | --- |
| 1 | State admin diikat ke UID; logout eksplisit/pergantian UID mengosongkan draft/cache, sedangkan pemulihan UID sama mempertahankan draft. Respons simpan/baca/cleanup dari sesi lama diabaikan. Tes VM dan Chrome mencakup pergantian akun serta pemulihan pemilik yang sama. |
| 2 | Kunci status per ID pesanan bertahan setelah render. Request kedua ditahan sampai operasi pertama selesai; response baca data sebelum update tidak dapat mengembalikan status lama. Tes mencakup sukses/gagal, render ulang, dan pembacaan terlambat; kontrol DOM Chrome tetap disabled lalu kembali ke nilai tersimpan. |
| 3 | Web Locks menyerialkan checkout antartab; permintaan tertunda dan tanda konfirmasi dibaca di dalam kunci. Dua tab Chrome dengan respons pertama hilang memakai UUID sama dan menyimpan satu pesanan fixture; jika respons pertama sukses, kedua tab menampilkan konfirmasi dengan hanya satu request. |
| 4 | Trigger memperoleh kunci transaksi bersama sebelum menghitung batas. PostgreSQL nyata mengonfirmasi request ke-21 ditolak setelah menunggu transaksi ke-20, melalui RPC maupun insert langsung; retry UUID sama tetap berhasil pada batas penuh. |

Verifikasi pada perbaikan empat temuan sebelumnya: **62/62 tes JavaScript**, **45/45 pemeriksaan trigger**, **21/21 pemeriksaan integrasi SQL**, dan **5/5 pemeriksaan konkurensi PostgreSQL 17.12** lulus. **Lima kelompok pemeriksaan Chrome** lulus, termasuk form checkout native, dua tab, sesi admin, kunci status, serta overflow mobile 390 × 844; tidak ada exception browser yang tidak tertangani. HTML/JSON, sintaks runner, dan pemeriksaan diff juga lulus; project tidak menyediakan build/linter.

Perubahan SQL lanjutan ini **belum diterapkan ke Supabase live**, walaupun pengguna telah mengonfirmasi pemasangan versi sebelumnya. Terapkan kembali `supabase.sql` terbaru untuk mengaktifkan penguncian batas pesanan. Browser memerlukan Web Locks pada HTTPS/localhost; tanpa dukungan tersebut, aplikasi menghentikan pengiriman dengan pesan agar browser diperbarui. Seluruh pengujian tulis memakai fixture lokal, bukan akun atau data pembeli production.

## Versi dan lingkup

- Repository `/Users/adrian/Projects/X`, branch `main`, HEAD `055c3952fa8b5682c93c537fa0340e8c2d181b09`; working tree bersih saat mulai.
- Meninjau seluruh implementasi toko/admin/SQL serta perubahan `fc6b2f3..055c395`, bukan hanya skenario yang sudah tercakup tes.
- HTML di `https://x-official.vercel.app/` cocok byte demi byte dengan `index.html` lokal; SQL yang disajikan situs juga cocok dengan file lokal. Ini membuktikan versi file yang disajikan, bukan fungsi SQL yang terpasang di database.
- Pengguna mengonfirmasi SQL terbaru berhasil dijalankan di Supabase live. Konfirmasi tersebut belum diverifikasi melalui akses administratif ke database live.

## Temuan yang direproduksi

### 1. Sedang — draft dan cache admin tidak diikat pada identitas pengguna

**Lokasi:** `index.html:1198` dan `index.html:1278`.

Draft editor dipertahankan setelah logout, lalu ditampilkan kembali ketika pengguna berbeda login. `CAN` hanya menyimpan boolean keberadaan sesi; perubahan UID pada dua sesi yang sama-sama authenticated tidak memicu pembersihan cache atau pemuatan ulang.

**Bukti VM dengan fixture:** sesi berakhir, kemudian akun dengan UID berbeda masuk; `ED.id` tetap `A` dan teks draft privat fixture terlihat. Pada pergantian sesi authenticated langsung, cache masih berisi satu pesanan fixture, alamatnya tetap terlihat, dan jumlah pembacaan backend tambahan **0**. Reviewer juga menjalankan jalur klik logout dengan `auth.signOut()` tiruan yang berhasil sebelum login UID berbeda.

**Dampak:** draft dan data yang sudah dimuat untuk akun sebelumnya dapat terlihat pada akun berikutnya dalam tab yang sama. Ini kebocoran state client, bukan bukti bahwa RLS mengizinkan pembacaan baru.

**Perbaikan yang diperlukan:** catat UID pemilik state; pertahankan draft saat sesi pemilik yang sama dipulihkan, tetapi kosongkan state privat pada logout eksplisit/pergantian UID. Retensi draft setelah logout eksplisit merupakan regresi perubahan terakhir; perbandingan sesi hanya berdasarkan boolean sudah ada sebelumnya.

### 2. Sedang — respons update status lama dapat menimpa cache status terbaru

**Lokasi:** `index.html:1222`; jalur render ulang `index.html:1202`.

Elemen select dikunci hanya selama request dari elemen tersebut. Render ulang, misalnya melalui “Muat lagi”, membuat select baru yang tidak terkunci. Request kedua dapat dikirim sebelum request pertama selesai.

**Bukti VM:** backend fixture menerapkan `diproses` tetapi menahan respons; setelah render ulang, request `dikirim` selesai; respons pertama kemudian dilepas. Hasil akhir **status server `dikirim`, cache `diproses`**, dan select hasil render ulang tidak memiliki `disabled`.

**Dampak:** layar berikutnya menampilkan status lama meskipun update terakhir di server sudah benar. Tes status lama hanya memeriksa request serial.

**Perbaikan yang diperlukan:** kunci request atau simpan nomor revisi per ID pesanan di state yang bertahan setelah render, lalu abaikan respons yang sudah usang.

### 3. Sedang — tab lain tidak membaca identitas pesanan yang sedang menunggu konfirmasi

**Lokasi:** `index.html:872` dan `index.html:948`.

`x_order_pending` dibaca sekali saat halaman mulai. Dua tab yang sudah terbuka memiliki `pendingOrder` masing-masing. Jika pengiriman dari tab pertama sudah tersimpan tetapi responsnya hilang, tab kedua tetap membuat UUID baru saat pembeli mencoba melalui tab tersebut.

**Bukti VM:** dua instance dengan keranjang sama dan penyimpanan browser bersama mengirim **dua request dengan dua UUID berbeda**. Pemeriksaan PostgreSQL terpisah menunjukkan dua UUID/nomor berbeda untuk keranjang yang sama diterima dan menyimpan **dua baris pesanan**. Retry dengan UUID yang sama tetap dilindungi; celahnya ada pada koordinasi antartab.

**Dampak:** potensi pesanan ganda ketika pembeli berpindah tab untuk mengulang pengiriman yang hasilnya belum diketahui.

**Perbaikan yang diperlukan:** koordinasikan operasi checkout antartab dan periksa kembali permintaan tertunda sebelum membuat identitas baru; tambahkan tes dua tab dengan satu penyimpanan bersama.

### 4. Sedang — batas 20 pesanan per menit dapat dilewati oleh request bersamaan

**Lokasi:** `supabase.sql:201`; lock per UUID berada di `supabase.sql:271`.

`count(*)` dan insert tidak diserialkan antara request UUID berbeda. Transaksi kedua tidak melihat baris yang belum di-commit oleh transaksi pertama.

**Bukti PostgreSQL 17.12:** dari 19 pesanan pada jendela yang sama, transaksi RPC pertama ditahan sebelum commit; setelah memastikan transaksi tersebut berada pada penghalang `PgSleep`, RPC UUID berbeda dijalankan. **Kedua request sukses dan jumlah menjadi 21.** Seluruh data merupakan fixture lokal.

**Dampak:** batas yang didokumentasikan tidak berlaku konsisten pada permintaan bersamaan. Ini masalah yang sudah ada sebelum commit terakhir; tes concurrency sebelumnya hanya memeriksa UUID sama.

**Perbaikan yang diperlukan:** serialkan pemeriksaan batas dan insert pada trigger, sehingga RPC dan insert langsung sama-sama tercakup; uji request UUID berbeda pada batas 19/20.

## Pemeriksaan yang lulus saat verifikasi awal

| Pemeriksaan | Hasil dan batas |
| --- | --- |
| Tes JavaScript repo | **48/48 lulus**, DOM/backend tiruan. |
| Trigger PostgreSQL | **45/45 lulus**, PostgreSQL 17.12, tabel sementara. |
| Integrasi schema/RPC/RLS | **21/21 lulus**, schema dipasang dua kali pada fixture auth/storage minimal. |
| Chrome, situs live | Beranda dimuat; katalog menampilkan **16 kartu produk**, tanpa pesan gagal/contoh; GET produk, arsip, tampilan masing-masing merespons **200**; halaman admin menampilkan form login dalam profil browser terisolasi. Tidak ada request tulis yang diizinkan oleh runner. |
| Chrome, localhost + backend fixture | Pencarian produk; ukuran dan tambah keranjang; form checkout native browser; respons hilang, reload, retry memakai UUID sama dan satu pesanan fixture; draft kembali setelah pemulihan sesi UID sama. **5 kelompok pemeriksaan lulus, tanpa exception browser yang tidak tertangani.** |
| Chrome, viewport mobile | Rute beranda, katalog, produk, checkout, admin tidak melebar melampaui viewport **390 × 844** pada fixture. Ini pemeriksaan overflow, bukan audit visual lengkap. |
| Pemeriksaan statis | HTML dapat diparse, ID statis unik, referensi script lokal tersedia, JSON Vercel valid, hash SRI SDK Supabase CDN cocok, `git diff --check` lulus. |
| Lint/build | Tidak ada konfigurasi linter atau tahap build; aplikasi statis. |

Pengujian browser lokal menjalankan HTML aplikasi dengan backend fixture yang jelas, tanpa memakai kredensial atau data pembeli asli. Pemeriksaan situs live hanya navigasi dan pembacaan publik. Nilai API key dan file konfigurasi rahasia tidak dibaca atau ditampilkan. Semua proses Chrome/server localhost/PostgreSQL yang dimulai untuk verifikasi ini dihentikan dan direktori fixture sementara dibersihkan.

## Batas dan keputusan

- Login admin nyata, operasi tulis Auth/Storage/PostgREST live, checkout production, MFA, serta seluruh kebijakan database yang benar-benar terpasang belum dibuktikan oleh pengujian ini. Tidak dibuat akun, pesanan, unggahan, atau perubahan data pada production.
- Indeks GitNexus yang tersedia berasal dari folder `Projects` pada 2 Desember, bukan checkout X saat ini; analisis graph/taint tidak dipakai. Temuan didasarkan pada source dan reproduksi VM/PostgreSQL, dengan pemeriksaan browser terpisah.
- Empat temuan pada versi awal telah ditangani; status dan pengujian perbaikannya tercatat di awal laporan. Penerapan SQL lanjutan serta pengujian login/operasi tulis Supabase live tetap di luar verifikasi lokal ini.

**Verdict setelah perbaikan: keempat reproduksi lokal sudah tertangani.** Hasil ini membuktikan skenario yang diuji; bukan jaminan seluruh konfigurasi/layanan production aman.
