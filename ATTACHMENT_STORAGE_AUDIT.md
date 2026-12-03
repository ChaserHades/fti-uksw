# Audit Arsitektur Penyimpanan Lampiran — Sistem Manajemen Aset SARPRAS FTI UKSW

Tanggal audit: 2026-12-02  
Sifat pekerjaan: **Audit saja (read-only)**. Tidak ada perubahan pada source code, skema Prisma, migrasi, konfigurasi, berkas, maupun basis data; tidak mengakses database Neon/produksi; tidak melakukan commit atau push.

> **Pemisahan Fakta, Belum Diperiksa, dan Rekomendasi:**  
> Seluruh lokasi file, baris kode, dan hitungan database lokal pada Bagian 1–4 adalah **fakta hasil pemeriksaan langsung**. Kondisi data lampiran pada database produksi/Neon **belum diperiksa** sesuai batasan audit. Bagian 5–9 berisi evaluasi, rancangan, dan rekomendasi yang menunggu keputusan Anda.

---

## 1. Kondisi Arsitektur Saat Ini (Fakta Hasil Pemeriksaan)

### 1.1 Skema Database (`prisma/schema.prisma`)

| Model & Kolom | Tipe | Baris | Status Penggunaan Aktual |
|---|---|---|---|
| `Pengeluaran.notaUrls` | `String[] @default([])` | `170` | **Aktif.** Menyimpan array string Base64 Data URL (`data:<mime>;base64,<payload>`) untuk bukti pembayaran (SPB, Kwitansi, Nota). |
| `Barang.qrCode` | `String?` | `115` | **Aktif (cache).** Diisi Base64 PNG Data URL (~2–4 KB) oleh `GET /api/barang/[id]/qr`. Dapat diregenerasi deterministik dari `{ id, kode }`, bukan dokumen permanen pengguna. |
| `Barang.foto` | `String?` | `116` | **Belum digunakan.** Hanya didefinisikan di skema dan `types/index.ts:33`; tidak ada endpoint upload maupun tampilan UI. |

### 1.2 Kondisi Data Aktual pada Database Lokal (`fti_uksw_db`, read-only)

- `pengeluaran`: **`0`** baris total, **`0`** baris memiliki `notaUrls`.
- `barang`: **`981`** baris total, **`1`** baris memiliki `qrCode`, **`0`** baris memiliki `foto`.
- **Peninggalan filesystem lama di repositori:** direktori `public/uploads/nota/` masih ada dan berisi **4 file ter-track di Git** (`1783993558157-a10vd3ht4da.png` 654 KB, `1784120454904-tyb3aslws5g.png` 654 KB, `1784120468499-cp2i2afozbl.png` 1,12 MB, `1784120507551-xm9q5upo2h.pdf` 99,6 KB). Direktori `public/uploads/` **tidak ada di `.gitignore`** dan disajikan langsung secara publik oleh Next.js tanpa autentikasi.
- **Belum diperiksa (bukan asumsi):** jumlah dan ukuran `notaUrls` pada database produksi/Neon tidak diperiksa sesuai batasan audit.

### 1.3 Infrastruktur Proyek Saat Ini

- `next.config.ts` memakai `output: "standalone"` (berjalan di Node.js/Docker/VPS), sedangkan repositori juga terhubung ke Vercel (filesystem serverless bersifat *ephemeral*). Laporan TTU menyebut rencana Cloudflare hanya sebagai rencana pengembangan, belum digunakan.
- `package.json` belum memiliki dependensi storage SDK (`@aws-sdk/client-s3`, `minio`, dll.).

---

## 2. Daftar File dan Lokasi Kode yang Terlibat

