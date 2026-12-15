# Keputusan Kebijakan Akuntansi Ammari

Untuk: Ibu (akuntan Ammari)
Dari: tim aplikasi Ammari

**Status: semua keputusan sudah DIPUTUSKAN** (1 sampai 31). Keputusan 1 sampai 25 diputuskan oleh pemilik dan
akuntan pada 26 November 2026. Pada **29 November 2026** pemilik mengubah Keputusan 22, menambah
Keputusan 23, memberi catatan pada Keputusan 17 dan 20, dan menetapkan Keputusan 26 dan 27. Semua
perubahan 29 November bersifat **final** dari pemilik; tidak ada persetujuan terpisah dari akuntan. Pada
**3 Desember 2026** pemilik menetapkan Keputusan 29 (tombol "Ubah" untuk jurnal manual dan lampiran),
mengubah Keputusan 27 karenanya, dan menetapkan Keputusan 28 (pencairan Midtrans dari email). Keputusan 28
mengganti waktu pencatatan biaya Midtrans pada Keputusan 8 sampai fitur biaya A aktif. Pada
**9 Desember 2026** pemilik menetapkan Keputusan 30 (HPP batch produksi dihitung dari jumlah yang
benar-benar diterima), yang menggantikan sebagian Keputusan 15 untuk batch produksi. Pada
**15 Desember 2026** pemilik menetapkan Keputusan 31 (barang jadi cacat boleh dijual, hanya lewat
pesanan manual), yang mengubah bagian lelang pada Keputusan 7.
Rincian teknisnya ada di [books-from-october.md](books-from-october.md) (tanda "Q-n" di bawah
menunjuk ke pertanyaan di §14 dokumen itu).

Sejak 29 November 2026 akun 1-1201 bernama **Bank Ammari** (sebelumnya *Bank utama*). Teks
Keputusan 1 sampai 25 yang menyebut *Bank utama* menunjuk akun yang sama.

Aplikasi Ammari akan dilengkapi pembukuan berpasangan (debit–kredit) sesuai **SAK EMKM**,
**basis akrual**, dalam **rupiah**, dengan periode **bulanan waktu Jakarta**. Jurnal dibuat
otomatis dari data yang sudah dicatat di aplikasi (pesanan, pembayaran, pembelian, produksi,
stok, biaya). Jurnal manual hanya untuk hal yang tidak dicatat aplikasi (modal, prive, aset
tetap, top-up Biteship, pencairan saldo, dan sejenisnya).

Setiap keputusan di bawah ditulis sebagai **aturan** yang berlaku, ditambah satu baris tentang
pilihan yang **tidak dipilih**. Jika suatu saat aturan diubah, perubahan hanya berlaku ke depan;
bulan yang sudah ditutup tidak diubah.

Catatan umum:
- Jurnal **tidak pernah diedit atau dihapus**. Kesalahan dibetulkan dengan jurnal pembalik, lalu
  jurnal yang benar. Tombol "Ubah" pada jurnal manual (Keputusan 29) melakukan persis itu secara
  otomatis; tidak ada jurnal yang ditimpa.
- Bulan yang sudah **ditutup** dikunci. Koreksi yang datang belakangan masuk ke bulan pertama yang
  masih terbuka (Keputusan 23).
- Daftar akun (bagan akun) bisa Ibu ubah sendiri: tambah sub-akun, ganti nama, nonaktifkan.
  Akun yang sudah pernah dipakai tidak bisa dihapus. Akun yang dipakai jurnal otomatis bisa
  diganti namanya dan diberi sub-akun, tetapi tidak bisa dinonaktifkan.
- Dua keputusan memerlukan **fitur kecil** di aplikasi: tanggal kirim asli pesanan marketplace
  (Keputusan 2) dan pilihan cara bayar serta rekening untuk pesanan manual (Keputusan 3).

---

## A. Penjualan

### 1. Kapan penjualan diakui — DIPUTUSKAN

**Aturan:** penjualan dan HPP diakui **saat barang diserahkan ke kurir (dikirim)**. Uang yang
diterima sebelum barang dikirim adalah *Uang muka pelanggan* (kewajiban), belum pendapatan.

- **Website:**
  - saat pembeli membayar: Dr *Piutang Midtrans* / Cr *Uang muka pelanggan*;
  - saat dikirim: Dr *Uang muka pelanggan* / Cr *Penjualan*;
  - saat Midtrans mencairkan dana: Dr *Bank* + Dr *Biaya payment gateway* / Cr *Piutang Midtrans*.
    Bagian biaya payment gateway dicatat pada tanggal pembayaran (lihat Keputusan 8), sehingga saat
    pencairan yang tercatat tinggal uang bersih yang masuk ke bank.
- **Shopee/TikTok:**
  - saat dikirim: Dr *Saldo Penjual* (bersih) + Dr *Beban biaya marketplace* / Cr *Penjualan* (bruto);
  - saat dana ditarik ke bank: Dr *Bank* / Cr *Saldo Penjual*.
- **Semua saluran:** saat dikirim, Dr *HPP* / Cr *Persediaan barang jadi*. (Barang yang sudah
  dibayar tetapi belum dikirim tetap tercatat sebagai persediaan, pada sub-akun *Barang terjual
  belum dikirim*.)

**Tidak dipilih:** pengakuan saat pembeli membayar, atau saat pesanan "Selesai".

### 2. Tanggal pesanan Shopee/TikTok hasil impor — DIPUTUSKAN

**Aturan:** pesanan marketplace diakui pada **tanggal kirim dan tanggal selesai yang sebenarnya,
diambil dari file ekspor** Shopee/TikTok. Aplikasi akan menyimpan kedua tanggal itu saat file
diunggah (fitur kecil). Jika suatu pesanan belum punya tanggal kirim di file, pesanan itu belum
dibukukan dan muncul di daftar "perlu dicek" sampai file terbaru diunggah. Tidak ada aturan batas
unggah tanggal 3.

**Tidak dipilih:** memakai tanggal unggah dengan aturan "unggah paling lambat tanggal 3", atau
memakai tanggal pesan.

### 3. Uang dari pesanan manual (WhatsApp, Instagram, offline) — DIPUTUSKAN

**Aturan:** saat mencatat pesanan manual, staf **memilih cara bayar dan rekening tujuan** untuk
setiap pesanan (fitur kecil). Uang langsung dicatat masuk ke rekening itu sebagai *Uang muka
pelanggan*, lalu menjadi penjualan saat barang dikirim. Pilihan rekening untuk sementara hanya
**Kas tunai** dan **Bank utama** (Keputusan 17). Tidak ada penjualan kredit.

**Tidak dipilih:** akun penampung yang Ibu pindahkan ke kas/bank setiap akhir bulan, atau
menganggap semua uang masuk ke Bank utama.

### 4. Voucher — DIPUTUSKAN

**Aturan:** voucher (voucher kartu terima kasih dan voucher toko yang ditanggung penjual di
marketplace) dicatat sebagai **Potongan penjualan** (mengurangi penjualan) saat dipakai. Tidak ada
jurnal saat voucher dibagikan.

