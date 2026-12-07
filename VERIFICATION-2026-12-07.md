# Verifikasi ulang X — 7 Desember 2026

## Kesiapan schema live, policy, dan seluruh pesanan admin

Pemeriksaan publik ditambah dua HEAD untuk kolom `revision` tanpa mengambil baris produk/arsip. Probe live menghasilkan **400** pada keduanya, sedangkan kontrol HEAD `id` dengan limit yang sama menghasilkan **200**. GET produk/arsip/Tampilan dan beranda tetap **200**, form login tersedia, **0 exception browser**, dan tidak ada request tulis. Alat pemeriksaan sekarang menolak hasil tidak kompatibel ini; respons publik biasa yang berhasil belum membuktikan editor siap menyimpan. Kolom belum tersedia melalui schema API live; penyebab pemasangan migrasi/cache perlu diperiksa melalui akses Supabase administratif. Tidak ada perubahan database live dilakukan.

Readiness lama juga direproduksi memberi **56 status benar** setelah policy fixture membuka pesanan ke publik atau fungsi admin diganti menjadi selalu benar. Readiness terbaru mempunyai **73 pemeriksaan**: definisi/role/perintah policy publik, policy permisif tambahan yang berlaku bagi role aplikasi, template fungsi admin yang dikenal dengan email khusus, serta role tanpa superuser/BYPASSRLS ikut diperiksa. Definisi kustom yang tidak dikenal ditandai untuk ditinjau dan tidak diubah. Pengujian ini tidak membuktikan adanya kebocoran di situs live.

Daftar admin sebelumnya hanya mengambil satu respons pesanan sehingga baris melewati batas API tidak tersedia dan jumlah pada konfirmasi Hapus semua terlalu kecil. Pembacaan kini memakai seluruh halaman, jumlah pasti, serta urutan `ts DESC`/ID. Halaman gagal, jumlah berubah, halaman kosong sebelum selesai, atau ID berulang menghasilkan alert tanpa data parsial/aksi massal. Respons sesi lama tetap diabaikan.

| Pemeriksaan putaran ini | Hasil aktual |
| --- | --- |
| JavaScript/DOM/backend fixture | **166/166 lulus**: 148 storefront dan 18 draft/keranjang. Delapan regresi baru mencakup 1.001 pesanan dengan batas respons 400, kegagalan halaman, perubahan jumlah, duplikasi, pemulihan, dan pergantian sesi. |
| Chrome native + backend fixture localhost | **13/13 lulus**, termasuk seluruh 1.001 pesanan dapat ditampilkan, jumlah konfirmasi benar, dan kegagalan halaman menutup aksi parsial. |
| Alat pemeriksaan live dengan Chrome/fixture localhost | **3/3 lulus**: HEAD 200 diterima, HEAD 400 ditolak meski GET normal, dan POST/PUT/PATCH/DELETE diblokir sebelum mencapai server sekaligus membuat verifikasi gagal. OPTIONS dijawab lokal. |
| Integrasi PostgreSQL 17.12 | **114/114 lulus**, termasuk 36 regresi/acceptance tambahan untuk readiness dan pemasangan migrasi berulang. Schema lengkap memberi **73 status benar**; file readiness asli pada database kosong memberi **73 status salah** tanpa error. |
| Statis | Sintaks runner/inline JavaScript dan `git diff --check` lulus; build/linter tidak tersedia. |

SHA-256 HTML fixture Chrome: `c86b43441ec55e3694ca21f465bd7c4381fae40f12ae42adfc185e2f3b168d1b`. Pengujian tulis hanya memakai fixture lokal, tanpa project Supabase baru. Runner SQL memakai transaksi ROLLBACK. Suite konkurensi/trigger/media PostgreSQL dari putaran sebelumnya tidak diulang karena fungsi database tidak berubah. Proses serta direktori sementara sendiri dihentikan/dibersihkan setelah verifikasi.

**Yang tersisa di Supabase:** terapkan atau periksa [migrasi revisi editor](migrations/20261207_record_revisions.sql) pada project yang digunakan situs, muat ulang schema API, jalankan [readiness terbaru](migrations/20261207_verify_readiness.sql), lalu ulangi runner live. Migrasi sebelumnya di README tetap berlaku. Tidak ada login, unggah, checkout, atau perubahan data production pada putaran ini; keberhasilan operasi tersebut belum dapat diklaim.