| Lapisan | File | Baris | Peran |
|---|---|---|---|
| **Schema & Tipe** | `prisma/schema.prisma` | `115–116, 170` | Definisi kolom `Barang.qrCode`, `Barang.foto`, `Pengeluaran.notaUrls`. |
| **Validasi Input** | `lib/pengeluaran-input.ts` | `3, 59–68` | Validasi ekstensi file `nota` pada `POST/PUT /api/pengeluaran`. |
| **API Upload (Create)** | `app/api/pengeluaran/route.ts` | `59–134` | `POST`: konversi multi-file `nota` → Base64 Data URL → simpan ke `notaUrls`. |
| **API Read List** | `app/api/pengeluaran/route.ts` | `9–57` | `GET`: mengembalikan seluruh `notaUrls` Base64 pada daftar pengeluaran (hingga 500 baris). |
| **API Read / Update / Delete** | `app/api/pengeluaran/[id]/route.ts` | `10–22, 24–131, 133–156` | `GET`: kembalikan detail + `notaUrls`; `PUT`: konversi & `push` nota baru ke `notaUrls`; `DELETE`: hapus baris `pengeluaran`. |
| **API Tambah / Hapus Nota** | `app/api/pengeluaran/[id]/nota/route.ts` | `7–46, 48–71` | `POST`: unggah 1 nota tambahan (`push` Base64); `DELETE`: hapus 1 nota dengan mencocokkan string `url` penuh dari body JSON. |
| **API Invoice Aset** | `app/api/barang/[id]/invoice/route.ts` | `15–56` | `GET`: mengambil `Pengeluaran` terkait `Barang` (via `kelompokPembelian` atau fallback `kodePembelian`) beserta seluruh `notaUrls` Base64-nya. |
| **API Ekspor Pengeluaran** | `app/api/pengeluaran/export/route.ts` | `27–30` | `GET`: `prisma.pengeluaran.findMany` tanpa `select` — ikut menarik seluruh `notaUrls` Base64 ke memori meski tidak diekspor. |
| **API QR Code** | `app/api/barang/[id]/qr/route.ts` | `22–25` | `GET`: generate `QRCode.toDataURL` dan simpan ke `barang.qrCode`. |
| **Frontend Cashflow** | `components/features/LaporanManager.tsx` | `78, 172, 374–399, 452–475, 631–632, 644–800` | Upload multi-file, modal viewer (`<img>`, `<iframe>`, `<a download>`), tambah nota inline, hapus nota. |
| **Frontend Detail Barang** | `components/features/barang/BarangDetailModal.tsx` | `180–236` | Menampilkan `inv.notaUrls` dari `/api/barang/:id/invoice` (`<img>`, `<iframe>`, `<a download>`). |
| **Frontend Universitas** | `app/universitas/pembelian/page.tsx` | `129–134` | Merender `<a href={url} target="_blank">` (halaman tidak ada di topbar namun rute masih aktif). |

---

## 3. Alur Upload, Penyimpanan, dan Pengambilan Lampiran

### 3.1 Alur Upload
1. Admin memilih 1 atau lebih file pada `LaporanManager.tsx` (`<input type="file" accept="image/*,.pdf,.doc,.docx">`), dikirim sebagai `multipart/form-data` (`nota`) ke salah satu dari 3 endpoint: `POST /api/pengeluaran`, `PUT /api/pengeluaran/[id]`, atau `POST /api/pengeluaran/[id]/nota`.
2. Server memeriksa `checkApiAuth()` dan `session.role === "ADMIN"` (`401`/`403`).
3. Server hanya memeriksa ekstensi nama file (`jpg, jpeg, png, gif, webp, pdf, doc, docx`).
4. Server memuat seluruh file ke RAM (`await nota.arrayBuffer()`), mengonversi ke Base64 (`+33%` ukuran), memetakan MIME dari ekstensi, lalu menyimpannya sebagai elemen string di `Pengeluaran.notaUrls` (PostgreSQL).

### 3.2 Alur Pengambilan & Preview
1. Tidak ada endpoint download/streaming khusus.
2. Saat membuka daftar Cashflow (`GET /api/pengeluaran`, semua role terautentikasi), detail pengeluaran (`GET /api/pengeluaran/[id]`), atau detail barang (`GET /api/barang/[id]/invoice`), seluruh string Base64 dikirim penuh di dalam JSON.
3. Frontend menaruh Data URL langsung ke `src` pada `<img>` / `<iframe>` atau `href` pada `<a download>`.

### 3.3 Hubungan dengan Entitas Lain & CRUD
- **Pengeluaran ↔ Barang:** terhubung melalui `KelompokPembelian` (`1:N` ke `Barang` dan `Pengeluaran`) serta relasi opsional langsung `Barang.pengeluaranId`, plus fallback pencocokan `kodePembelian` dari `Barang.label`.
- **`DELETE /api/pengeluaran/[id]`:** langsung menghapus baris `Pengeluaran` (tidak ada penghapusan objek storage).
- **`DELETE /api/pengeluaran/[id]/nota`:** menerima seluruh string Base64 `url` pada request body, memfilter array di memori, lalu `notaUrls: { set: newUrls }`.