**Tidak dipilih:** voucher sebagai beban promosi.

### 5. Biaya marketplace — DIPUTUSKAN

**Aturan:** komisi, biaya admin, biaya layanan, komisi afiliasi, dan subsidi ongkir penjual
dicatat sebagai **beban penjualan pada tanggal penjualannya**. Jika nilainya berubah saat file
diunggah ulang, selisihnya dicatat di **bulan pertama yang masih terbuka**.

**Tidak dipilih:** biaya sebagai pengurang penjualan, atau dicatat saat dana dicairkan.

### 6. Ongkos kirim pembeli dan subsidi ongkir — DIPUTUSKAN

**Aturan:** ongkir yang dibayar pembeli dicatat sebagai **Titipan ongkir pembeli** (kewajiban,
bukan pendapatan) dan dipakai membayar kurir. Subsidi ongkir website dan subsidi ongkir penjual di
marketplace dicatat sebagai **beban penjualan**.

**Tidak dipilih:** ongkir pembeli sebagai pendapatan ongkos kirim.

### 7. Retur, barang cacat, dan pemakaian pribadi — DIPUTUSKAN

**Aturan:**
- **Retur setelah barang dikirim:** penjualan dibalik melalui *Retur penjualan*; HPP dibalik dan
  barang kembali ke persediaan dengan harga pokok semula. Ongkir yang ikut dikembalikan ke pembeli
  menjadi *Beban ongkos kirim* (kurir sudah dibayar).
- **Barang cacat yang dihibahkan atau dibuang:** *Beban barang cacat dilepas* sebesar nilai
  persediaannya. Akun ini termasuk **beban usaha, bukan HPP** (kelompok *Beban persediaan*,
  bersama *Selisih persediaan* dan *Kerusakan & kehilangan persediaan*; sejalan dengan Keputusan 16).
- **Barang cacat yang dilelang:** nilai persediaannya menjadi *Beban barang cacat dilepas*, dan
  uang hasil lelang dicatat sebagai *Pendapatan lain-lain*.
- **Barang dipakai pribadi:** *Prive* sebesar harga pokoknya.

**Tidak dipilih:** hasil lelang sebagai pengurang beban barang cacat; barang cacat dilepas sebagai
bagian dari HPP.

**Diubah oleh Keputusan 31 (15 Desember 2026):** pelepasan baru tidak lagi bisa berupa lelang; barang jadi
cacat dijual lewat pesanan manual. Lelang yang sudah tercatat tetap dibukukan seperti di atas dan tetap
bisa dibatalkan.

---

## B. Pembayaran online, kurir, dan saldo platform

### 8. Biaya Midtrans (MDR) — DIPUTUSKAN

**Aturan:** biaya Midtrans dicatat sebagai *Biaya payment gateway* **pada tanggal pembeli
membayar**. Mula-mula berupa **perkiraan** dari tarif per metode bayar (persen + biaya tetap +
PPN, dihitung dari total yang dibayar pembeli **termasuk ongkir**), lalu **diganti dengan biaya
sebenarnya** saat laporan Midtrans diunggah. Jika bulan pembayaran sudah ditutup, selisihnya masuk
bulan pertama yang masih terbuka. Saat menutup bulan, aplikasi **memperingatkan** jika masih ada
biaya berupa perkiraan. Saat ada pengembalian dana, biaya Midtrans **tidak** ikut dikembalikan
(tetap menjadi beban).

**Tidak dipilih:** mencatat biaya Midtrans baru saat dana dicairkan.

### 9. Pengembalian dana (refund) yang dicatat manual — DIPUTUSKAN

**Aturan:** refund yang dicatat staf dianggap **ditransfer dari Bank utama**. Jika ternyata
dikembalikan lewat dashboard Midtrans, Ibu membuat jurnal koreksi.

**Tidak dipilih:** menganggap semua refund lewat Midtrans.

### 10. Saldo Biteship — DIPUTUSKAN

**Aturan:**
- Top-up dicatat sebagai aset **Saldo Biteship** dengan jurnal manual dari mutasi bank
  (Dr *Saldo Biteship* / Cr *Bank utama*).
- Setiap pemesanan kurir mengurangi Saldo Biteship: bagian yang dibayar pembeli menutup *Titipan
  ongkir pembeli*, subsidi website menjadi beban *Subsidi ongkir website*, dan selisih antara tarif
  sebenarnya dan tarif saat checkout menjadi *Beban ongkos kirim*.
- Pemesanan kurir yang dibatalkan mengembalikan saldo.
- Langganan bulanan (paket Grow) dicatat sebagai *Beban langganan aplikasi*.
- Saldo awal diambil dari dashboard Biteship pada tanggal mulai pembukuan. Setiap akhir bulan saldo
  di pembukuan dicocokkan dengan dashboard; selisihnya dibetulkan dengan jurnal manual.

**Tidak dipilih:** top-up langsung sebagai beban ongkir.

### 11. Saldo Penjual Shopee/TikTok dan pencairannya — DIPUTUSKAN

**Aturan:** hasil penjualan marketplace (setelah biaya) dicatat di akun **Saldo Penjual Shopee**
atau **Saldo Penjual TikTok**. Penarikan ke bank dicatat dengan **jurnal manual** untuk sementara
(nanti otomatis setelah fitur impor laporan penghasilan ada). Biaya yang dibayar dari saldo
marketplace tanpa keterangan marketplace mana masuk akun penampung **Saldo marketplace belum
dipilah**, yang Ibu pindahkan setiap bulan.

**Tidak dipilih:** menganggap penjualan marketplace langsung masuk bank.

---

## C. Persediaan, produksi, dan pembelian

### 12. Metode penilaian persediaan dan HPP — DIPUTUSKAN

**Aturan:** **rata-rata bergerak**, seperti yang sudah dipakai aplikasi: per ukuran dan warna
untuk barang jadi, per warna untuk kain, per jenis untuk aksesoris. HPP setiap pesanan dikunci saat
barang keluar dari stok.

**Tidak dipilih:** FIFO.

### 13. Kapan utang ke pemasok diakui — DIPUTUSKAN

**Aturan:** utang diakui **saat barang diterima**, sebesar nilai barang yang diterima (termasuk
barang yang ditolak karena cacat). Pembayaran sebelum barang datang (DP) dicatat sebagai **Uang
muka pembelian** dan otomatis dipakai menutup utang saat barang datang. Jika pembelian ditutup dan
pembayaran lebih besar dari nilai barang, kelebihannya menjadi **Piutang klaim pemasok**.

**Tidak dipilih:** utang diakui saat pembelian dicatat (saat pesan).

### 14. Ongkir pembelian bahan yang dicatat terpisah — DIPUTUSKAN

**Aturan:** biaya "Ongkir bahan" yang dicatat terpisah tetap menjadi **beban**. Ongkir yang sudah
termasuk dalam total pembelian tetap menjadi bagian harga bahan. **Pembelian kain dan aksesoris
selalu masuk persediaan, tidak pernah menjadi beban**; pembayaran ke pemasok hanya melunasi utang
atau menjadi uang muka.