## Keranjang yang dikosongkan dan pergantian video

Dua reproduksi tambahan diperbaiki. Menghapus key `x_cart` lalu menambah produk atau menekan tombol jumlah sebelum event storage diterima sebelumnya dapat mengembalikan barang lama. Mutasi sekarang memakai keranjang kosong jika key sudah hilang, tetap mempertahankan penanda pengurangan pesanan, dan berhenti apabila pembacaan penyimpanan gagal atau datanya rusak.

Retry, observer, dan event video lama sebelumnya dapat memuat elemen yang sudah dilepas, menampilkan video baru sebelum siap, atau menghapus status tampil setelah video pengganti berhasil dimuat. Pergantian video kini membatalkan timer/observer dan menghentikan sumber lama; seluruh callback memeriksa kepemilikan elemen aktif. Video aktif tetap mendapat maksimal tiga percobaan ulang, dan event error berulang selama menunggu memakai satu timer.

| Pemeriksaan putaran ini | Hasil aktual |
| --- | --- |
| JavaScript/DOM/backend fixture | **158/158 lulus**: 140 storefront dan 18 draft/keranjang, termasuk 13 regresi baru. |
| Chrome native + backend fixture localhost | **12/12 lulus**, termasuk event, timer, dan observer video lama setelah sumber diganti atau dikosongkan. Tidak ada exception browser yang tidak tertangani. Operasi media pada skenario ini memakai fixture; decoding berkas video nyata tidak diperiksa. |
| Situs live sebelum perbaikan putaran ini | Commit `f3bdffa` sudah berada di `origin/main`; HTML dan inline JavaScript live cocok dengan source tersebut. Beranda, GET produk/arsip/Tampilan semuanya **200**, form login admin tersedia, **0 exception browser**, **0 request tulis**. |
| Statis | Sintaks JavaScript/runner dan `git diff --check` lulus; build/linter tidak dikonfigurasi. |
| PostgreSQL | Tidak dijalankan ulang karena SQL tidak berubah; hasil **185 pemeriksaan** pada bagian berikut berasal dari putaran sebelumnya. |

SHA-256 HTML fixture Chrome terbaru: `1164311b76626901fb5fd83c6d6b863455fde2ebfd3cf6c354aa15148c3924ae`. Seluruh proses Chrome/server dan profil sementara sendiri dibersihkan. Pemeriksaan source checkout/SQL tidak menemukan temuan tambahan yang terbukti. Perbaikan putaran ini tidak memerlukan migrasi baru; pemasangan migrasi sebelumnya dan operasi admin/checkout Supabase live masih belum diverifikasi.

Bagian berikut mencatat hasil putaran sebelumnya.

## Konflik editor, katalog bertahap, dan pembatalan unggahan

Tiga reproduksi tambahan telah diperbaiki. Editor produk/arsip memakai token UUID `revision` dari database dan melakukan update dengan syarat ID serta revisi masih cocok. Draft lama ditolak tanpa menimpa perubahan terbaru; produk yang dihapus tidak dibuat ulang oleh penyimpanan draft, dan token tetap berbeda jika ID tersebut dipakai kembali. Produk baru memakai insert dan ID UUID. Trigger mengganti revisi pada setiap penulisan, termasuk upsert versi lama; seluruh tab admin perlu dimuat ulang agar melakukan pemeriksaan revisi sebelum menyimpan.

Produk dan arsip kini dimuat per halaman dengan urutan stabil dan jumlah total yang diperiksa. Respons tanpa jumlah lengkap, perubahan total, halaman kosong sebelum selesai, ID berulang, atau kegagalan halaman lanjutan menghasilkan status gagal. Keranjang tidak dihapus otomatis karena produk tidak ditemukan dalam respons; drawer menyediakan tombol Hapus untuk barang tersebut, dan verifikasi checkout dibatasi pada ID yang dipesan.