---

## 4. Temuan Masalah, Dampak, dan Risiko

| ID | Masalah (Fakta) | Dampak & Risiko | Prioritas |
|---|---|---|---|
| **A-01** | **Binary disimpan sebagai Base64 di PostgreSQL (`notaUrls: String[]`)** | Ukuran data membengkak ~33%; membebani PostgreSQL TOAST, WAL, RAM, dan ukuran dump backup/restore. | **Tinggi** |
| **A-02** | **Payload list API mengirimkan seluruh Base64** (`GET /api/pengeluaran`, `GET /api/pengeluaran/export`, `GET /api/barang/[id]/invoice`) | Membuka daftar Cashflow (hingga 500 baris) atau ekspor Excel menarik seluruh file biner ke memori server dan jaringan klien, berisiko OOM dan latensi tinggi. | **Tinggi** |
| **A-03** | **Tidak ada batas ukuran file & jumlah file** di `lib/pengeluaran-input.ts` dan `nota/route.ts` | Risiko DoS / kehabisan memori server atau kegagalan request saat file besar diunggah. | **Tinggi** |
| **A-04** | **Validasi hanya mengecek ekstensi nama file, bukan magic bytes; MIME `.docx` keliru** | File berbahaya dapat disamarkan dengan mengganti ekstensi; `.docx` disimpan sebagai `application/msword` alih-alih `application/vnd.openxmlformats-officedocument.wordprocessingml.document`. | **Sedang** |
| **A-05** | **Tidak ada metadata file** (nama asli, ukuran, MIME asli, hash SHA-256, pengunggah, waktu) | Nama file asli hilang; penghapusan nota terpaksa mengirim balik seluruh string Base64 sebagai kunci pencarian (`DELETE /nota`); audit integritas sulit. | **Sedang** |
| **A-06** | **Duplikasi kode konversi file di 3 route** + `POST/DELETE /nota` tidak mencatat `LogAktivitas` | Inkonsistensi validasi dan celah jejak audit saat lampiran ditambah/dihapus. | **Sedang** |
| **A-07** | **4 file lama di `public/uploads/nota/` ter-track di Git & terbuka publik** | Jika deployment melayani `public/`, file nota dapat diakses siapa pun via URL langsung tanpa autentikasi RBAC. | **Sedang** |
| **A-08** | **`app/universitas/pembelian/page.tsx` membuka `data:` URL di tab baru (`target="_blank"`)** | Browser modern (Chrome/Edge) memblokir navigasi top-level ke `data:` URL. | **Rendah** |

---

## 5. Perbandingan Tiga Pilihan Penyimpanan

