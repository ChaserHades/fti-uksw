# Laporan Audit Arsitektur Sistem — SARPRAS FTI UKSW

**Tanggal Audit:** 2026-12-02  
**Sifat Pekerjaan:** Audit *Read-Only* terhadap kode sumber, skema Prisma, konfigurasi environment template, dan dokumentasi arsitektur lama (tanpa mengubah kode aplikasi, skema, migrasi, database, `.env`, maupun dokumen Word TTU).

---

## 1. Ringkasan Eksekutif

Audit langsung terhadap kode sumber proyek membuktikan bahwa arsitektur sistem manajemen aset SARPRAS FTI UKSW telah berevolusi secara mendasar dibandingkan diagram arsitektur lama pada `docs/Alur_Sistem.md` (Bagian 1, baris 29–88) dan `docs/Laporan_Kerja.md` (Bagian 2, baris 32–60):

1. **Penghapusan asumsi `Middleware` fiktif:** Diagram lama menggambarkan lapisan Next.js `Middleware` di edge, padahal repositori **tidak memiliki** berkas `middleware.ts` maupun `proxy.ts`. Proteksi akses aktual diterapkan pada **Server Component Layouts** (`requireRole()` / `requireAuth()` di `lib/auth.ts`) serta **API Route Handlers & Server Actions** (`checkApiAuth()` + verifikasi `sessionVersion` terhadap PostgreSQL di `lib/session.ts`).
2. **Penambahan arsitektur Storage Adapter Pattern untuk lampiran pengeluaran:** Sistem kini memiliki abstraksi penyimpanan `AttachmentStorage` (`lib/storage/`), driver filesystem privat lokal (`LocalStorageDriver` di luar `public/`), driver object storage S3-compatible (`S3StorageDriver` via `@aws-sdk/client-s3`), lapisan validasi & orkestrasi `lib/attachment-validation.ts` + `lib/lampiran-service.ts`, streaming terautentikasi `GET /api/lampiran/[id]`, penghapusan 3 fase *retryable* (`ACTIVE` → `PENDING_DELETE` → hard delete), pembersihan ulang (`POST /api/lampiran/cleanup` & `GET /api/cron/purge-expired`), serta jalur baca transisi terautentikasi untuk lampiran Base64 lama (`GET /api/pengeluaran/[id]/nota/[index]`).
3. **Pemisahan tegas antara implementasi terverifikasi lokal vs komponen yang belum dikonfigurasi/terverifikasi di produksi:** `LocalStorageDriver` dan database lokal `fti_uksw_db` telah terverifikasi penuh melalui pengujian unit dan integrasi PostgreSQL riil, sedangkan `S3StorageDriver` baru teruji melalui *mock client* (belum terhubung ke bucket produksi/staging live) dan database produksi/Vercel environment belum terverifikasi dari lingkungan lokal.

---

## 2. Hasil Audit per Lapisan Sistem (Bukti Kode Aktual)