Unggahan baru dicatat pada draft asal, termasuk unggahan yang telah dikeluarkan dari galeri. Batal/pergantian tab/editor membersihkan hanya unggahan tersebut melalui klaim server. Penyimpanan yang sedang berlangsung ditunggu sebelum pembersihan, foto asli/bersama dilindungi, dan respons cleanup terlambat tidak membuka kembali editor yang sudah diganti oleh aksi berikutnya. Kegagalan cleanup menghasilkan pemberitahuan.

| Pemeriksaan terbaru | Hasil aktual |
| --- | --- |
| JavaScript/DOM/backend fixture | **145/145 lulus**: 135 storefront dan 10 draft/keranjang. Termasuk konflik produk/arsip, insert baru, tab lama, penghapusan record, pagination bertahap/gagal, pembatalan unggahan, dan perpindahan editor saat cleanup tertahan. |
| Chrome native + backend fixture localhost | **11/11 lulus**, termasuk dua editor nyata: harga baru tetap utuh dan draft kedua yang berkonflik tetap ditampilkan. |
| Trigger pesanan PostgreSQL 17.12 | **45/45 lulus**. |
| Integrasi schema/RLS/RPC/migrasi | **78/78 lulus**, termasuk **56 status metadata benar**, token server, draft kedaluwarsa, penggunaan ulang ID, serta migrasi ulang yang mempertahankan admin/data. |
| Konkurensi revisi PostgreSQL | **4/4 lulus**: produk/arsip, masing-masing commit dan rollback. Koneksi kedua terbukti menunggu PID transaksi pertama dan memeriksa kembali revisi sesudah menunggu. |
| Konkurensi pesanan/Tampilan PostgreSQL | **5/5** dan **6/6 lulus**. |
| Pembersihan media PostgreSQL | **47/47 lulus**, termasuk pemeriksaan ulang seluruh kolom produk saat migrasi media diterapkan dua kali. |
| Migrasi revisi standalone | File asli dipasang dua kali pada tabel lama maupun schema commit awal; data, admin kustom, policy/RLS, serta token yang sudah terpasang dipertahankan. Schema belum tersedia dan kolom kustom yang tidak kompatibel ditolak tanpa perubahan parsial. Pemeriksaan kesiapan asli memberi **56 status benar** pada schema lengkap dan **56 status salah** pada database kosong tanpa error. |
| Statis | Sintaks runner dan `git diff --check` lulus; build/linter tidak dikonfigurasi. |

SHA-256 HTML fixture Chrome pada putaran ini: `0a65705dda0a49631890ed6fe90315990e44f36886438559cf1551507324a709`. Tidak ada exception browser yang tidak tertangani. Seluruh proses Chrome/server localhost/PostgreSQL serta direktori sementara yang dibuat untuk pengujian telah dihentikan/dibersihkan.

**Penerapan:** tambahkan [migrasi revisi editor](migrations/20261207_record_revisions.sql) pada urutan di README, jalankan pemeriksaan kesiapan terbaru, lalu muat ulang semua tab admin. Frontend menolak penyimpanan tanpa revisi/migrasi yang sesuai. Migrasi tidak dijalankan pada Supabase live; login dan operasi tulis live belum diverifikasi. Seluruh pengujian tulis memakai fixture lokal, tanpa membuat project Supabase baru. Unggahan dapat tetap tersimpan jika sesi berakhir, tab ditutup, atau klaim/penghapusan gagal; hasil tersebut tidak dihitung sebagai pembersihan berhasil.

## Riwayat: penyelesaian pembersihan media dan kesiapan migrasi

Pembersihan media sekarang meminta klaim dari `admin_claim_media_cleanup` sebelum memanggil Storage. Pemeriksaan referensi dan penulisan produk/arsip/Tampilan memakai kunci transaksi yang sama. Klaim permanen mencegah editor lama mengembalikan URL atau Storage memakai kembali nama yang sudah dijadwalkan untuk dihapus. Referensi produk tersembunyi, seluruh array foto arsip, konfigurasi bersarang, alias signed/render/percent/protocol-relative, serta tiga media bawaan ikut diperiksa. Frontend memakai nama unggahan UUID dan memerlukan konfirmasi setiap nama yang dihapus; kegagalan RPC/Storage menghasilkan pemberitahuan. Penghapusan produk dan penggantian hero/video tetap disimpan dahulu sebelum file sebelumnya dibersihkan.