**Tidak dipilih:** menambahkan ongkir bahan ke harga pokok persediaan.

### 15. Sisa biaya produksi — DIPUTUSKAN

**Aturan (sepenuhnya otomatis, tanpa langkah manual):** selama dijahit, biaya produksi dicatat
sebagai *Barang dalam proses*.
- **Batch yang ditutup lebih awal** (tidak semua potong jadi): seluruh sisa *Barang dalam proses*
  batch itu otomatis dicatat ke **Kerusakan & kehilangan persediaan** (beban usaha, Keputusan 16).
- **Batch yang selesai normal:** sisa kecil akibat pembulatan harga pokok per potong otomatis
  dicatat ke **HPP (Selisih biaya produksi)**.

Contoh nyata: Haura beige L, dipesan 12 potong, hanya 6 jadi karena salah potong. Biaya 6 potong
yang tidak jadi masuk *Kerusakan & kehilangan persediaan* saat batch ditutup.

**Diganti sebagian oleh Keputusan 30 (9 Desember 2026):** untuk batch yang masih berjalan pada 9
Desember 2026 dan semua batch sesudahnya, kekurangan potong **tidak lagi** menjadi kerugian; seluruh
biaya batch dibagi ke potong yang benar-benar diterima. Aturan di atas tetap berlaku untuk batch yang
sudah selesai atau ditutup sebelum tanggal itu.

**Tidak dipilih:** semua sisa masuk HPP, dengan pemindahan manual oleh Ibu untuk batch yang rusak.

### 16. Selisih stok opname, barang rusak, dan barang hilang — DIPUTUSKAN

**Aturan:** selisih hitung stok dicatat ke **Selisih persediaan**; barang rusak atau hilang ke
**Kerusakan & kehilangan persediaan**. Keduanya **beban usaha, bukan HPP**, sebesar nilai
rata-rata saat itu. Laba kotor hanya berisi HPP barang yang terjual (dan selisih pembulatan
produksi).

**Tidak dipilih:** mencatat keduanya sebagai bagian dari HPP.

---

## D. Kas, bank, aset tetap

### 17. Rekening kas dan bank — DIPUTUSKAN

**Aturan:** Ammari memakai **satu rekening bank**. Pembayaran "Tunai" masuk **Kas tunai**,
"Transfer" masuk **Bank utama**. Daftar rekening yang bisa dipilih (juga untuk pesanan manual,
Keputusan 3) untuk sementara hanya Kas tunai dan Bank utama. Jika kelak ada rekening kedua, Ibu
menambahkannya sebagai sub-akun.

**Tidak dipilih:** staf memilih rekening setiap kali mencatat biaya atau pembayaran pemasok.

**Catatan (29 November 2026):** aturan ini **sebagian diganti Keputusan 26**: setiap kali mencatat
uang keluar, staf memilih **sumber dana** dari tiga pilihan tetap, bukan rekening bebas. Cara bayar
("Tunai", "Transfer", "Kartu") tidak lagi menentukan akun kas pada biaya, pembayaran pemasok, dan
pembayaran produksi.

**Kebijakan rekening usaha (Q-12, final):** satu rekening usaha, **Bank Ammari** (akun 1-1201),
dibuka **9 Oktober 2026**, atas nama **Muhammad Tangguh Riyadi**, suami pemilik. Wajib pajaknya
**Ajeng**. Rekening ini dipakai **khusus untuk usaha**. Tidak ada uang yang bisa dicatat keluar dari
atau masuk ke rekening ini untuk tanggal sebelum 9 Oktober 2026.

### 18. Pembayaran dengan "Kartu" — DIPUTUSKAN

**Aturan:** "Kartu" berarti **kartu debit** dan langsung mengurangi **Bank utama**.

**Tidak dipilih:** kartu kredit (Utang kartu kredit). Catatan: jika kelak Ammari memakai kartu
kredit, aplikasi akan menambah pilihan "Kartu kredit" dengan akun *Utang kartu kredit*.

### 19. Penyusutan aset tetap — DIPUTUSKAN

**Aturan:** **garis lurus, mulai bulan perolehan**, umur mengikuti kelompok pajak (Kelompok 1 =
4 tahun, Kelompok 2 = 8 tahun), **nilai sisa 0**, batas kapitalisasi **Rp1.000.000** (pembelian di
bawahnya langsung menjadi beban).

**Tidak dipilih:** umur ekonomis per aset, atau mulai menyusut bulan berikutnya.

---

## E. Pajak

### 20. PPh final 0,5% — DIPUTUSKAN

**Aturan:** PPh final dicatat **setiap bulan**: Dr *Beban PPh final* / Cr *Utang PPh final*.
Pembayaran pajak mengurangi *Utang PPh final* (bukan beban kedua kali).

- **Wajib pajak:** istri pemilik sebagai orang pribadi (NPWP terdaftar tahun 2020).
- **Bebas pajak:** omzet Rp500 juta pertama setiap tahun pajak.
- **Dasar pengenaan:** penjualan setelah voucher, **tanpa ongkir**; penjualan marketplace
  **bruto sebelum biaya marketplace**; dikurangi retur.
- **Tarif, batas bebas pajak, dan tanggal akhir berlakunya tarif** disimpan sebagai
  **pengaturan** yang bisa Ibu ubah, bukan angka tetap. Menurut PP 55/2022 semula, tarif ini
  berakhir pada tahun pajak 2026 untuk NPWP 2020. Pemerintah sudah mengumumkan perpanjangan (sampai
  2029, atau mungkin tanpa batas) melalui revisi PP 55; **Ibu akan memastikan** ketentuannya dan
  mengisi tanggal akhir yang baru. Setelah tanggal akhir, aplikasi berhenti mengusulkan PPh final
  bulanan dan menampilkan peringatan.

**Tidak dipilih:** mencatat PPh final sebagai beban hanya saat disetor.

**Catatan (29 November 2026, Q-4):** batas omzet Rp500 juta dihitung **per tahun pajak mulai
1 Januari**. Januari sampai September 2026 tidak ada omzet, jadi hitungan 2026 hanya berisi omzet
Oktober sampai Desember. **2026 adalah tahun buku pertama yang pendek** (Oktober sampai Desember,
Keputusan 22). Pengaturan pajak yang berlaku sejak 1 Oktober 2026 sama isinya dengan pengaturan
awal.

### 21. PPN — DIPUTUSKAN

**Aturan:** Ammari **belum PKP**; tidak ada akun PPN. PPN yang ikut dibayar (misalnya atas biaya
Midtrans atau marketplace) menjadi bagian biaya. Omzet setahun dipantau; akun PPN ditambahkan bila
Ammari menjadi PKP.

**Tidak dipilih:** menyiapkan akun PPN Masukan/Keluaran sekarang.

---

## F. Mulai pembukuan, tutup buku, dan bentuk usaha

### 22. Tanggal mulai pembukuan dan saldo awal — DIPUTUSKAN (diubah 29 November 2026)

