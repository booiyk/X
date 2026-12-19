# Cek isi katalog sebelum toko dibuka

Gunakan Node.js 24. Dari direktori repo:

```sh
node scripts/catalog-readiness.cjs --public > isi-katalog-X.csv
node --test tests/catalog-readiness.test.cjs
```

Mode `--public` hanya membaca produk yang tampil, melalui GET ke proyek yang ditunjuk oleh kunci **publik** di `config.js`. Tidak perlu login admin dan tidak membuat perubahan. Bila memakai salinan data yang sudah dimiliki, gunakan `--json data-produk.json` (array produk, setiap baris harus menyertakan `hidden: false` agar masuk laporan). Jangan mengunggah data pelanggan ke sini.

CSV ini **lembar kerja, bukan format impor dashboard**. Isi kolom final yang kosong dengan data produk nyata, lalu cocokkan ID produk dan salin hasilnya lewat editor produk dashboard:

1. **Deskripsi, bahan, perawatan.** Tulis potongan/fit, warna, komposisi, dan instruksi perawatan berdasarkan barang fisik atau spesifikasi pemasok, bukan dari gambar demo. Bila memakai model, cantumkan ukuran yang dikenakan dan ukuran tubuh yang relevan dengan izin.
2. **Panduan ukuran.** Ambil batas ukuran tubuh yang disarankan dari ukuran nyata/supplier, bukan asumsi. Kolom editor memakai format seperti `S=90, M=96` dalam cm (contoh format saja). Untuk kaus/jaket gunakan lingkar dada, celana lingkar pinggang, dan sepatu panjang kaki; gunakan titik sebagai desimal. Jangan menyalin lebar pakaian sebagai lingkar tubuh. Simpan panduan lengkap sebelum promosi.
3. **Foto asli.** Siapkan minimal tampak depan, belakang, dan detail. Angka kandidat foto hanya menghitung URL HTTPS unik yang tidak memakai ekstensi video umum. Angka ini tidak membuktikan format, resolusi, hak pakai, keaslian, atau kecocokan foto dengan barang. Ganti aset demo dan cek galeri serta gambar tautan produk.
4. **Verifikasi di HP.** Buka setiap produk yang akan dijual, periksa foto, bahan, panduan ukuran dan pilihan ukuran (cocokkan dengan stok fisik). Gunakan staging untuk perbaikan dan pengujian sebelum tayang. Jika data asli belum ada, jangan sebut item itu siap jual.

Laporan mengukur kelengkapan yang bisa diperiksa otomatis, bukan kualitas atau keaslian konten.