| Kriteria | 1. Local Filesystem (Private Dir, di luar `public/`) | 2. MinIO / S3-Compatible Object Storage (Self-Hosted) | 3. Cloudflare R2 (Managed S3-Compatible) |
|---|---|---|---|
| **Tujuan & cara kerja** | Menyimpan biner pada direktori lokal server (mis. `./storage/attachments/` atau volume Docker), diakses hanya lewat endpoint API terautentikasi yang men-stream file. | Menjalankan server MinIO (atau S3-compatible internal kampus) terpisah; aplikasi upload/download via protokol S3 (`@aws-sdk/client-s3`) atau presigned URL. | Bucket managed S3-compatible di Cloudflare; aplikasi berkomunikasi lewat S3 API (`@aws-sdk/client-s3`) dengan akses private (proxy API atau presigned URL berdurasi pendek). |
| **Kelebihan** | Nol biaya layanan eksternal; sangat sederhana untuk VPS/localhost; tidak butuh layanan tambahan; mudah diuji secara lokal. | Standar S3 (mudah pindah provider); skalabel untuk multi-instance/container; mendukung versioning, lifecycle, dan pemisahan storage dari app server. | Tanpa biaya egress; tidak perlu mengelola server/disk MinIO; kompatibel dengan rencana hosting Cloudflare di laporan TTU; replikasi & durabilitas tinggi. |
| **Kekurangan** | **Tidak cocok untuk platform serverless (Vercel)** karena filesystem bersifat *ephemeral*; sulit untuk multi-server horizontal tanpa NFS/shared volume. | Membutuhkan server/container tambahan, pemeliharaan service MinIO, TLS, dan monitoring disk sendiri. | Membutuhkan akun Cloudflare & kartu verifikasi (meski ada free tier 10 GB/bulan); bergantung koneksi internet/layanan eksternal; tidak jalan offline tanpa mock/MinIO lokal. |
| **Biaya & infrastruktur** | Gratis (memakai disk server/VPS yang sudah ada). | Gratis secara lisensi (open-source), namun butuh RAM/disk & pemeliharaan container/VPS (mis. Docker Compose di server FTI). | Free tier 10 GB storage + 1 juta Class A / 10 juta Class B ops per bulan, egress gratis; di atas kuota berbayar per GB. |
| **Keamanan & akses** | Aman **hanya jika di luar `public/`** dan seluruh akses lewat endpoint `/api/attachments/[id]` yang memverifikasi `checkApiAuth()` + path traversal guard + `Content-Disposition`. | Bucket private; akses lewat endpoint API terautentikasi atau presigned URL berumur pendek (mis. 60–300 detik). | Bucket private (tanpa public domain); akses lewat endpoint API terautentikasi atau presigned URL berumur pendek. |
| **Deployment & backup** | Backup harus menyertakan direktori storage **bersama** `pg_dump` PostgreSQL (konsistensi snapshot). | Backup terpisah (sync/mirror bucket MinIO + `pg_dump`); deployment aplikasi menjadi *stateless*. | Durabilitas ditangani Cloudflare (tetap disarankan sinkronisasi cadangan berkala + `pg_dump`); deployment aplikasi sepenuhnya *stateless*. |

---

## 6. Rekomendasi Solusi (Berdasarkan Kondisi Aktual Proyek)

Karena proyek saat ini dijalankan di **localhost / standalone server** untuk pengembangan & pengujian TTU, namun memiliki riwayat deployment **Vercel** dan rencana **Cloudflare**, arsitektur yang paling tepat adalah **Storage Adapter Pattern (abstraksi penyimpanan)** dengan driver yang dapat dipilih lewat environment variable (`STORAGE_DRIVER=local | s3`), bukan mengunci aplikasi ke satu vendor.

### Rekomendasi 1: Abstraksi `AttachmentStorage` + Driver Default `S3-Compatible` (MinIO lokal / Cloudflare R2 produksi) & Fallback `Local Private Filesystem`
- **Tujuan:** Memindahkan biner lampiran keluar dari PostgreSQL sekaligus membuat aplikasi *stateless* dan kompatibel baik untuk pengujian lokal (localhost/Docker) maupun deployment cloud (Vercel/Cloudflare/VPS).
- **Fungsi / cara kerja:** Menyediakan interface tunggal `putObject`, `getObjectStream`, `deleteObject` pada `lib/storage/`. Di produksi (Cloudflare R2 atau MinIO kampus) memakai driver S3-compatible (`@aws-sdk/client-s3`); di lingkungan lokal tanpa MinIO dapat memakai driver `local` pada folder private di luar `public/`.
- **Efek samping:** Membutuhkan 1 dependensi baru (`@aws-sdk/client-s3`) bila driver S3 diaktifkan, serta konfigurasi env storage (`STORAGE_DRIVER`, endpoint/bucket/key untuk S3 atau `STORAGE_LOCAL_DIR` untuk lokal).
- **Kekurangan / batasan:** Menambah lapisan konfigurasi deployment dan memerlukan sinkronisasi backup antara PostgreSQL dan storage objek.
- **Prioritas:** **Wajib** (inti revisi reviewer).