### 2.1. Struktur Aplikasi Next.js & Header Keamanan
- **Framework:** Next.js `16.2.6` (App Router, `output: "standalone"`), React `19.2.4`, TypeScript `^5` (`package.json:18-52`, `next.config.ts:4-9`).
- **Header Keamanan HTTP Global (`next.config.ts:18-37`):**
  - `/api/:path*`: `Cache-Control: no-store, max-age=0`.
  - Seluruh route (`/(.*)`): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security`, dan `Permissions-Policy: camera=self, microphone=(), geolocation=()`.
- **Catatan Penting:** Tidak ditemukan berkas `middleware.ts` atau `proxy.ts` di root maupun direktori `app/`.

### 2.2. Frontend, Halaman, & Komponen Fitur
- **Halaman Publik & Status Akun (`app/`):** `/`, `/login`, `/register`, `/pending`, `/rejected`, `/force-change-password`, `/unauthorized`.
- **Halaman Terproteksi Berbasis Peran (`app/`):**
  - **Admin (`app/admin/layout.tsx:19-20` — `requireRole("ADMIN")`):** `/admin/dashboard`, `/admin/manajemen`, `/admin/tim`.
  - **Teknisi (`app/petugas/layout.tsx:17-18` — `requireRole("TEKNISI", "ADMIN")`):** `/petugas/dashboard`, `/petugas/manajemen`.
  - **Universitas (`app/universitas/layout.tsx:15-16` — `requireRole("UNIVERSITAS", "ADMIN")`):** `/universitas/dashboard`, `/universitas/manajemen`, `/universitas/barang`, `/universitas/pembelian`.
- **Komponen Fitur Lampiran & Operasional (`components/features/`):**
  - `LaporanManager.tsx` (baris 75–78, 144, 215, 250, 271, 505–514, 717, 827): mengunggah `multipart/form-data` ke `/api/pengeluaran`, `/api/pengeluaran/[id]`, dan `/api/pengeluaran/[id]/nota`; menampilkan preview/unduh melalui URL terautentikasi `/api/lampiran/[id]` (dan fallback `/api/pengeluaran/[id]/nota/[index]` untuk data legacy); menghapus lampiran baru melalui `DELETE /api/lampiran/[id]`.
  - `BarangDetailModal.tsx` (baris 182–184) & `app/universitas/pembelian/page.tsx` (baris 29, 131–133): membaca array metadata `lampiran` aman tanpa memproses string Base64 mentah di respons JSON.
  - Komponen operasional lain: `BarangManager.tsx`, `PinjamManager.tsx`, `RiwayatManager.tsx`, `RuanganManager.tsx`, `LogAktivitasView.tsx`, `RecentlyDeletedView.tsx`, `UnifiedExportModal.tsx`.

### 2.3. Autentikasi, Server Actions, & Otorisasi RBAC
- **Server Actions (`actions/auth.ts`, `actions/verifikasi.ts`):**
  - `loginAction`, `registerAction`, `changePasswordAction` (memakai `bcryptjs` + pembaruan bersyarat `sessionVersion: { increment: 1 }` untuk pencabutan sesi lintas perangkat), `logoutAction` (`actions/auth.ts:21-134`), dan `verifikasiUserAction` (`actions/verifikasi.ts:7-33`).
- **Manajemen Sesi (`lib/session.ts:21-78`):**
  - Cookie `fti_session` (`httpOnly`, `sameSite: "lax"`, `secure` saat production, masa berlaku 7 hari) bertanda tangan JWT `HS256` via `jose`.
  - `getSession()` (`lib/session.ts:38-73`) memverifikasi tanda tangan/masa berlaku/struktur JWT lalu **selalu membaca ulang** profil aktual user dari PostgreSQL (`id`, `email`, `name`, `role`, `statusVerifikasi`, `mustChangePassword`, `sessionVersion`) dan menolak sesi apabila `user.sessionVersion !== payload.sessionVersion`.
- **Penjaga Akses Terpusat (`lib/auth.ts:5-32`):**
  - `requireAuth()` & `requireRole(...roles)` untuk Server Components (redirect ke `/login`, `/pending`, `/rejected`, `/force-change-password`, atau `/unauthorized`).
  - `checkApiAuth()` untuk API Route Handlers (mengembalikan `401` bila sesi tidak valid, `403` bila `PENDING`/`REJECTED`/`mustChangePassword`).
- **Otorisasi Lampiran & Pengeluaran (`lib/lampiran-service.ts:18-19,80-86`):**
  - Baca (`canReadPengeluaran`): `ADMIN`, `TEKNISI`, `UNIVERSITAS`.
  - Mutasi & Cleanup (`canMutatePengeluaran`): khusus `ADMIN`.
- **Privasi Profil (`lib/public-user.ts`):** Menghilangkan hash `password` dan field sensitif dari seluruh respons JSON & ekspor.

### 2.4. API Routes / Backend (`app/api/**`)
Terdapat **36 berkas route handler** (terdiri atas **49 handler terproteksi sesi** yang teruji otomatis di `tests/session-access.test.mjs`, ditambah `POST /api/auth/register` dan `GET /api/cron/purge-expired` berbasis `CRON_SECRET`):
- **Aset, Master, & QR Code:** `/api/barang`, `/api/barang/[id]`, `/api/barang/[id]/restore`, `/api/barang/[id]/hard-delete`, `/api/barang/[id]/invoice`, `/api/barang/[id]/qr`, `/api/barang/qr-bulk`, `/api/barang/recovery`, `/api/barang/pembelian-ke`, `/api/barang/unprinted-count`, `/api/barang/import`, `/api/barang/import/preview`, `/api/barang/export`, `/api/kategori`, `/api/kategori/[id]`, `/api/ruangan`, `/api/ruangan/[id]`.
- **Peminjaman (Concurrency-Safe):** `/api/peminjaman` (`POST` klaim atomik `updateMany` + `$transaction`), `/api/peminjaman/[id]/kembali` (`POST` klaim atomik `status: "AKTIF"` + `$transaction`), `/api/peminjaman/export`.
- **Pengeluaran & Lampiran:** `/api/pengeluaran`, `/api/pengeluaran/[id]`, `/api/pengeluaran/candidates`, `/api/pengeluaran/export`, `/api/pengeluaran/[id]/nota`, `/api/pengeluaran/[id]/nota/[index]` (legacy Base64 streaming), `/api/lampiran/[id]` (`GET` streaming & `DELETE` 3-fase), `/api/lampiran/cleanup` (`POST` retry ADMIN).
- **Dashboard, Audit, User, & Cron:** `/api/dashboard/stats`, `/api/log`, `/api/me`, `/api/users`, `/api/users/[id]`, `/api/users/[id]/reset-password`, `/api/cron/purge-expired` (purge aset kadaluarsa + `retryPendingAttachmentDeletions`).
- **Utilitas Terpisah:** Impor pratinjau Excel menggunakan `exceljs` (`lib/excel-parser.ts:1` dipanggil oleh `app/api/barang/import/preview/route.ts:3`), ekspor CSV/XLSX menggunakan `xlsx` pada `API_CORE` (`app/api/barang/export/route.ts:4`, `app/api/peminjaman/export/route.ts:4`) dan `API_EXP` (`app/api/pengeluaran/export/route.ts:4`), validasi skema menggunakan `zod` pada `API_CORE` (`lib/peminjaman-input.ts:1`, `app/api/auth/register/route.ts:5`) dan `API_EXP` (`lib/pengeluaran-input.ts:1`), serta pembuatan QR Code aset menggunakan `qrcode` pada `API_CORE` (`app/api/barang/[id]/qr/route.ts:5`, `app/api/barang/qr-bulk/route.ts:4`, menyimpan cache Data URL pada `Barang.qrCode` — **bukan** bagian dari sistem penyimpanan lampiran).
- **Catatan Cron Endpoint:** Endpoint `GET /api/cron/purge-expired` (berbasis `CRON_SECRET`) tersedia di kode aplikasi dan teruji pada lingkungan lokal, tetapi **jadwal cron produksi belum diverifikasi** sehingga tidak dinyatakan sudah berjalan aktif di produksi.

### 2.5. Prisma ORM & PostgreSQL
- **Konfigurasi Klien (`lib/prisma.ts:1-15`):** Menggunakan Prisma Client `7.9.1` (`generated/prisma/client`) dengan driver adapter `@prisma/adapter-pg` (`PrismaPg`) dan `DATABASE_URL`.
- **Struktur Basis Data (`prisma/schema.prisma`, 10 migrasi):** 9 model domain (`User`, `Kategori`, `Ruangan`, `Barang`, `Peminjaman`, `Pengeluaran`, `KelompokPembelian`, `LogAktivitas`, `LampiranPengeluaran`) dan 11 Foreign Key (seluruhnya 1:N).
- **Keterbatasan Verifikasi Database:** Database lokal `localhost:5432/fti_uksw_db` telah terverifikasi penuh; database produksi (Neon/Vercel) **belum terverifikasi** pada tahap ini.

### 2.6. Modul Penyimpanan Lampiran (`lib/storage/`) & Konfigurasi Environment
- **Kontrak Abstraksi (`lib/storage/types.ts`):** Interface `AttachmentStorage` dengan metode `putObject`, `getObjectStream`, `deleteObject` serta kelas error terstruktur (`StorageError`, `StorageConfigError`, `StoragePathError`, `StorageNotFoundError`).
- **Factory & Cache (`lib/storage/index.ts:22-43`):** `createAttachmentStorage()` dan `getAttachmentStorage()` memilih driver berdasarkan `loadStorageConfig()`.
- **Konfigurasi Environment (`lib/storage/config.ts:31-83`, `.env.example:15-26`):**
  - `STORAGE_DRIVER`: `"local"` (default) atau `"s3"`.
  - Mode `local`: `STORAGE_LOCAL_ROOT` (default `./storage/private`).
  - Mode `s3`: wajib `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`; opsional `S3_ENDPOINT`, `S3_REGION` (default `"auto"`), `S3_FORCE_PATH_STYLE` (default `false`).
- **Pembangkitan & Validasi Key (`lib/storage/key.ts`):** Format terstruktur `pengeluaran/{YYYY}/{MM}/{pengeluaranId}/{attachmentId}.{ext}`, menolak `..`, backslash, null byte, dan karakter terlarang.
- **Local Private Storage (`lib/storage/local-driver.ts:25-112`):**
  - Menolak direktori root di dalam `public/` (`StorageConfigError`, baris 36–43) dan memvalidasi path agar tidak keluar dari `rootDir` (`StoragePathError`, baris 48–55).
  - Operasi `deleteObject` idempoten terhadap `ENOENT` (baris 103–106).
  - **Status:** Terimplementasi dan terverifikasi pada pengujian lokal & integrasi end-to-end.
- **S3-Compatible Storage Driver (`lib/storage/s3-driver.ts:63-156`):**
  - Menggunakan `@aws-sdk/client-s3` (`PutObjectCommand`, `GetObjectCommand`, `DeleteObjectCommand`) sehingga kompatibel dengan Cloudflare R2, MinIO, dan AWS S3.
  - Memetakan `NoSuchKey`/`404` ke `StorageNotFoundError` pada `getObjectStream` dan idempoten pada `deleteObject` (baris 128–130, 147–149).
  - **Status:** Terimplementasi di kode dan teruji terhadap *mock client* (`tests/whitebox/attachment-storage.test.ts`); **belum terkonfigurasi dan belum terhubung ke bucket produksi/staging live**.

### 2.7. Layanan Lampiran (`lib/lampiran-service.ts` & `lib/attachment-validation.ts`)
- **Validasi File (`lib/attachment-validation.ts:4-120`):** Batas 5 MB/file, maks 5 file/transaksi (termasuk lampiran aktif existing & legacy `notaUrls`), ekstensi `jpg/jpeg/png/gif/webp/pdf/doc/docx`, pemeriksaan *magic bytes* (mencegah MIME/ekstensi spoofing), penetapan MIME akurat termasuk DOCX, dan hashing `SHA-256`.
- **Upload Staging & Kompensasi (`lib/lampiran-service.ts:294-370`):** `stageAttachmentsToStorage()` mengunggah file sebelum commit DB; bila gagal di tengah batch atau insert DB gagal, `compensateUploadedObjects()` menghapus objek yang terlanjur diunggah agar tidak menjadi *orphan object*.
- **Serialisasi Aman (`lib/lampiran-service.ts:220-272`):** `serializePengeluaranResponse()` menghapus string Base64 mentah dari `notaUrls`, menghilangkan `storageKey` dan `sha256`, hanya menampilkan lampiran `ACTIVE`, dan memetakan URL aman `/api/lampiran/[id]` (modern) serta `/api/pengeluaran/[id]/nota/[index]` (legacy).
- **Streaming Terautentikasi (`lib/lampiran-service.ts:88-140`, `app/api/lampiran/[id]/route.ts:18-65`):** Memvalidasi sesi, RBAC, `status === "ACTIVE"`, dan eksistensi `pengeluaran` induk, lalu mengalirkan byte langsung dari storage dengan header `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, dan `Content-Disposition` tersanitasi anti-CRLF injection.
- **Pembacaan Base64 Legacy (`app/api/pengeluaran/[id]/nota/[index]/route.ts:17-52`):** Tetap tersedia selama masa transisi; memvalidasi sesi & RBAC, mendekode Data URL di server (`decodeLegacyNotaDataUrl`), lalu mengalirkannya dengan header keamanan yang sama tanpa mengubah isi `Pengeluaran.notaUrls`.
- **Penghapusan 3 Fase & Retry (`lib/lampiran-service.ts:446-942`):**
  - Fase 1 (`$transaction`): klaim kondisional `ACTIVE` → `PENDING_DELETE` + `LogAktivitas` (rollback penuh jika log gagal; duplikat bersamaan ditolak `409`).
  - Fase 2: `deleteStorageObjectWithRetry()` (idempoten; jika gagal, simpan `deleteError` tersanitasi dan return `502` retryable).
  - Fase 3 (`$transaction`): hapus baris metadata DB (jika gagal, status tetap `PENDING_DELETE` — tidak kembali ke `ACTIVE` — dan return `500` retryable).
  - Retry otomatis/manual melalui `retryPendingAttachmentDeletions()` yang dipanggil oleh `POST /api/lampiran/cleanup` (`ADMIN`) dan `GET /api/cron/purge-expired` (`CRON_SECRET`).

---

## 3. Matriks Status Verifikasi Komponen

| Komponen Arsitektur | Status Implementasi | Status Verifikasi | Catatan |
| --- | --- | --- | --- |
| Browser & Next.js 16 App Router UI (React 19) | **Tersedia** | **Terverifikasi Lokal** | Build produksi (`bun run build`) & 38 halaman terkompilasi. |
| Server Component Layout Guards & Server Actions | **Tersedia** | **Terverifikasi Lokal** | `requireRole()` di 3 layout + `actions/auth.ts`, `actions/verifikasi.ts`; 119 test Node lulus. |
| Auth JWT (`jose`) + DB `sessionVersion` + RBAC | **Tersedia** | **Terverifikasi Lokal** | Teruji pada seluruh 49 protected API handlers (`tests/session-access.test.mjs`). |
| API Route Handlers (`app/api/**`) | **Tersedia** | **Terverifikasi Lokal** | 36 file route; teruji melalui Vitest (70 test) & integrasi HTTP+PG (28 test). |
| Prisma Client 7.9.1 + `@prisma/adapter-pg` | **Tersedia** | **Terverifikasi Lokal** | `npx tsc --noEmit` & integrasi PostgreSQL lokal lulus. |
| PostgreSQL Lokal (`fti_uksw_db` & temp DB uji) | **Aktif Lokal** | **Terverifikasi Lokal** | 9 tabel domain, 10 migrasi terpasang, data utuh. |
| Storage Adapter Pattern (`lib/storage/`) | **Tersedia** | **Terverifikasi Lokal** | Interface, config loader, key validator, & factory teruji penuh. |
| `LocalStorageDriver` (`./storage/private`) | **Aktif Lokal** | **Terverifikasi Lokal** | Teruji unit + integrasi end-to-end (upload, stream, delete 3-fase, anti-traversal). |
| `S3StorageDriver` (`@aws-sdk/client-s3`) | **Tersedia di Kode** | **Teruji Mock Saja (Belum Aktif di Produksi)** | Belum ada bucket produksi/staging live yang terhubung atau teruji jaringan nyata. |
| Authenticated Streaming (`/api/lampiran/[id]`) | **Tersedia** | **Terverifikasi Lokal** | Header keamanan, RBAC, anti-injection, dan isolasi `PENDING_DELETE` teruji. |
| Legacy Base64 Read (`/api/pengeluaran/[id]/nota/[index]`) | **Tersedia (Transisi)** | **Terverifikasi Lokal** | Membaca `Pengeluaran.notaUrls` secara terautentikasi; 4 file lama di `public/uploads/nota/` tetap utuh. |
| QR Code Aset (`Barang.qrCode` via `/api/barang/[id]/qr`) | **Tersedia (Terpisah)** | **Terverifikasi Lokal** | Cache Data URL regenerable; **tidak** termasuk migrasi lampiran. |
| Database Produksi (Neon/Vercel) & Env Produksi | **Belum Diverifikasi** | **Belum Dapat Diverifikasi** | Tidak diakses sesuai batasan; konfigurasi Vercel & keberadaan DB produksi lain di luar cakupan audit lokal. |
| Bucket S3/R2/MinIO Produksi & Jadwal Cron Produksi | **Belum Dikonfigurasi** | **Belum Dapat Diverifikasi** | Menunggu persetujuan penyediaan bucket, kredensial IAM, & `CRON_SECRET` produksi. |
| Google OAuth / SSO & Hosting Cloudflare | **Belum Diimplementasikan** | **Belum Tersedia** | Hanya placeholder variabel di `.env.example`; belum ada route OAuth Google di `app/api/auth/`. |
| Stage 3 Backfill Lampiran Base64 → Storage | **Belum Dijalankan** | **Menunggu Persetujuan** | Tidak termasuk lingkup tahap audit ini. |

---

## 4. Kesimpulan Audit Arsitektur

Dokumentasi arsitektur lama (`docs/Alur_Sistem.md` dan `docs/Laporan_Kerja.md`) **sudah tidak akurat** terhadap kondisi sistem saat ini karena masih menampilkan `Middleware` yang tidak ada, belum memuat arsitektur penyimpanan lampiran berbasis Storage Adapter Pattern (`LocalStorageDriver` & `S3StorageDriver`), belum menggambarkan jalur streaming terautentikasi, penghapusan 3 fase *retryable*, maupun jalur baca transisi Base64 legacy, serta belum membedakan library impor (`exceljs`) dan ekspor (`xlsx`) maupun Server Actions. Pembaruan diagram dituangkan pada [ARCHITECTURE_UPDATED.md](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_UPDATED.md), [ARCHITECTURE_UPDATED.mmd](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_UPDATED.mmd), dan [ARCHITECTURE_CHANGELOG.md](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_CHANGELOG.md).