**Aturan:** pembukuan resmi mulai **1 Oktober 2026**, saldo awal per 30 September 2026 **nol** (NIB
terbit 2 Oktober 2026). **Tidak ada bulan uji coba.** Semua transaksi Oktober dan November dibukukan
otomatis seperti bulan lain; pembelian lama tanpa catatan pembayaran dianggap lunas pada tanggal
belinya. Yang belum tercatat di aplikasi pada Oktober dan November diinput pemilik sendiri (Q-13;
daftarnya di [books-from-october.md §15](books-from-october.md#15-data-yang-perlu-diinput-pemilik-checklist)).

- **Barang sebelum 1 Oktober (Q-3):** barang, peralatan, dan saldo yang sudah ada sebelum 1 Oktober
  2026 dibukukan **pada 1 Oktober 2026 sebagai setoran modal dalam bentuk barang** (Cr *Modal
  pemilik*), sebesar harga perolehan yang tercatat. Ini transaksi bulan Oktober, bukan saldo awal
  30 September. Aplikasi mengusulkan nilai persediaan dari datanya; peralatan dan saldo lain diisi
  manual; bukti wajib dilampirkan. Jika tidak ada barang seperti itu, tidak ada jurnal. Utang dan
  uang muka pelanggan dari sebelum 1 Oktober **tidak** ikut setoran modal.
- **Tahun buku pertama (Q-7):** 2026 adalah **tahun buku pendek** (Oktober sampai Desember), ditutup
  **31 Desember 2026** ke *Saldo laba*.
- **Pesanan uji coba yang dibatalkan (Q-5):** pesanan yang dibatalkan sebelum siap kirim tidak
  membuat jurnal. Pesanan yang dibatalkan setelah stoknya keluar membuat sepasang jurnal yang
  **saling menghapus** (nilai bersih nol); ini diterima. **Tidak ada tanda "pesanan uji coba".**
- **Batch produksi sebelum 19 Oktober 2026 (Q-6):** pada batch lama, stok barang jadi masuk saat
  batch diposting. Stok itu dianggap **diterima pada tanggal posting batch**.
- **Pembelian bahan cara lama (Q-9):** dibukukan pada **tanggal pembelian**, bukan tanggal datanya
  dimasukkan ke aplikasi.

**Tidak dipilih:** mulai 1 Januari 2027 dengan Desember 2026 sebagai bulan uji coba (keputusan 26
November 2026, diganti 29 November 2026).

### 23. Penutupan bulan dan koreksi terlambat — DIPUTUSKAN

**Aturan:** bulan ditutup **paling lambat tanggal 10 bulan berikutnya** (setelah impor
marketplace, laporan Midtrans, dan pencocokan bank selesai). Koreksi yang datang setelah bulan
ditutup dicatat di **bulan pertama yang masih terbuka**. Membuka kembali bulan yang sudah ditutup
hanya boleh oleh **pemilik atau akuntan, dengan alasan tertulis**.

**Tambahan (29 November 2026):** **Oktober dan November 2026 ditutup segera setelah diperiksa**
(aturan tanggal 10 tidak berlaku untuk dua bulan yang sudah lewat ini). Aturan tanggal 10 berlaku
**mulai bulan Desember 2026** (paling lambat 10 Januari 2027). Bulan ditutup **berurutan mulai
Oktober 2026**, dan Desember 2026 ditutup seperti bulan lain. Oktober ditutup setelah pemilik
menyatakan input susulannya lengkap (Q-13), dan setelah setoran modal barang 1 Oktober dibukukan
bila ada yang harus dibukukan (Keputusan 22).

**Tidak dipilih:** bulan tidak pernah ditutup.

### 24. Persiapan menjadi PT — DIPUTUSKAN

**Aturan:** saat PT berdiri, pembukuan usaha perorangan **ditutup per tanggal pengalihan**, lalu
PT **dibuka dengan saldo awal sendiri** (aset dan kewajiban yang dialihkan, *Modal disetor*).
Standar akuntansi PT (tetap SAK EMKM atau beralih ke SAK EP) ditentukan saat PT didirikan.

**Tidak dipilih:** melanjutkan pembukuan yang sama dan hanya mengganti nama akun modal.

### 25. Pemetaan kategori biaya ke akun — DIPUTUSKAN

**Aturan:** setiap kategori biaya (dan bila perlu setiap item, misalnya "Biteship Grow" ke *Beban
langganan aplikasi*) dipetakan ke **satu akun**. Kategori baru harus dipetakan dulu sebelum
biayanya bisa dibukukan; sampai itu dilakukan, aplikasi menampilkan peringatan. Kategori untuk
membayar kewajiban (misalnya "Setor pajak") dipetakan ke **akun utangnya**, bukan ke beban.

**Tidak dipilih:** semua kategori baru otomatis masuk *Beban lain-lain*.

**Catatan daftar akun (30 November 2026):** pemilik menambahkan akun berikut di aplikasi produksi,
keduanya di bawah **6-2000 Beban umum & administrasi**:

- **6-2601 Beban riset & pengembangan produk**
- **6-2701 Beban perlengkapan kantor & ATK**

Akun **6-2100** terbuat karena salah dan sudah **dinonaktifkan**; jangan dipakai.

---

## G. Sumber dana dan bukti transaksi

### 26. Sumber dana pembayaran ("Dibayar dari") — DIPUTUSKAN (29 November 2026)

**Aturan:** setiap **biaya, iklan, pembayaran pembelian (PO), pembayaran produksi, dan pembelian
bahan cara lama** mencatat **"Dibayar dari"**:

| Pilihan | Dibukukan ke (sisi kredit) |
|---|---|
| **Bank Ammari** | 1-1201 *Bank Ammari*; hanya untuk tanggal **9 Oktober 2026** atau sesudahnya |
| **Kas** | 1-1101 *Kas tunai* |
| **Dana pribadi pemilik** | 3-1001 *Modal pemilik*: **setoran modal**, bukan pinjaman (Q-1) |

- **Pemilik di pembukuan** adalah **Ajeng** (wajib pajak, Keputusan 20). Uang suaminya yang dipakai
  untuk usaha dihitung sebagai setoran atas nama Ajeng.
- **Oktober dan November 2026:** catatan yang sudah ada diberi pilihan awal **Dana pribadi
  pemilik**, ditandai "Default, belum diperiksa".
- **Mulai 1 Desember 2026:** pilihan **wajib** dan **tidak pernah diisi otomatis**. Catatan yang
  belum dipilih muncul di daftar "Perlu dicek" dan tidak dibukukan sampai dipilih. Untuk pembayaran
  pemasok dan produksi, langkah sesudahnya pada dokumen yang sama ikut tertahan.
- Pilihan bisa **diubah selama bulan transaksinya belum ditutup** (tercatat di riwayat). Sesudah
  ditutup, bulan itu harus dibuka kembali dulu (Keputusan 23).
- **Cara bayar dan sumber dana tidak harus cocok** (Q-10). Kombinasi yang jarang (Kas dengan
  Transfer atau Kartu, Bank Ammari dengan Tunai) hanya diberi peringatan.
- **Biaya yang dibayar dari saldo marketplace** tidak punya "Dibayar dari": akunnya tetap mengikuti
  Keputusan 11.
- **Uang yang diterima ke rekening pribadi** (pembayaran pesanan manual, penarikan saldo
  marketplace, pencairan TikTok) dibukukan sebagai **Prive** (Dr 3-1002) (Q-2). Pembayaran pesanan
  manual punya pilihan "Rekening pribadi pemilik (prive)"; pencairan TikTok ditandai satu per satu
  selama bulannya belum ditutup; penarikan lain dicatat dengan jurnal manual. Yang tidak ditandai
  dianggap masuk seperti biasa, sehingga saldo di pembukuan tidak akan cocok dengan rekening koran.
- **Arus kas (Q-8):** biaya yang dibayar langsung dengan dana pribadi dan uang yang diterima ke
  rekening pribadi ditampilkan sebagai **catatan transaksi nonkas**, bukan sebagai kas masuk dan
  keluar.

**Tidak dipilih:** satu sumber dana bawaan untuk semua catatan; akun penampung yang akuntan
pindahkan; mencatat dana pribadi sebagai *Pinjaman dari pemilik*.

### 27. Bukti transaksi (lampiran) — DIPUTUSKAN (29 November 2026)

**Aturan:**
- Setiap catatan **uang keluar** (biaya, iklan, pembayaran PO, pembayaran produksi, pembelian bahan
  cara lama, jurnal manual) punya **1 sampai 10 lampiran**: foto atau PDF.
- **Nota pada PO** boleh **0 sampai 10**, karena PO bisa ada sebelum notanya datang.
- Setiap lampiran **wajib punya keterangan** (3 sampai 200 karakter). Keterangan bisa diubah selama
  lampirannya belum dihapus **dan bulan catatannya belum ditutup** (diubah 3 Desember 2026, Keputusan
  29); setiap perubahan tercatat (nilai lama, nilai baru, siapa, kapan).
- Lampiran bisa ditambah kapan saja, termasuk pada bulan yang sudah ditutup, karena tidak mengubah
  jurnal.
- Lampiran **tidak pernah dihapus dari penyimpanan**. "Hapus" dan "Ganti file" (Keputusan 29) hanya
  **membatalkan** lampiran lama dengan alasan tertulis (siapa, kapan); filenya tetap disimpan dan
  terlihat di "Riwayat lampiran". Lampiran aktif terakhir pada catatan uang keluar tidak bisa dihapus:
  ganti filenya, atau tambahkan lampiran lain dulu.
- Bukti lama yang hanya satu menjadi lampiran pertama dengan keterangan "Bukti bayar".
- **Pembelian bahan cara lama** dan **jurnal manual lama** yang memang tidak punya file dibiarkan
  tanpa lampiran. Pembelian lama tanpa lampiran hanya **diperingatkan saat tutup bulan, tidak pernah
  menahan** (Q-11). Setiap jurnal manual **baru** wajib punya minimal satu lampiran.

**Tidak dipilih:** satu bukti per catatan; menghapus lampiran yang salah.

Keputusan ini adalah aturan dokumentasi: tidak mengubah jurnal.

### 28. Pencairan Midtrans dari email "Payout Request" — DIPUTUSKAN (3 Desember 2026)

**Status: DIPUTUSKAN** oleh pemilik pada 3 Desember 2026, semua pilihan seperti tertulis (final).
Keputusan ini **mengganti waktu pencatatan biaya Midtrans pada Keputusan 8** sampai fitur biaya A
(perkiraan biaya per pesanan, W2) aktif; lihat "Perubahan terhadap Keputusan 8" di bawah. Rincian
teknis:
[midtrans-payout-email.md](midtrans-payout-email.md).

**Latar belakang:** Midtrans tidak punya API untuk riwayat pencairan. Satu-satunya sumber otomatis
adalah email "Payout Request" dari `noreply@midtrans.com`. Email itu berisi nomor payout (misalnya
P784240377), bruto, MDR, biaya transaksi, refund, biaya transfer, jumlah bersih, dan rekening tujuan.
Sampai sekarang setiap pencairan dicatat dengan jurnal manual.

**Aturan yang diusulkan:**
- Setiap email pencairan diteruskan otomatis dari Gmail pemilik ke aplikasi. Aplikasi hanya
  menerima email yang **tanda tangan digitalnya (DKIM) sah dan ditandatangani oleh midtrans.com atau
  subdomainnya**. Email asli 20 November 2026 ditandatangani oleh `reporting.mp.midtrans.com`
  (diperiksa 3 Desember 2026). Email dengan penanda tangan lain, atau tanpa tanda tangan yang sah,
  disimpan sebagai "Ditolak" dan tidak pernah dibukukan.
- Bila semua pemeriksaan lolos, aplikasi membukukan **otomatis** pada **tanggal email (waktu
  Jakarta)**:
  - Dr *Bank Ammari* (jumlah bersih)
  - Dr *Biaya payment gateway* (MDR + biaya transaksi + biaya transfer)
  - Cr *Piutang Midtrans* (bruto)

  Bila bulan itu sudah ditutup, jurnal masuk ke bulan pertama yang masih terbuka (Keputusan 23).
- Pemeriksaannya:
  - Hitungan bersih cocok (dengan aturan pembulatan di email).
  - Rekening tujuan sama dengan Bank Ammari (nama bank, nama pemilik rekening, 4 angka terakhir).
  - Nomor payout belum pernah dibukukan atau dicatat manual.
  - Bruto **tidak melebihi** saldo Piutang Midtrans dari pesanan web yang sudah dibayar.
  - Tidak ada refund di dalam pencairan.

  Jika satu saja gagal, pencairan **ditahan di "Perlu dicek"** dengan alasannya. Aplikasi tidak
  pernah menebak.
- Bila bruto lebih besar dari saldo Piutang Midtrans (misalnya ada transaksi uji coba atau *payment
  link* yang bukan pesanan), **pemilik memilih akun untuk selisihnya** dan menulis catatan, lalu
  menekan "Bukukan setelah dicek".
- Refund di dalam pencairan selalu ditahan. Refund sudah dicatat saat terjadi (Keputusan 9). Bila
  refund itu tercatat "dari Bank Ammari" padahal lewat Midtrans, Ibu membuat jurnal koreksi dulu,
  lalu pencairan dibukukan.
- Pencairan yang **sudah dicatat manual** ditandai "sudah dicatat manual" dan **tidak pernah
  dibukukan lagi**. Ini dijaga juga oleh database. **P784240377** (20 November 2026; jurnal
  JU-202611-0018, JU-202611-0019, JU-202612-0001) ditandai sejak awal.
- Jurnal otomatis ini bisa dibatalkan (dibalik) dengan alasan tertulis, seperti jurnal lain.
- **Siapa yang mencatat apa, supaya tidak ada yang tercatat dua kali:**
  - Uang masuk ke bank dari Midtrans **hanya** dicatat dari email ini. Data penyelesaian per pesanan
    dari laporan Midtrans (fitur biaya B, belum dibuat) hanya dipakai untuk pencocokan, tidak untuk
    jurnal.
  - **Biaya Midtrans** dicatat dari email ini **sampai** fitur perkiraan biaya per pesanan (fitur
    biaya A, Keputusan 8) diaktifkan. Sesudah itu biaya dicatat per pesanan pada tanggal bayar,
    sesuai Keputusan 8, dan email hanya mencatat biaya transfer.
  - Peralihan hanya boleh dilakukan saat saldo Piutang Midtrans **nol** (tepat setelah suatu
    pencairan), supaya tidak ada pencairan yang berisi campuran pesanan lama dan baru.
- Saat tutup buku, aplikasi **memperingatkan** bila ada uang Midtrans yang dibayar lebih dari 7 hari
  sebelum akhir bulan tetapi belum cair menurut pembukuan ("Payout Midtrans belum masuk"). Ini juga
  menandakan bila penerusan email dari Gmail berhenti.
- Email asli disimpan sebagai bukti transaksi selama **10 tahun**. Email yang ditolak dihapus isinya
  setelah 90 hari.

**Perubahan terhadap Keputusan 8 (sementara):** selama fitur biaya A belum aktif, biaya Midtrans
dicatat pada **tanggal pencairan**, bukan tanggal pembeli membayar. Ini adalah pilihan yang dulu
"tidak dipilih" pada Keputusan 8. Selisih waktunya biasanya beberapa hari. Biaya transaksi di
akhir bulan bisa masuk bulan berikutnya.

**Tidak dipilih:** tetap mencatat setiap pencairan dengan jurnal manual; membaca dashboard Midtrans
secara otomatis (tidak ada API resmi); menebak akun untuk selisih bruto; membukukan email yang
tanda tangannya tidak terbukti.

**Catatan (6 Desember 2026, keputusan pemilik): "Tolak" berlaku untuk ID payout, bukan satu email.**
Setelah sebuah payout ditolak, setiap salinan email berikutnya dengan ID payout yang sama disimpan di
*Ditolak* (`duplicate` / `owner_rejected`) dan tidak pernah dibukukan, sampai pemilik memakai
**"Batalkan tolakan"** (hak `accounting.manage`, alasan wajib, tercatat di riwayat). Tolakan disimpan
per ID payout (tabel `midtrans_payout_rejections`, migrasi 0074) dan database juga menolak jurnal
otomatis untuk ID yang ditolak. Rinciannya di
[midtrans-payout-email.md §8](midtrans-payout-email.md#8-admin-ui-akuntansi--payout-midtrans).

### 29. Tombol "Ubah" untuk jurnal manual dan lampiran — DIPUTUSKAN (3 Desember 2026)

**Aturan:** "Ubah" **tidak pernah menimpa** jurnal yang sudah dibukukan dan **tidak pernah
menghilangkan** lampiran. Tombol ini hanya cara yang lebih mudah untuk memakai jalur yang sudah aman
(jurnal pembalik, pembatalan lampiran), dan hanya **selama bulan catatannya belum ditutup**.

*Jurnal manual:*
- "Ubah" muncul di daftar dan halaman jurnal hanya untuk jurnal manual yang masih aktif (belum dibalik,
  bukan jurnal pembalik), bulannya belum ditutup, dan bagi pengguna dengan izin kelola akuntansi.
- Formulir jurnal manual terbuka dengan isi lama (tanggal, keterangan, baris, lampiran). Saat disimpan,
  **dalam satu transaksi**: jurnal lama **dibalik** (alasan otomatis "Diubah menjadi JU-…", ditambah
  catatan pengguna bila ada) dan jurnal baru **dicatat**. Keduanya saling tertaut: jurnal baru
  "menggantikan JU-…", jurnal lama "diganti oleh JU-…".
- Lampiran ikut ke jurnal baru (file yang sama, tanpa unggah ulang); aturan lampiran tetap berlaku.
  Jurnal lama yang belum punya lampiran harus diberi lampiran dulu.
- Ditolak bila tanggal baru jatuh di bulan yang sudah ditutup, dan bila jurnalnya sudah berubah sejak
  formulir dibuka (dibalik, diubah orang lain, atau lampirannya berubah).
- **Jurnal otomatis tidak bisa diubah langsung.** Tombolnya "Ubah di sumber", menuju catatan asalnya
  (biaya, pembayaran, pembelian, batch, pesanan, dan sebagainya); mengubah catatan itu membukukan ulang
  jurnalnya otomatis. Baris jurnal otomatis tidak pernah diubah tangan.
- **Jurnal Umum** secara bawaan menyembunyikan pasangan yang sudah digantikan (jurnal lama yang diubah
  dan pembaliknya) dan hanya menampilkan versi terbaru dengan tanda "diubah" yang menuju riwayatnya.
  Pilihan "Tampilkan riwayat perubahan" menampilkan semuanya. Baris total memakai aturan yang sama
  persis dengan daftarnya. Pembalikan manual biasa ("Balik") tetap tampil seperti sebelumnya.
- **Laporan** (Neraca saldo, Buku besar, Laba rugi, dan lainnya) tidak berubah: selalu menghitung
  semua jurnal, sehingga hasilnya tetap benar (pasangan jurnal lama dan pembaliknya saling menghapus).

*Lampiran* pada biaya, iklan, pembayaran pemasok dan penjahit, pembelian bahan cara lama, dan jurnal
manual:
- Selama bulan catatannya belum ditutup: **"Ganti file"**, **"Ubah keterangan"** (3 sampai 200 karakter),
  dan **"Hapus"** (dengan alasan singkat). Jumlah minimal lampiran tetap berlaku (catatan uang keluar
  minimal 1; nota PO 0 sampai 10).
- "Hapus" dan "Ganti file" tidak pernah menghapus file: lampiran lama dibatalkan (siapa, kapan, alasan),
  filenya tetap disimpan, disembunyikan dari tampilan biasa dan terlihat di **"Riwayat lampiran"**.
- Setelah bulan ditutup hanya **"Tambah lampiran"** yang boleh (seperti sebelumnya); ganti, ubah
  keterangan, dan hapus ditolak oleh aplikasi dan oleh database. Nota PO tidak terikat bulan.
- "Tambah lampiran" kini bisa memilih beberapa file sekaligus; setiap file tetap wajib berketerangan.

**Tidak dipilih:** mengedit jurnal yang sudah dibukukan di tempat; menghapus file lampiran; mengubah
baris jurnal otomatis dari Jurnal Umum.

### 30. HPP batch produksi dari jumlah yang diterima — DIPUTUSKAN (9 Desember 2026)

**Latar:** penjahit bisa menyetor **lebih banyak atau lebih sedikit** potong per ukuran dan warna
daripada rencana batch. Sebelumnya HPP per potong dihitung dari jumlah **rencana** dan dibekukan,
penerimaan di atas rencana ditolak, dan potong yang tidak pernah datang menjadi *Kerusakan &
kehilangan persediaan* (Keputusan 15).

**Aturan:**
- **Penerimaan di atas rencana boleh**, per ukuran-warna dan per batch, tanpa batas. Aplikasi hanya
  memberi keterangan "lebih N pcs dari rencana" atau "kurang N pcs", tidak pernah menolak. (Pembelian
  kain dan aksesoris tidak berubah.)
- **Ongkos jahit dibayar per potong yang disetor, termasuk yang cacat** (pemilik membayar penuh untuk
  potong cacat). Untuk setiap biaya jasa yang dihitung per pcs (jenis "variabel"): jasa = potong
  diterima (baik + cacat) × tarif. Potong cacat yang **dikembalikan ke penjahit untuk ditukar** tidak
  dihitung dua kali: potong itu keluar dari hitungan saat dikembalikan, dan penggantinya dihitung
  saat diterima. Biaya jasa tetap (per batch) tidak berubah.
- **Utang usaha jasa produksi (2-1102) mengikuti potong yang disetor setiap saat:** posting batch hanya
  mencatat biaya jasa tetap; setiap penerimaan mencatat jasanya sendiri (Barang dalam proses / Utang
  jasa produksi), dan pengembalian potong cacat ke penjahit membaliknya. Pembayaran sebelum barang
  datang tetap menjadi *Uang muka pembelian*, dan kelebihan bayar setelah batch ditutup menjadi
  *Piutang klaim pemasok* (aturan yang sama dengan sebelumnya).
- **HPP akhir per potong** = total biaya batch (kain + aksesoris yang dipakai + jasa tetap + potong
  diterima × tarif) ÷ total potong diterima (baik + cacat), dibulatkan ke atas, sama untuk setiap
  ukuran dan warna dalam batch. (Bila ada biaya jasa yang khusus untuk satu produk, biaya itu tetap
  hanya dibebankan ke produk tersebut, seperti sejak migrasi 0047.)
- **Selama batch berjalan**, penerimaan dinilai dengan **HPP sementara** (HPP per pcs saat posting).
- **"Tutup batch"** menghitung HPP akhir dan membukukan **satu jurnal penyesuaian** pada tanggal
  penutupan (bila bulannya sudah ditutup: bulan pertama yang masih terbuka, Keputusan 23):
  - potong yang **masih di stok** (barang jadi dan barang cacat) dinilai ulang ke HPP akhir melalui
    rata-rata bergerak;
  - selisih untuk potong yang **sudah terjual** (termasuk yang terjual tetapi belum dikirim) masuk
    **HPP barang jadi (5-1101)**. HPP pesanan yang sudah terjual tetap terkunci di pesanannya
    (Keputusan 12), sehingga *Barang terjual belum dikirim* (1-1505) tidak diubah;
  - selisih untuk potong cacat yang **sudah dilepas** (lelang, hibah, dibuang) masuk **Barang cacat
    dilepas (6-4103)**;
  - sisa *Barang dalam proses* (1-1503) batch itu menjadi nol: sisa pembulatan ke **Selisih biaya
    produksi (5-1201)**; hanya bila **tidak ada satu potong pun** yang diterima, seluruh biaya ke
    *Kerusakan & kehilangan persediaan* (6-4102).
  - **Tidak ada lagi "nilai belum terserap"** hanya karena potong yang datang lebih sedikit dari
    rencana.
- **Membuka kembali** batch yang sudah ditutup (tombol "Batalkan penutupan", atau pengembalian potong
  cacat ke penjahit) membalik penyesuaian itu dalam jurnal pembalik: potong yang masih di stok
  kembali ke HPP sementara, dan sisanya kembali lewat akun yang sama. Penutupan berikutnya menghitung
  ulang.
- **Barang cacat** tetap ditangani seperti sekarang (ditukar, dilepas, laporan kerugian bersih); setelah
  batch ditutup, nilainya memakai HPP akhir.
- **Berlaku untuk** batch yang masih berjalan pada 9 Desember 2026 (misalnya batch Cyra Dress Abaya,
  yang 12 dari 16 potong XL-nya sudah diterima dengan HPP sementara) dan semua batch sesudahnya.
  Batch yang sudah selesai atau ditutup sebelumnya **tidak diubah**.

**Tidak dipilih:** HPP dari jumlah rencana yang dibekukan; menolak penerimaan di atas rencana;
mencatat utang jasa dari jumlah rencana lalu mengoreksinya saat batch ditutup (utang akan salah
selama batch berjalan); menilai ulang *Barang terjual belum dikirim* per pesanan.

### 31. Barang jadi cacat dijual lewat pesanan manual — DIPUTUSKAN (15 Desember 2026)

**Latar:** barang jadi cacat (dari penerimaan hasil produksi) selama ini hanya bisa ditukar ke penjahit
atau dilepas (lelang, hibah, dibuang). Pemilik ingin barang cacat bisa **dijual**, tetapi hanya oleh staf
dan dengan kondisi yang jelas untuk pembeli.

**Aturan:**
- **Hanya lewat pesanan manual** (WhatsApp, Instagram, offline). Saat menambah item, staf memilih sumber
  stok **"Stok normal"** atau **"Stok cacat"**. Baris stok cacat mengambil dari stok cacat SKU itu (tidak
  pernah dari stok normal) dan ditolak bila jumlahnya melebihi stok cacat yang ada. Stok cacat **tidak
  pernah** ditawarkan di website, keranjang/checkout, TikTok/Shopee, atau sinkron stok mana pun.
- **Harga diisi staf** (tidak ada harga bawaan dari harga jual). **"Catatan kondisi" wajib** (3–200 huruf,
  misalnya "jahitan lengan lepas"), tampil di halaman pesanan dan di kartu yang dicetak saat packing,
  bersama tulisan **"Dijual apa adanya — tidak bisa ditukar atau dikembalikan"**.
- **Tidak ada retur atau tukar** untuk pesanan yang berisi barang cacat (ditolak di server dan di layar).
- **Pembukuan** (mengikuti aturan pesanan manual S1–S6; versi aturan penjualan naik ke 3, hanya untuk
  pesanan yang berisi barang cacat):
  - saat barang cacat keluar untuk pesanan (Siap Kirim): Dr *Barang terjual belum dikirim* (1-1505) /
    Cr *Persediaan barang cacat* (1-1506), sebesar **nilai yang dibawa** unit itu (HPP sementara batch,
    atau HPP akhir setelah "Tutup batch", Keputusan 30);
  - saat dikirim: penjualan baris cacat ke akun baru terkunci **4-1106 Penjualan barang cacat** (kelompok
    Penjualan, lewat kunci pemetaan `revenue.defect_goods`, bukan kode di aturan), baris lain ke akun
    kanalnya seperti biasa; HPP (5-1101) termasuk nilai unit cacat itu, keluar dari 1-1505;
  - uang pesanan ("Diterima ke", Prive, dan seterusnya) tidak berubah (Keputusan 3, 26).
- **Batal sebelum dikirim:** unit kembali ke stok cacat dengan nilai persis saat keluar (jurnal pembalik
  1-1506 / 1-1505). Setelah dikirim pesanan tidak bisa dibatalkan (aturan status pesanan) dan tidak bisa
  diretur.
- **Tutup batch (Keputusan 30):** unit cacat yang sudah dijual dihitung **sudah terjual**: selisih HPP
  akhirnya masuk *HPP barang jadi* (5-1101), sama seperti barang baik yang sudah terjual (bukan 6-4103).
- **Lelang dihapus untuk pelepasan baru.** Pelepasan tinggal *Hibah* dan *Dibuang/Dimusnahkan*. Lelang
  yang sudah tercatat tetap terbaca dan tetap bisa dibatalkan. Baris barang cacat di halaman *Stok cacat*
  punya tombol **"Jual sebagai barang cacat"** yang membuka pesanan manual baru dengan SKU itu dan sumber
  stok cacat.
- **Laporan:** Laba rugi menampilkan *Penjualan barang cacat* sebagai baris sendiri; ringkasan penjualan
  per kanal di Beranda menampilkan baris *Penjualan barang cacat*; riwayat barang cacat di halaman batch
  menampilkan unit yang terjual dengan nomor pesanannya.

Catatan: barang cacat dari pembelian adalah kain/aksesoris (bukan barang jadi), jadi tidak bisa dijual
lewat pesanan; untuk itu pelepasan tinggal Hibah atau Dibuang.

**Tidak dipilih:** menjual barang cacat di website atau marketplace; harga bawaan dari harga jual; retur
untuk barang cacat; tetap memakai lelang (hasilnya *Pendapatan lain-lain*) untuk barang jadi cacat;
mencatat penjualan cacat sebagai pengurang beban barang cacat.

---

## Ringkasan

Keputusan 1 sampai 25 diputuskan oleh pemilik dan akuntan pada 26 November 2026; perubahan dan
tambahan 29 November 2026 diputuskan pemilik (final). Nomornya sama dengan nomor di rencana teknis
(ditulis "D-1", "D-2", dan seterusnya).

| No. | Topik | Aturan |
|---|---|---|
| 1 | Kapan penjualan diakui | Saat barang diserahkan ke kurir (penjualan dan HPP) |
| 2 | Tanggal pesanan marketplace hasil impor | Tanggal kirim/selesai asli dari file ekspor (fitur kecil) |
| 3 | Uang pesanan manual | Staf memilih cara bayar dan rekening per pesanan (fitur kecil); tanpa kredit |
| 4 | Voucher | Potongan penjualan |
| 5 | Biaya marketplace | Beban penjualan pada tanggal penjualan; selisih unggah ulang ke bulan terbuka pertama |
| 6 | Ongkir pembeli dan subsidi ongkir | Titipan ongkir pembeli; subsidi = beban penjualan |
| 7 | Retur, barang cacat, pemakaian pribadi | Retur penjualan; barang cacat dilepas = beban usaha (bukan HPP); hasil lelang = pendapatan lain-lain; prive |
| 8 | Biaya Midtrans | Perkiraan saat bayar, diganti biaya sebenarnya; tidak dikembalikan saat refund |
| 9 | Jalur refund manual | Bank utama; dikoreksi Ibu bila lewat Midtrans |
| 10 | Saldo Biteship | Top-up = aset; dipotong per pengiriman; langganan = beban |
| 11 | Saldo Penjual marketplace | Akun Saldo Penjual; penarikan dijurnal manual; penampung untuk biaya tanpa keterangan |
| 12 | Metode persediaan dan HPP | Rata-rata bergerak |
| 13 | Kapan utang pemasok diakui | Saat barang diterima; DP = uang muka pembelian; lebih bayar = piutang klaim |
| 14 | Ongkir bahan yang dicatat terpisah | Beban; pembelian bahan selalu persediaan |
| 15 | Sisa biaya produksi | Otomatis: batch ditutup awal → kerusakan & kehilangan; pembulatan → HPP |
| 16 | Selisih opname, barang rusak, hilang | Beban usaha, bukan HPP |
| 17 | Rekening kas dan bank | Satu rekening usaha, Bank Ammari (dibuka 9 Oktober 2026, atas nama suami pemilik); sumber dana mengikuti Keputusan 26 |
| 18 | Pembayaran kartu | Kartu debit → Bank utama |
| 19 | Penyusutan aset tetap | Garis lurus dari bulan perolehan, kelompok pajak, nilai sisa 0, batas Rp1.000.000 |
| 20 | PPh final 0,5% | Dicatat bulanan; tarif, batas bebas pajak, dan tanggal akhir sebagai pengaturan; batas dihitung per tahun pajak mulai 1 Januari |
| 21 | PPN | Belum PKP; PPN menjadi bagian biaya |
| 22 | Mulai pembukuan dan saldo awal | 1 Oktober 2026, saldo awal nol; barang sebelumnya = setoran modal barang pada 1 Oktober; 2026 tahun buku pendek |
| 23 | Penutupan bulan | Oktober dan November 2026 segera setelah diperiksa; mulai Desember paling lambat tanggal 10; koreksi ke bulan terbuka pertama; buka ulang dengan alasan tertulis |
| 24 | Menjadi PT | Tutup buku, buka PT dengan saldo awal sendiri |
| 25 | Pemetaan kategori biaya | Satu akun per kategori; kategori baru wajib dipetakan |
| 26 | Sumber dana ("Dibayar dari") | Bank Ammari / Kas / Dana pribadi pemilik (setoran modal); uang diterima ke rekening pribadi = Prive; biaya dari saldo marketplace tanpa pilihan |
| 27 | Bukti transaksi | 1 sampai 10 lampiran per catatan uang keluar (nota PO 0 sampai 10), wajib berketerangan, hanya bisa dibatalkan (ganti, ubah keterangan, hapus hanya selama bulan terbuka: Keputusan 29) |
| 28 | Pencairan Midtrans dari email | Dibukukan otomatis dari email "Payout Request" yang terbukti dari Midtrans; gagal periksa = ditahan; sudah dicatat manual = tidak dibukukan lagi; biaya dari email sampai fitur biaya A aktif |
| 29 | Tombol "Ubah" | Jurnal manual diubah = dibalik + dicatat ulang dalam satu transaksi, selama bulan terbuka; jurnal otomatis diubah di sumbernya; lampiran diganti/dihapus = dibatalkan, file tetap ada |
| 30 | HPP batch produksi | Dari potong yang diterima (baik + cacat); jasa per potong diterima, utang jasa mengikutinya; HPP sementara saat berjalan, "Tutup batch" menilai ulang stok, selisih terjual ke HPP; tanpa kerugian karena kurang dari rencana |
| 31 | Barang jadi cacat dijual | Hanya lewat pesanan manual (Stok cacat), harga diisi staf, catatan kondisi wajib, tanpa retur/tukar; penjualan ke 4-1106 lewat pemetaan, HPP = nilai yang dibawa; terjual dihitung saat Tutup batch; lelang baru dihapus |