### Rekomendasi 2: Tabel Metadata `Attachment` / `PengeluaranLampiran` di PostgreSQL + Endpoint Akses Terautentikasi `/api/lampiran/[id]`
- **Tujuan:** Memisahkan metadata file dari biner, menghilangkan payload Base64 pada `GET /api/pengeluaran`, dan menegakkan kontrol akses RBAC di setiap unduhan/preview file.
- **Fungsi / cara kerja:** PostgreSQL menyimpan metadata (`id`, `pengeluaranId`, `storageDriver`, `storageKey`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `uploadedById`, `createdAt`). Frontend mengakses file lewat `GET /api/lampiran/[id]` yang memverifikasi `checkApiAuth()` (role `ADMIN`, `TEKNISI`, `UNIVERSITAS` sesuai hak baca Cashflow), lalu men-stream file dengan header aman (`X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Disposition`).
- **Efek samping:** Membutuhkan migrasi Prisma baru (menambah tabel relasi dan secara bertahap menonaktifkan `Pengeluaran.notaUrls` setelah migrasi data selesai) serta penyesuaian komponen `LaporanManager.tsx`, `BarangDetailModal.tsx`, dan `universitas/pembelian/page.tsx`.
- **Kekurangan / batasan:** Streaming lewat API menambah beban bandwidth pada server aplikasi dibandingkan presigned URL langsung (namun jauh lebih aman dan menyembunyikan URL bucket dari klien; untuk skala FTI UKSW beban ini sangat kecil).
- **Prioritas:** **Wajib**.

### Rekomendasi 3: Perketat Validasi Upload (Batas Ukuran, Magic Bytes, dan Log Aktivitas)
- **Tujuan:** Mencegah unggahan file terlalu besar, pemalsuan ekstensi, dan ketiadaan jejak audit pada `/api/pengeluaran/[id]/nota`.
- **Fungsi / cara kerja:** Menyatukan validasi di satu helper `lib/attachment-validation.ts`: batas ukuran per file (mis. maks `5 MB`, maks `5` file per request), verifikasi magic bytes (PDF `%PDF`, PNG `\x89PNG`, JPEG `\xFF\xD8\xFF`, ZIP/DOCX `PK\x03\x04`, OLE/DOC `\xD0\xCF\x11\xE0`), perbaikan MIME `.docx`, serta mencatat `LogAktivitas` saat tambah/hapus lampiran.
- **Efek samping:** File di atas batas ukuran atau dengan ekstensi palsu akan ditolak (`400`/`413`).
- **Kekurangan / batasan:** Pemeriksaan magic bytes untuk `.docx` memverifikasi signature ZIP; tidak memindai macro/malware di dalam dokumen (antivirus di luar cakupan aplikasi ini).
- **Prioritas:** **Disarankan**.

### Rekomendasi 4: Bersihkan 4 File Lama di `public/uploads/nota/`
- **Tujuan:** Menutup celah akses file tanpa autentikasi dan mengurangi ukuran repositori Git (~2,5 MB biner statis).
- **Fungsi / cara kerja:** Memastikan tidak ada record database yang masih merujuk path `/uploads/nota/...`, lalu menghapus direktori tersebut dari Git dan menambahkannya ke `.gitignore` (jika storage lokal dipakai, letakkan di luar `public/`).
- **Efek samping:** URL statis `/uploads/nota/*` tidak lagi tersedia.
- **Kekurangan / batasan:** Perlu verifikasi terlebih dahulu terhadap database produksi/Neon sebelum menghapus file agar tidak memutus referensi lama (jika ada).
- **Prioritas:** **Disarankan**.

### Rekomendasi 5: Biarkan `Barang.qrCode` di Luar Migrasi Object Storage
- **Tujuan:** Menjaga ruang lingkup tetap fokus dan menghindari kompleksitas yang tidak perlu.
- **Fungsi / cara kerja:** `Barang.qrCode` bukan lampiran unggahan pengguna melainkan cache PNG kecil (~2–4 KB) yang dapat diregenerasi deterministik kapan saja dari `{ id, kode }`. Cukup tetap sebagai cache ringan atau digenerate on-the-fly seperti `qr-bulk`.
- **Efek samping:** Tidak ada.
- **Kekurangan / batasan:** Jika suatu saat `Barang.foto` diaktifkan, `Barang.foto` wajib memakai `AttachmentStorage` yang sama, bukan Base64.
- **Prioritas:** **Opsional**.

---

## 7. Rancangan Teknis Migrasi (Tahap Implementasi Nanti)

### 7.1 Struktur Penyimpanan File Baru
- **Key / Path deterministik & bebas path-traversal:**
  `pengeluaran/{YYYY}/{MM}/{pengeluaranId}/{attachmentId}.{ext}`
