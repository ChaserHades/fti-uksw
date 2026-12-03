# Laporan Implementasi Attachment Storage — Tahap 1 (Fondasi)

Tanggal: 2026-12-02  
Ruang lingkup: **Hanya Tahap 1 (Fondasi Teknis)** — model Prisma `LampiranPengeluaran` + migrasi lokal, Storage Adapter Pattern (`local` & `s3`), utilitas validasi file, konfigurasi environment, dan unit test.  
Batasan yang dipatuhi: tidak mengubah database produksi/Neon, tidak mengubah endpoint pengeluaran maupun frontend, tidak membuat `/api/lampiran/[id]`, tidak menghapus `Pengeluaran.notaUrls`, tidak menyentuh 4 file lama di `public/uploads/nota/`, tidak mengubah `Barang.qrCode`, tidak menjalankan backfill, dan tidak melakukan commit/push/deployment.

---

## 1. Ringkasan Implementasi

1. **Dependensi:** Memasang `@aws-sdk/client-s3@3.1183.0` sesuai persetujuan.
2. **Skema & Migrasi Lokal:** Menambahkan model `LampiranPengeluaran` (`lampiran_pengeluaran`) beserta relasi pada `Pengeluaran` dan `User`, indeks `pengeluaranId`, dan unique constraint `storageKey`. Migrasi murni aditif `20261202073500_add_lampiran_pengeluaran` diterapkan **hanya pada database lokal `localhost:5432/fti_uksw_db`**.
3. **Storage Adapter Pattern (`lib/storage/`):** Interface `AttachmentStorage` (`putObject`, `getObjectStream`, `deleteObject`) dengan `LocalStorageDriver` (private dir di luar `public/`, anti path-traversal) dan `S3StorageDriver` (`@aws-sdk/client-s3`, mendukung custom endpoint & `forcePathStyle` untuk Cloudflare R2 / MinIO, serta injectable mock client untuk pengujian).
4. **Utilitas Validasi File (`lib/attachment-validation.ts`):** Batas 5 MB/file, maks 5 file/transaksi, validasi ekstensi, validasi magic bytes (JPEG, PNG, GIF, WEBP, PDF, DOC, DOCX), mapping MIME akurat termasuk DOCX (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`), pemeriksaan MIME browser vs ekstensi, dan komputasi SHA-256.
5. **Pengujian & Verifikasi:** Seluruh pemeriksaan TypeScript, production build (tanpa `ignoreBuildErrors`), 17 unit test baru Stage 1, 27 test White-Box, dan 119 test regresi Node lulus 100%.

---

## 2. Struktur Folder dan File Baru

```text
lib/
├── attachment-validation.ts          # Validasi ukuran, jumlah, ekstensi, MIME, magic bytes, SHA-256
└── storage/
    ├── types.ts                      # Interface AttachmentStorage & hierarki error storage
    ├── config.ts                     # Loader & validasi environment variable storage
    ├── key.ts                        # Generator storage key sistem & validator anti path-traversal
    ├── local-driver.ts               # LocalStorageDriver (private dir di luar public/)
    ├── s3-driver.ts                  # S3StorageDriver (@aws-sdk/client-s3, R2/MinIO/S3)
    └── index.ts                      # Factory createAttachmentStorage / getAttachmentStorage & ekspor

prisma/
└── migrations/
    └── 20261202073500_add_lampiran_pengeluaran/
        └── migration.sql             # Migrasi aditif CREATE TABLE lampiran_pengeluaran + index + FK

tests/
└── whitebox/
    └── attachment-storage.test.ts    # 17 unit test Stage 1 (config, key, local, S3 mock, validasi)
```

---

## 3. Penjelasan Storage Adapter Pattern

- **Interface (`lib/storage/types.ts`):** `AttachmentStorage` mendefinisikan tiga operasi inti yang seragam untuk semua driver:
  - `putObject(input: PutObjectInput): Promise<PutObjectResult>`
  - `getObjectStream(key: string): Promise<GetObjectStreamResult>`
  - `deleteObject(key: string): Promise<void>`
- **Hierarki Error Terstruktur:** `StorageError` (induk), `StorageConfigError`, `StoragePathError`, dan `StorageNotFoundError` — memisahkan kegagalan konfigurasi, pelanggaran path, dan objek tidak ditemukan tanpa membocorkan credential.
- **Factory (`lib/storage/index.ts`):** `createAttachmentStorage(config?, s3ClientOverride?)` memilih `LocalStorageDriver` atau `S3StorageDriver` berdasarkan `STORAGE_DRIVER`, sehingga layer API pada Tahap 2 cukup bergantung pada interface `AttachmentStorage`.
- **Storage Key Sistem (`lib/storage/key.ts`):** `buildAttachmentStorageKey` menghasilkan key deterministik `pengeluaran/{YYYY}/{MM}/{pengeluaranId}/{attachmentId}.{ext}` dan tidak pernah memakai nama file asli pengguna sebagai path.

---

## 4. Penjelasan Local dan S3 Driver

### 4.1 `LocalStorageDriver` (`lib/storage/local-driver.ts`)
- Menyimpan file di direktori private di luar `public/` (default `./storage/private`, ditambahkan ke `.gitignore`).
- Konstruktor secara eksplisit **menolak** `rootDir` yang sama dengan atau berada di dalam `public/` (`StorageConfigError`).
- Setiap operasi (`putObject`, `getObjectStream`, `deleteObject`) melewati `validateStorageKey` dan verifikasi batas direktori `path.resolve` (`isInsideDirectory`), sehingga pola `../`, absolute path, backslash, maupun null byte ditolak (`StoragePathError`).
- `getObjectStream` mengembalikan Node `Readable` stream (dan `StorageNotFoundError` untuk `ENOENT`); `deleteObject` bersifat idempoten untuk file yang sudah tidak ada.

### 4.2 `S3StorageDriver` (`lib/storage/s3-driver.ts`)
- Menggunakan `@aws-sdk/client-s3` (`PutObjectCommand`, `GetObjectCommand`, `DeleteObjectCommand`).
- Mendukung `endpoint` custom dan `forcePathStyle` untuk kompatibilitas Cloudflare R2, MinIO, dan AWS S3.
- Kredensial hanya dibaca melalui `loadStorageConfig` dari environment variable; tidak pernah hardcoded dan tidak pernah dicetak ke log atau pesan error.
- Menerima `clientOverride` pada konstruktor sehingga seluruh operasi S3 dapat diuji dengan mock tanpa koneksi jaringan atau bucket produksi.

---

## 5. Daftar Environment Variable

Didokumentasikan pada `.env.example` (tidak mengubah `.env` produksi maupun Vercel):

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `STORAGE_DRIVER` | Opsional | `"local"` | Driver aktif: `"local"` atau `"s3"`. |
| `STORAGE_LOCAL_ROOT` | Jika `local` | `"./storage/private"` | Direktori private penyimpanan lokal (wajib di luar `public/`). |
| `S3_ENDPOINT` | Opsional (wajib untuk R2/MinIO) | `""` | Custom endpoint S3-compatible (mis. URL R2 atau MinIO). |
| `S3_REGION` | Opsional | `"auto"` | Region S3 / `"auto"` untuk Cloudflare R2. |
| `S3_BUCKET` | Jika `s3` | `""` | Nama bucket private target. |
| `S3_ACCESS_KEY_ID` | Jika `s3` | `""` | Access Key ID bucket (hanya dari env, jangan di-commit). |
| `S3_SECRET_ACCESS_KEY` | Jika `s3` | `""` | Secret Access Key bucket (hanya dari env, jangan di-commit). |
| `S3_FORCE_PATH_STYLE` | Opsional | `"false"` | `"true"` untuk MinIO/S3 path-style; `"false"` untuk virtual-hosted style. |

---

## 6. Perubahan Prisma Schema dan Migration

- **Model baru (`prisma/schema.prisma`):** `LampiranPengeluaran` (`@@map("lampiran_pengeluaran")`) dengan field: `id`, `pengeluaranId`, `storageDriver`, `storageKey` (`@unique`), `originalName`, `mimeType`, `sizeBytes`, `sha256`, `uploadedById` (nullable), `createdAt`, relasi `pengeluaran` (`onDelete: Cascade`), relasi `uploadedBy` (`onDelete: SetNull`), dan `@@index([pengeluaranId])`.
- **Relasi tambahan:** `Pengeluaran.lampiran` dan `User.lampiranPengeluaran`. `Pengeluaran.notaUrls` dan seluruh field lama dipertahankan utuh.
- **Migrasi lokal (`20261202073500_add_lampiran_pengeluaran`):** Murni aditif (`CREATE TABLE`, `CREATE UNIQUE INDEX`, `CREATE INDEX`, `ADD CONSTRAINT`).
- **Verifikasi database lokal (`localhost:5432/fti_uksw_db`):**
  - `npx prisma migrate deploy`: **exit `0`** (`9` migrasi terpasang, `10` tabel di skema `public`).
  - Data existing tetap 100% utuh: `users=4`, `barang=981`, `peminjaman=3`, `pengeluaran=0`, `lampiran=0`.
  - 4 file lama di `public/uploads/nota/`: **4/4 utuh**.

---

## 7. Hasil Pengujian & Verifikasi

| Pemeriksaan | Perintah | Status | Detail |
|---|---|---|---|
| **TypeScript Check** | `npx tsc --noEmit --incremental false --pretty false` | **LULUS (`exit 0`)** | `0` diagnostic error pada seluruh proyek. |
| **Production Build** | `bun run build` | **LULUS (`exit 0`)** | Prisma Client `7.9.1` generated (`104ms`), Compiled `4.0s`, **`Running TypeScript` `8.8s` (0 error tanpa `ignoreBuildErrors`)**, `37/37` static pages (`545ms`). |
| **Vitest Unit Tests** | `bunx vitest run --reporter=verbose` | **44/44 PASS** | `tests/whitebox/attachment-storage.test.ts` (**17/17 PASS**) + `tests/whitebox/peminjaman-route.test.ts` (**27/27 PASS**). |
| **Node Regression Tests** | `node --test tests/*.test.mjs` | **119/119 PASS** | Seluruh tes privasi, deadline, input peminjaman/pengeluaran, dan sesi lulus (`0` fail). |

### Cakupan 17 Unit Test Stage 1 (`tests/whitebox/attachment-storage.test.ts`)
- Config & Adapter Factory (4 tes): default `local`, driver invalid, S3 config tidak lengkap, instansiasi `LocalStorageDriver` & `S3StorageDriver`.
- Storage Key & Path Traversal (2 tes): format key sistem, penolakan 9 variasi path traversal & karakter terlarang.
- Local Storage Driver (3 tes): penolakan root di `public/`, siklus upload → read stream identik → delete idempoten, penolakan path traversal pada put/get/delete.
- S3 Storage Driver Mock (3 tes): `PutObjectCommand`/`GetObjectCommand`/`DeleteObjectCommand` tanpa jaringan, pemetaan `NoSuchKey` → `StorageNotFoundError`, penolakan path traversal sebelum memanggil client.
- Validasi File (5 tes): 8 ekstensi valid termasuk MIME DOCX akurat, penolakan file `> 5 MB`, penolakan `> 5` file per transaksi (termasuk memperhitungkan `existingCount`), penolakan mismatch ekstensi vs magic bytes (PDF disamarkan `.png`, HTML disamarkan `.pdf`), dan verifikasi hash SHA-256.

---

## 8. Daftar File yang Diubah dan Dibuat

- **Dibuat (9 file):**
  - `prisma/migrations/20261202073500_add_lampiran_pengeluaran/migration.sql`
  - `lib/storage/types.ts`
  - `lib/storage/config.ts`
  - `lib/storage/key.ts`
  - `lib/storage/local-driver.ts`
  - `lib/storage/s3-driver.ts`
  - `lib/storage/index.ts`
  - `lib/attachment-validation.ts`
  - `tests/whitebox/attachment-storage.test.ts`
- **Diubah (5 file):**
  - `prisma/schema.prisma` (menambah model `LampiranPengeluaran` + relasi)
  - `.env.example` (menambah dokumentasi env storage)
  - `.gitignore` (menambah `/storage/`)
  - `package.json` & `bun.lock` (penambahan `@aws-sdk/client-s3@3.1183.0`)

---

## 9. Risiko, Keterbatasan, & Temuan Tambahan (Di Luar Stage 1)

1. **Temuan drift enum `Role` (dicatat tanpa diubah):** Saat menjalankan `prisma migrate dev --create-only`, terdeteksi bahwa migrasi lama `20261002072806_add_superadmin_role` menambahkan nilai `SUPERADMIN` pada enum `Role` di PostgreSQL, sedangkan `prisma/schema.prisma` hanya memuat `ADMIN`, `TEKNISI`, `UNIVERSITAS`. Agar tidak mengubah enum `Role` di luar cakupan Stage 1, migrasi `20261202073500_add_lampiran_pengeluaran` dibuat secara aditif khusus untuk tabel `lampiran_pengeluaran` dan diterapkan dengan `prisma migrate deploy`.
2. **Validasi signature `.docx`:** Memverifikasi header kontainer ZIP (`PK\x03\x04`), bukan inspeksi XML internal OOXML atau pemindaian antivirus/macro.
3. **Driver S3 belum diuji ke bucket live:** Sesuai batasan Stage 1, pengujian S3 dilakukan sepenuhnya dengan mock client tanpa koneksi ke bucket produksi/Cloudflare R2.

---

## 10. Pekerjaan di Luar Stage 1 (Belum Dilakukan)

- Pembuatan endpoint terautentikasi `GET/DELETE /api/lampiran/[id]`.
- Integrasi `AttachmentStorage` & `LampiranPengeluaran` ke `POST/PUT /api/pengeluaran`, `POST/DELETE /api/pengeluaran/[id]/nota`, `GET /api/pengeluaran`, `GET /api/barang/[id]/invoice`, dan `GET /api/pengeluaran/export`.
- Pembaruan komponen frontend (`LaporanManager.tsx`, `BarangDetailModal.tsx`, `app/universitas/pembelian/page.tsx`).
- Script backfill migrasi Base64 → Object Storage dan penghapusan `Pengeluaran.notaUrls` / 4 file lama di `public/uploads/nota/`.
- Konfigurasi bucket produksi (Cloudflare R2 / MinIO), volume Docker, serta deployment/commit/push.