Ditambahkan [migrasi media](migrations/20261207_safe_media_cleanup.sql), [migrasi khusus batas pesanan](migrations/20261207_order_rate_lock.sql), dan [pemeriksaan kesiapan read-only](migrations/20261207_verify_readiness.sql). Migrasi khusus mempertahankan data serta fungsi/email admin kustom; tidak perlu menjalankan ulang schema penuh dengan email bawaan. Instruksi berurutan tersedia di awal README. Tidak dibuat project Supabase baru.

| Pemeriksaan terbaru | Hasil aktual |
| --- | --- |
| JavaScript/DOM/backend fixture | **115/115 lulus**, termasuk klaim tidak lengkap/tidak valid, pergantian sesi, retry Storage, batch 100 path, urutan hapus produk sebelum file, serta penggantian hero/video dengan perlindungan file bersama. |
| Chrome native + backend fixture localhost | **10/10 lulus**, termasuk pembersihan media, dropdown desktop/mobile, keranjang/checkout antartab, dan Tampilan lintas profil. Tidak ada exception browser yang tidak tertangani. |
| Trigger pesanan PostgreSQL 17.12 | **45/45 lulus**. |
| Integrasi schema/RLS/RPC/migrasi | **62/62 lulus**; mencakup 49 status metadata benar, guard pesanan lama terdeteksi, dan pemasangan ulang migrasi tanpa mengganti admin/data/hak fungsi. |
| Konkurensi pesanan PostgreSQL | **5/5 lulus**. |
| Konkurensi Tampilan PostgreSQL | **6/6 lulus**. |
| Pembersihan media PostgreSQL | **47/47 lulus**, termasuk **8 interleaving dua koneksi** dengan penghalang kunci/PID nyata. Policy restrictive menolak penghapusan tanpa klaim, pemakaian ulang nama, dan bypass melalui policy permisif tambahan. |
| Kesiapan/migrasi standalone | **5 pemeriksaan tambahan lulus**: query asli menghasilkan 49 status benar pada fixture lengkap dan 49 status salah pada database kosong tanpa error; kedua migrasi baru menolak schema yang belum tersedia tanpa meninggalkan tabel; ketiga file migrasi dipasang dua kali pada schema commit awal dan mempertahankan admin kustom, produk, Tampilan, serta metadata Storage, dengan 49 status benar. |
| Situs live, pembacaan publik | Beranda **200**, GET produk/arsip/Tampilan masing-masing **200**, form login admin tersedia, **0 exception browser**, **0 request tulis**. Preflight dijawab lokal di browser. |
| Statis | Sintaks runner dan `git diff --check` diperiksa; project tidak menyediakan build/linter. |

SHA-256 HTML fixture Chrome: `754349182b0b2ade2e58ec4901aa86922b257f5c05abddd3d32fa6f1125ca855`. Saat pemeriksaan publik sebelum commit, HTML live masih cocok dengan commit awal `ee5660a3df3fb3cde95b356a47884d7bf60a5341`. Setelah push `755b0af`, HTML dan inline JavaScript live cocok dengan source terbaru (SHA-256 HTML `25828fa574b055130d8244e7b20f70c86525549efb9bf1eea1ba65a56d45554d`); status GET dan form login tetap normal. Pembersihan profil runner diperbaiki dengan retry bawaan filesystem setelah muncul `ENOTEMPTY` saat Chrome selesai menutup. Seluruh proses Chrome/server localhost/PostgreSQL yang dimulai untuk putaran ini sudah dihentikan dan direktori sementara sendiri dibersihkan.

**Batas verifikasi:** pengujian tulis memakai fixture PostgreSQL dan backend localhost. Tidak ada migrasi, login admin, unggahan, checkout, atau penghapusan media yang dijalankan pada Supabase production; tidak tersedia koneksi administratif untuk membuktikan pemasangan migrasi live. Pengujian SQL memeriksa metadata/RLS Storage, bukan penghapusan byte melalui layanan Storage live. File yatim lama tidak disapu otomatis. URL ambigu dan path folder yang tidak didukung dipertahankan/ditolak secara konservatif; draft yang memakai nama yang sudah diklaim perlu mengunggah ulang. Protokol transaksi diuji pada isolasi READ COMMITTED yang digunakan PostgREST secara default.