- Nama file asli **tidak pernah** dipakai langsung sebagai path di disk/bucket (hanya disimpan di kolom metadata `originalName` dan disanitasi pada header `Content-Disposition`).
- Pada driver lokal: root direktori berada di luar `public/` (mis. `<project>/storage/attachments/` atau path dari `STORAGE_LOCAL_DIR`, masuk `.gitignore`).

### 7.2 Metadata di PostgreSQL (Usulan Model `LampiranPengeluaran`)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `id` | `String @id @default(cuid())` | Identitas unik untuk URL `/api/lampiran/[id]`. |
| `pengeluaranId` | `String` (FK ke `pengeluaran.id`, `onDelete: Cascade`) | Relasi pemilik lampiran. |
| `storageDriver` | `String` | `"local"` atau `"s3"` (memudahkan migrasi lintas driver). |
| `storageKey` | `String @unique` | Object key / relative path pada storage. |
| `originalName` | `String` | Nama file asli dari pengguna (untuk tampilan & download). |
| `mimeType` | `String` | MIME terverifikasi (`image/jpeg`, `application/pdf`, dll.). |
| `sizeBytes` | `Int` | Ukuran biner asli (byte). |
| `sha256` | `String` | Hash SHA-256 biner untuk verifikasi integritas & deteksi kerusakan. |
| `uploadedById` | `String?` (FK ke `users.id`) | Pelaku unggah. |
| `createdAt` | `DateTime @default(now())` | Waktu unggah. |

*(Kolom lama `Pengeluaran.notaUrls` dipertahankan sementara selama fase transisi dual-read, lalu dihapus pada fase akhir setelah verifikasi integritas 100% lulus.)*

### 7.3 Alur Upload, Download, dan Penghapusan Baru
- **Upload:** Validasi ekstensi + ukuran + magic bytes → hitung SHA-256 → `storage.putObject(key, buffer, mimeType)` → simpan baris `LampiranPengeluaran` di DB. Jika insert DB gagal, panggil `storage.deleteObject(key)` sebagai kompensasi agar tidak ada file yatim.
- **Download / Preview (`GET /api/lampiran/[id]`):**
  - Verifikasi `checkApiAuth()` (mengizinkan `ADMIN`, `TEKNISI`, `UNIVERSITAS` yang berstatus `APPROVED` & sesi valid; menolak anonim `401` dan akun non-aktif `403`).
  - Baca metadata dari PostgreSQL → stream biner dari storage → kirim dengan `Content-Type: mimeType`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, dan `Content-Disposition: inline` (untuk gambar/PDF) atau `attachment` (untuk `.doc`/`.docx` atau bila `?download=1`).
- **Delete (`DELETE /api/lampiran/[id]` atau saat `DELETE /api/pengeluaran/[id]`):**
  - Hanya `ADMIN`. Hapus baris metadata di DB terlebih dahulu (dalam transaksi bersama log aktivitas), kemudian hapus objek dari storage (jika penghapusan objek gagal, catat ke log error untuk pembersihan berkala agar DB tidak pernah menunjuk file hilang).

### 7.4 Strategi Migrasi Base64 Lama Tanpa Kehilangan Data (4 Fase)
1. **Fase 1 — Expand (Skema & Dual-Read):** Tambah tabel `LampiranPengeluaran` via migrasi Prisma tanpa menghapus `notaUrls`. Upload baru langsung menulis ke storage + `LampiranPengeluaran`. API baca mengembalikan gabungan `lampiran` baru dan fallback `notaUrls` lama jika masih ada.
2. **Fase 2 — Backfill Terverifikasi (Idempoten):** Jalankan script migrasi (`scripts/migrate-nota-to-storage.ts`) dengan mode `--dry-run` terlebih dahulu:
   - Ambil backup penuh database (`pg_dump`) sebelum eksekusi.
   - Untuk tiap baris `pengeluaran` yang memiliki elemen `data:...;base64,...` pada `notaUrls`: decode Base64 → validasi ukuran & hitung `sha256` → unggah ke storage dengan key unik → baca balik / verifikasi checksum dari storage → simpan metadata ke `LampiranPengeluaran` (skip jika `(pengeluaranId, sha256)` sudah termigrasi).
   - **Jangan mengosongkan `notaUrls` pada fase ini** sampai seluruh file lolos verifikasi.