Bagian di bawah merupakan riwayat putaran sebelumnya; angka dan batasnya berlaku pada versi saat itu.

## Riwayat: perbaikan keranjang antartab dan perlindungan media

Keranjang kini membaca event `storage` untuk perubahan `x_cart` atau pengosongan penyimpanan. Badge, drawer yang sudah terbuka, dan ringkasan checkout diperbarui tanpa memuat ulang halaman; membuka drawer juga membaca ulang penyimpanan bila event terlewat. Isian, fokus, dan posisi kursor checkout dipertahankan. Sinkronisasi tidak menulis ulang nilai keranjang atau penanda pengurangan pesanan, mengabaikan key lain/sessionStorage, dan mempertahankan tampilan lama jika pembacaan gagal atau JSON rusak.

Checkout membandingkan keranjang terbaru dengan salinan item saat submit, sebelum pengiriman dimulai. Perubahan jumlah atau penghapusan keranjang selama menunggu kunci meminta pemeriksaan ulang tanpa mengirim RPC, termasuk ketika key sudah hilang sebelum submit dan event belum diterima. Pesan penolakan tetap terlihat ketika keranjang kosong. Pesanan yang sudah tertunda mempertahankan UUID/rincian asal; tambahan belanja selama verifikasi/pengiriman tetap berada di keranjang setelah sukses.

Reproduksi media membuktikan bahwa editor kedua dapat menyimpan kembali URL foto setelah pemeriksaan referensi editor pertama dimulai. Penghapusan file berdasarkan hasil lama dapat merusak gambar produk aktif. Frontend terbaru mempertahankan seluruh file media lama dan memberi pemberitahuan ketika calon file tak terpakai ditemukan; hapus produk/arsip, simpan foto, unggah, dan reset Tampilan tetap berfungsi. Ini memakai ruang Storage tambahan. Penghapusan otomatis yang aman memerlukan penjagaan referensi di server; tab frontend lama harus dimuat ulang, dan penghapusan langsung melalui Storage oleh admin tetap mengikuti policy SQL yang ada.

| Pemeriksaan putaran ini | Hasil |
| --- | --- |
| JavaScript/DOM/backend fixture | **100/100 lulus**, termasuk event terlambat, kegagalan penyimpanan, pesanan tertunda, serta pemulihan URL foto oleh editor independen selama hasil pemeriksaan lama tertahan. |
| Chrome native + backend fixture localhost | **9/9 lulus**; dua tab nyata memeriksa drawer/badge, draft/fokus/kursor checkout, penanda pesanan, serta perubahan jumlah/penghapusan selama menunggu kunci. Seluruh skenario header, Tampilan, dan checkout sebelumnya juga lulus. |
| Statis | Sintaks JavaScript/runner dan `git diff --check` lulus; build/linter tidak dikonfigurasi. |
| PostgreSQL | Tidak dijalankan ulang karena SQL tidak berubah; hasil database di bagian berikut berasal dari putaran sebelumnya. |

SHA-256 HTML fixture Chrome: `bd2d860c2ee1649943d82510eeb15e1bb4dcf6d6b2a889142e471d295d70d2ca`. Tidak ditemukan exception browser yang tidak tertangani. Permintaan browser eksternal diblokir; proses Chrome/server serta profil sementara sendiri sudah dibersihkan. Tidak ada perubahan database atau pengujian tulis Supabase production. Perbaikan ini tidak memerlukan migrasi baru; kebutuhan migrasi Tampilan dari putaran sebelumnya tetap berlaku.

## Perbaikan dropdown header

Dropdown desktop sebelumnya tetap terbuka setelah kategori dipilih karena `:hover` dan `:focus-within` masih aktif. Status penutupan sekarang mengalahkan kedua pemicu tersebut; dropdown dapat dibuka kembali lewat pointer, fokus dari luar, Enter, atau panah bawah. Fokus kembali ke pemicu saat pilihan selesai atau Escape ditekan, dan pemilihan kategori yang sama juga menutup menu tanpa bergantung pada `hashchange`.

Verifikasi terbaru: **85/85 tes JavaScript dan 7/7 skenario Chrome lulus**. Pengujian baru mencakup mouse desktop, kategori sama, keyboard, Escape, perpindahan menu, serta sentuhan mobile pada viewport 390 × 844; header terlihat setelah panel ditutup dan tidak ditemukan overflow horizontal mobile. Sintaks runner dan `git diff --check` lulus; build/linter tidak dikonfigurasi. SQL tidak berubah dan pemeriksaan PostgreSQL di bawah merupakan hasil putaran sebelumnya. Semua pengujian browser memakai fixture localhost; proses dan profil sementara sendiri telah dibersihkan.

## Pembaruan Tampilan lintas perangkat

Celah yang tersisa setelah `b6358fe` telah diperbaiki pada source dan SQL lokal. `admin_set_site(p_key,p_value)` memeriksa hak admin, mengunci baris konfigurasi di database, lalu mengubah satu slot. Konfigurasi pertama juga dilindungi dari insert bersamaan. Slot yang diterima adalah `heroM`, `heroW`, `video`, dan `videoM`; nilai harus URL HTTPS, sedangkan `null` mengembalikan slot ke bawaan. Fungsi mengembalikan konfigurasi baru dan referensi slot sebelumnya untuk pembersihan media.

Frontend kini memanggil RPC tersebut. Policy tulis langsung Tampilan dihapus agar client versi lama tidak dapat menimpa hasil transaksi dengan seluruh salinan konfigurasi lama; pembacaan publik tetap tersedia. Respons dari identitas admin yang sudah berganti diabaikan. RPC yang belum terpasang menghasilkan pesan penerapan migrasi, dan konfirmasi tidak lengkap ditolak tanpa mencoba cara simpan lama.

Reproduksi VM dengan dua client yang tidak berbagi Web Locks menghasilkan hanya `heroW` pada source `b6358fe`, sedangkan source baru mempertahankan `heroM` dan `heroW`. Uji database memakai dua koneksi PostgreSQL nyata dan memastikan koneksi kedua benar-benar menunggu PID transaksi pertama sebelum kunci dilepas.

| Pemeriksaan terbaru | Hasil |
| --- | --- |
| JavaScript/DOM/backend fixture | **85/85 lulus**, termasuk kegagalan RPC, respons sesi lama, konfirmasi tidak lengkap, reset, serta client independen. |
| Trigger pesanan PostgreSQL 17.12 | **45/45 lulus**. |
| Integrasi schema/RLS/RPC/migrasi | **53/53 lulus**; schema dan migrasi dipasang ulang, definisi admin dengan email khusus dipertahankan, serta upsert client lama ditolak. |
| Konkurensi pesanan PostgreSQL | **5/5 lulus**. |
| Konkurensi Tampilan PostgreSQL | **6/6 lulus**: konfigurasi pertama, merge slot berbeda, reset, slot sama, rollback baris lama, dan rollback insert pertama. |
| Chrome native + backend fixture localhost | **5/5 lulus**, termasuk dua profil browser terisolasi dengan respons Tampilan tidak berurutan; tidak ada exception browser yang tidak tertangani. |
| Migrasi standalone | **2 pemeriksaan tambahan lulus**: file asli dijalankan dua kali melalui transaksi sendiri di atas schema `b6358fe` tanpa mengubah data/definisi admin; schema awal yang belum tersedia ditolak sebelum perubahan. |
| Statis | Sintaks runner dan `git diff --check` lulus; build/linter tidak dikonfigurasi. |

SHA-256 HTML fixture Chrome terbaru: `5f048ecd98054d178511ded6acc851561f1559564bdec0a0c3a5a0ea236af884`. Semua pengujian menggunakan fixture dan database test terpisah; PostgreSQL hanya memakai socket lokal. Proses Chrome/server/PostgreSQL sendiri telah dihentikan dan direktori sementara sendiri dibersihkan.