3. **Fase 3 — Verifikasi Integritas:** Script audit membandingkan jumlah lampiran, memeriksa keberadaan setiap `storageKey` di storage, serta mencocokkan `sizeBytes` dan `sha256` objek di storage terhadap metadata di PostgreSQL (harus 100% cocok, 0 hilang, 0 rusak).
4. **Fase 4 — Cleanup (Setelah Persetujuan):** Kosongkan/hapus kolom `notaUrls` setelah aplikasi terbukti berjalan stabil membaca dari `LampiranPengeluaran` dan backup fase sebelumnya tersimpan aman.

### 7.5 Strategi Rollback Jika Migrasi Gagal
- Karena Fase 1–2 **tidak menghapus atau menimpa `notaUrls`**, jika terjadi kegagalan selama backfill atau pasca-deploy:
  1. Hentikan script migrasi.
  2. Kembalikan pembacaan ke `notaUrls` (atau restore `pg_dump` bila perlu).
  3. Hapus baris `LampiranPengeluaran` dan objek storage hasil proses yang gagal; seluruh data Base64 asli di `notaUrls` tetap 100% utuh.

---

## 8. Daftar Perubahan yang Nantinya Diperlukan (Jika Disetujui)

1. **Skema & Migrasi:** tambah model `LampiranPengeluaran` di `prisma/schema.prisma` + migrasi Prisma (kolom `notaUrls` tetap dipertahankan pada tahap awal).
2. **Layer Storage & Validasi:** buat `lib/storage/` (interface + driver `local` dan/atau `s3`) serta `lib/attachment-validation.ts`.
3. **API Routes:**
   - Baru: `app/api/lampiran/[id]/route.ts` (`GET` stream terautentikasi, `DELETE` khusus Admin).
   - Ubah: `app/api/pengeluaran/route.ts`, `app/api/pengeluaran/[id]/route.ts`, `app/api/pengeluaran/[id]/nota/route.ts`, `app/api/barang/[id]/invoice/route.ts`, dan `app/api/pengeluaran/export/route.ts` (gunakan `select` tanpa `notaUrls`).
4. **Frontend:** sesuaikan `components/features/LaporanManager.tsx`, `components/features/barang/BarangDetailModal.tsx`, `app/universitas/pembelian/page.tsx`, dan `types/index.ts`.
5. **Script & Pengujian:** buat script migrasi backfill + verifikasi integritas, serta perbarui/tambah unit & integration test (termasuk `tests/pengeluaran-input.test.mjs`, `tests/api-user-privacy.test.mjs`, dan `tests/session-access.test.mjs`).

---

## 9. Hal yang Membutuhkan Keputusan / Persetujuan Anda

Sebelum masuk ke implementasi, mohon konfirmasi keputusan untuk 5 hal berikut:

1. **Target driver penyimpanan utama:**
   - **Opsi A (Disarankan):** Abstraksi `AttachmentStorage` dengan driver **S3-compatible** (siap untuk MinIO lokal maupun Cloudflare R2) + driver **local private filesystem** sebagai fallback pengembangan lokal.
   - **Opsi B:** **Local private filesystem** saja terlebih dahulu (tanpa menambah `@aws-sdk/client-s3`), cukup untuk localhost/VPS standalone (tidak cocok untuk Vercel).
   - **Opsi C:** Langsung **Cloudflare R2** (memerlukan akun & bucket R2 yang sudah disiapkan).
2. **Persetujuan migrasi skema Prisma:** apakah Anda menyetujui penambahan model `LampiranPengeluaran` melalui migrasi Prisma baru?
3. **Batas ukuran & jumlah file upload:** apakah batas usulan **maksimal `5 MB` per file** dan **maksimal `5` file per transaksi** sesuai dengan kebutuhan SARPRAS FTI UKSW?
4. **Penghapusan 4 file lama di `public/uploads/nota/`:** apakah sudah dipastikan tidak dipakai lagi sehingga boleh dibersihkan pada tahap implementasi?
5. **Kondisi data di database remote/produksi:** apakah ada data pengeluaran bernota di database produksi yang nantinya wajib dimigrasikan dengan script Fase 2?