**Penerapan yang masih diperlukan:** jalankan [migrasi khusus Tampilan](migrations/20261207_atomic_site_config.sql) pada Supabase setelah verifikasi development/test, lalu muat ulang dashboard. Migrasi ini tidak mengubah fungsi `is_admin()` atau data konfigurasi, sehingga tidak memerlukan penggantian email admin seperti pemasangan schema penuh. Instalasi baru memakai `supabase.sql`. Database production belum diubah; login/unggah/checkout Supabase live belum diuji. Hingga migrasi diterapkan, frontend baru menolak penyimpanan Tampilan dengan pesan pembaruan SQL.

## Perbaikan tiga temuan tambahan

Pemeriksaan setelah commit `9f5d5fb` membuktikan tiga bug tambahan. Bagian ini mencatat perbaikan dan pengujian pada commit `b6358fe`, sebelum pembaruan lintas perangkat di atas:

| Temuan | Perbaikan dan bukti |
| --- | --- |
| Konfirmasi pesanan lama dianggap keberhasilan checkout baru pada tab yang sudah terbuka | Receipt dibandingkan dengan keadaan saat submit dan fingerprint SHA-256 rincian item, harga, pengiriman, serta informasi checkout. Receipt menyimpan UUID, nomor, dan fingerprint; tidak menambah salinan alamat/kontak. Checkout baru mengirim request baru, sedangkan checkout sama yang sedang antre tetap memakai satu pesanan. Perbedaan rincian pada pesanan tertunda ditampilkan untuk ditinjau sebelum retry. |
| Tambahan barang/jumlah dari tab lain hilang ketika checkout pertama selesai | Semua mutasi memakai kunci `x_cart` dan membaca penyimpanan terbaru; render tidak menulis state lama. Pengurangan barang beserta penanda UUID disimpan dalam satu nilai, sehingga retry setelah kegagalan tulis/penghapusan pending tidak mengurangi dua kali. Array keranjang versi lama tetap dapat dibaca. |
| Dua unggahan Tampilan menimpa slot masing-masing | Penyimpanan memakai kunci `x_site_config`, membaca konfigurasi terbaru di dalam kunci, lalu mengubah satu key. Reset juga mempertahankan slot lain dan memakai referensi media terbaru. Kegagalan baca/tulis tidak mengunci operasi berikutnya; pergantian identitas membatalkan operasi yang mengantre. |

**Hasil pada `b6358fe`: 81/81 tes JavaScript dan 5/5 skenario Chrome nyata lulus.** Lima reproduksi utama dijalankan terhadap source `9f5d5fb` melalui salinan sementara dan semuanya gagal sebagaimana diharapkan; pada source perbaikan seluruh tes lulus. Skenario Chrome menggunakan dua tab yang sudah terbuka, respons checkout tertahan, penambahan barang/jumlah, dua unggahan file bersamaan, satu unggahan ditolak, serta deduplikasi checkout. Tidak ditemukan exception browser yang tidak tertangani. Runner tersimpan di `tests/browser-concurrency.cjs` dan memakai fixture localhost tanpa mengakses kredensial atau layanan production. SHA-256 HTML fixture pada verifikasi: `49fed435e075d948a6d106fdb0ee173125b2c71944a238da036989edef00c0e7`.

Pemeriksaan sintaks kedua runner dan `git diff --check` lulus. Project tidak memiliki build/linter. SQL tidak diubah dalam perbaikan ini; pengujian PostgreSQL yang dicatat di bagian berikut merupakan hasil putaran sebelumnya dan tidak dijalankan ulang. Semua proses/profil browser dan fixture sementara yang dibuat untuk pengujian telah dihentikan/dibersihkan.

**Batas pada `b6358fe`:** Web Locks hanya mengoordinasikan tab pada origin dan profil browser yang sama. Keterbatasan Tampilan lintas perangkat ini ditangani oleh RPC/migrasi di bagian terbaru di atas. Login admin, unggahan, serta checkout pada Supabase production tidak diuji atau diubah dalam putaran tersebut. Catatan kebutuhan penerapan SQL pada putaran sebelumnya tetap berlaku.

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
