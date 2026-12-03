# PRE-PUSH AUDIT REPORT — SARPRAS FTI UKSW

**Tanggal Audit:** 2026-12-03 (lanjutan audit 2026-12-02)  
**Branch Aktif:** `staging` (`17117ae`, tracking `origin/staging`)  
**Sifat Audit:** *Read-Only* — tidak ada commit, push, deployment, perubahan kode, migrasi, perubahan database, perubahan `.env`, ataupun penghapusan file yang dilakukan.

---

## 1. Executive Summary

Audit pra-push dilakukan terhadap seluruh **84 perubahan aktual** (`33` berkas *modified*, `51` berkas *untracked*, `0` *staged*, `0` *deleted*) pada working tree branch `staging`.

Secara teknis, **kode aplikasi inti, skema & migrasi lokal, mekanisme concurrency peminjaman/pengembalian, arsitektur Attachment Storage Stage 1–2 + 3-phase retryable deletion, TypeScript check (`0 error`), production build (`PASS`), Vitest (`70/70 PASS`), Node security/input tests (`119/119 PASS`), serta validasi ERD & diagram Arsitektur Mermaid semuanya LULUS (`PASS`)**.

Namun, audit menemukan **2 isu kritis (`FAIL`)** dan beberapa **peringatan (`WARNING`)** yang membuat working tree saat ini **belum aman jika langsung di-`git add .` dan di-push mentah**:

1. **`FAIL` — Inkonsistensi Tracking Parsial `generated/prisma/`:** 8 file `generated/prisma/*` berstatus `M` (terlacak dari commit lama), sementara file model baru `generated/prisma/models/LampiranPengeluaran.ts` dan `KelompokPembelian.ts` diabaikan (`!!`) oleh aturan `/generated/` di `.gitignore`. Jika 8 file `M` tersebut di-commit, `generated/prisma/models.ts` akan mengekspor file yang tidak ikut masuk ke Git.
2. **`FAIL` — Pengungkapan Hostname Endpoint Database Neon & Path Backup Lokal di Laporan:** `ATTACHMENT_PREIMPLEMENTATION_REPORT.md` (baris 26 & 113) mencantumkan hostname endpoint Neon asli (`<redacted-neon-host>:5432`) dan path absolut mesin lokal (`<external-backup-dir>/...`). Meskipun tanpa kredensial/password, informasi infrastruktur tersebut sebaiknya disamarkan (*redact*) sebelum di-push ke GitHub.
3. **`WARNING` — Berkas Lokal/Parsial & Lint:** `.vscode/settings.json` (setelan IDE lokal Python), `Dokumentasi_TTU3/` (6 dari 14 screenshot gagal *timeout* pada run 2026-11-19), perubahan whitespace kosmetik di `RiwayatManager.tsx`, penghapusan 1 baris `eslint-disable` di `app/api/peminjaman/route.ts`, serta `bun run lint` gagal (`104 errors, 65 warnings` total repo; `16 errors, 6 warnings` pada berkas tersentuh).

**Keputusan Akhir:** **`NOT READY TO PUSH`** (sebelum 2 isu `FAIL` diselesaikan dan berkas lokal/parsial disaring dari staging area).

---

## 2. Git Repository Status

**Status Bagian:** `WARNING`

| Parameter | Hasil Aktual |
| --- | --- |
| Branch aktif | `staging` |
| Remote tracking branch | `origin/staging` (`https://github.com/ChaserHades/fti-uksw.git`) |
| Commit HEAD | `17117ae` (`chore: remove outdated documentation`) |
| Posisi lokal vs `origin/staging` | Sejajar pada `17117ae` (`0 ahead`, `0 behind` terhadap ref lokal; pembaruan remote live di GitHub berstatus `NOT VERIFIED` karena `git fetch` tidak dijalankan) |
| Total perubahan working tree | **84 berkas** (cocok 100% dengan tampilan Source Control VS Code ~84) |
| Modified (`M`, unstaged) | **33 berkas** (`+2.110 / -579` baris) |
| Untracked (`??`) | **51 berkas** |
| Staged (`git diff --cached`) | **0 berkas** (belum ada yang masuk staging area) |
| Deleted / Renamed | **0 berkas** (tidak ada file penting yang terhapus secara tidak sengaja) |
| Direktori/berkas ter-ignore (`!!`) | `.env`, `.next/`, `node_modules/`, `coverage/`, `TTU_Playwright_Localhost/`, `next-env.d.ts`, `tsconfig.tsbuildinfo`, `generated/prisma/models/KelompokPembelian.ts`, `generated/prisma/models/LampiranPengeluaran.ts` |

---

## 3. Complete File Change Inventory (84 Berkas dalam 10 Kategori)

Seluruh 84 berkas diklasifikasikan berdasarkan inspeksi isi & diff aktual (`5 + 11 + 9 + 0 + 11 + 0 + 15 + 18 + 5 + 10 = 84`).

### Kategori 1 — Application Code (Frontend & Types) — 5 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `types/index.ts` | `M` | Menambahkan interface `LampiranPengeluaranItem` dan properti opsional `lampiran?: LampiranPengeluaranItem[]` pada `Pengeluaran`. | Menjamin type safety frontend untuk lampiran modern & transisi legacy. | **Ya** |
| `components/features/LaporanManager.tsx` | `M` | Integrasi UI Cashflow Stage 2: baca `lampiran` via URL terautentikasi `/api/lampiran/[id]`, upload multipart, hapus via `DELETE /api/lampiran/[id]` (dan fallback legacy), tanpa merender Base64 mentah. | Mengubah UI manajemen pengeluaran ke arsitektur storage baru dengan tetap mendukung nota lama. | **Ya** |
| `components/features/barang/BarangDetailModal.tsx` | `M` | Menampilkan daftar lampiran invoice aset dari metadata aman `inv.lampiran` (fallback `notaUrls`). | Modal detail barang menampilkan tautan streaming terautentikasi. | **Ya** |
| `app/universitas/pembelian/page.tsx` | `M` | Membaca `p.lampiran` (fallback `notaUrls`) untuk tampilan read-only pihak Universitas. | Menjaga konsistensi tampilan nota bagi role `UNIVERSITAS`. | **Ya** |
| `components/features/RiwayatManager.tsx` | `M` | Hanya menghapus *trailing whitespace* pada 8 baris (tanpa perubahan logika). | Nol dampak fungsional. | **Tidak (kosmetik — opsional dibuang)** |

### Kategori 2 — Database dan Prisma — 11 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `prisma/schema.prisma` | `M` | Menambahkan model `LampiranPengeluaran` (15 field, 2 FK `CASCADE`/`SET NULL`, 3 index) serta relasi balik pada `Pengeluaran` & `User`. | Fondasi skema penyimpanan lampiran & *retryable deletion*. | **Ya** |
| `prisma/migrations/20261202073500_add_lampiran_pengeluaran/migration.sql` | `??` | Migrasi aditif membuat tabel `lampiran_pengeluaran`, `UNIQUE(storageKey)`, `INDEX(pengeluaranId)`, dan 2 FK. | Menerapkan tabel lampiran baru di PostgreSQL tanpa menyentuh tabel lama. | **Ya** |
| `prisma/migrations/20261202090000_add_lampiran_delete_status/migration.sql` | `??` | Migrasi aditif menambah `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`, dan 2 index. | Mendukung siklus `ACTIVE` → `PENDING_DELETE` untuk penghapusan konsisten. | **Ya** |
| `generated/prisma/browser.ts` | `M` | Hasil otomatis `prisma generate` (eksport `LampiranPengeluaran`). | Artefak build Prisma yang sudah di-ignore `/generated/`. | **FAIL — Jangan commit parsial** |
| `generated/prisma/client.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |
| `generated/prisma/internal/class.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |
| `generated/prisma/internal/prismaNamespace.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |
| `generated/prisma/internal/prismaNamespaceBrowser.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |
| `generated/prisma/models.ts` | `M` | Hasil otomatis `prisma generate` (mengekspor `./models/LampiranPengeluaran` yang justru ter-ignore!). | **Mematahkan repo** bila di-commit tanpa `models/LampiranPengeluaran.ts`. | **FAIL — Untrack `generated/`** |
| `generated/prisma/models/Pengeluaran.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |
| `generated/prisma/models/User.ts` | `M` | Hasil otomatis `prisma generate`. | Sama seperti di atas. | **FAIL — Jangan commit parsial** |

### Kategori 3 — API dan Backend — 9 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `app/api/peminjaman/[id]/kembali/route.ts` | `M` | Memperbaiki race condition `C-03`: `$transaction` interaktif + conditional `updateMany` (`status: "AKTIF"`), respons `409 Conflict` untuk pengembalian ganda/serentak, log tunggal. | Mencegah pengembalian ganda dan duplikasi `LogAktivitas`. | **Ya** |
| `app/api/peminjaman/route.ts` | `M` | Menghapus 1 baris komentar `// eslint-disable-next-line @typescript-eslint/no-explicit-any` pada `const where: any = {}`. | Menimbulkan 1 error ESLint baru tanpa manfaat runtime. | **Tidak (sebaiknya dikembalikan)** |
| `app/api/pengeluaran/route.ts` | `M` | Stage 2 + delete reliability: upload file melalui `stageAttachmentsToStorage`, simpan `LampiranPengeluaran` (`notaUrls: []`), kompensasi saat gagal, baca hanya lampiran `ACTIVE`, serialisasi tanpa Base64/`storageKey`. | Menghilangkan penulisan Base64 baru ke PostgreSQL. | **Ya** |
| `app/api/pengeluaran/[id]/route.ts` | `M` | Memfilter lampiran `ACTIVE` pada `GET`/`PUT`, cek kuota 5 file, `DELETE` melalui `deletePengeluaranWithAttachments` (menahan hapus `Pengeluaran` bila hapus file di storage gagal). | Menjamin konsistensi hapus transaksi induk & lampiran. | **Ya** |
| `app/api/pengeluaran/[id]/nota/route.ts` | `M` | `POST` mengunggah ke storage + `LampiranPengeluaran` + log; `DELETE` memakai `deleteAttachmentReliably` dengan verifikasi kepemilikan `expectedPengeluaranId` (plus kompatibilitas hapus legacy). | Menghindari hapus lintas resource (`404`) & menjamin 3-phase delete. | **Ya** |
| `app/api/pengeluaran/export/route.ts` | `M` | Menggunakan `select` eksplisit tanpa `notaUrls` maupun relasi `lampiran`. | Mencegah beban pembacaan Base64 saat ekspor CSV/XLSX. | **Ya** |
| `app/api/barang/[id]/invoice/route.ts` | `M` | Menyertakan `lampiranActiveInclude` dan menyaring output lewat `serializePengeluaranResponse`. | Menjamin invoice aset bebas Base64 mentah & `storageKey`. | **Ya** |
| `app/api/cron/purge-expired/route.ts` | `M` | Mengintegrasikan `retryPendingAttachmentDeletions()` ke cron endpoint (tetap berproteksi `CRON_SECRET`) serta mengganti tipe `catch (err: any)` menjadi `unknown`. | Menyediakan jalur pembersihan ulang terjadwal untuk baris `PENDING_DELETE`. | **Ya** |
| `lib/pengeluaran-input.ts` | `M` | Menerima hingga 5 file `nota` tervalidasi via `validateUploadedFiles` (bukan lagi konversi Base64). | Menyatukan validasi input pengeluaran dengan aturan 5 MB / 5 file / magic bytes. | **Ya** |

### Kategori 4 — Authentication dan Authorization — 0 Berkas Langsung Diubah

- Berkas autentikasi inti (`lib/auth.ts`, `lib/session.ts`, `lib/public-user.ts`, `actions/auth.ts`, `actions/verifikasi.ts`, dan 3 layout role) **tidak mengalami perubahan** (tetap stabil sesuai commit sebelumnya).
- Pembatasan RBAC baru (`canReadPengeluaran`: `ADMIN`/`TEKNISI`/`UNIVERSITAS`; `canMutatePengeluaran`: `ADMIN` only) diimplementasikan di `lib/lampiran-service.ts` dan diterapkan di seluruh endpoint lampiran/pengeluaran (teruji otomatis oleh `tests/session-access.test.mjs` pada seluruh **49 protected API handlers**).

### Kategori 5 — Attachment Storage — 11 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `lib/storage/types.ts` | `??` | Kontrak interface `AttachmentStorage` & hierarki error (`StorageError`, `StorageConfigError`, `StoragePathError`, `StorageNotFoundError`). | Fondasi Storage Adapter Pattern. | **Ya** |
| `lib/storage/config.ts` | `??` | Loader konfigurasi `STORAGE_DRIVER` (`local` default / `s3`), `STORAGE_LOCAL_ROOT`, `S3_*` tanpa hardcoded secret. | Memisahkan konfigurasi storage lokal vs S3. | **Ya** |
| `lib/storage/key.ts` | `??` | Generator key terstruktur (`pengeluaran/YYYY/MM/<expId>/<attId>.<ext>`) + proteksi *path traversal*. | Mencegah injeksi path dan manipulasi nama file. | **Ya** |
| `lib/storage/local-driver.ts` | `??` | `LocalStorageDriver`: menolak root di dalam `public/`, validasi path, stream baca, `deleteObject` idempoten `ENOENT`. | Driver aktif lingkungan lokal. | **Ya** |
| `lib/storage/s3-driver.ts` | `??` | `S3StorageDriver` via `@aws-sdk/client-s3` (kompatibel R2/MinIO/S3), idempoten `NoSuchKey`/`404`, tanpa kredensial hardcoded. | Driver S3 siap pakai saat produksi disetujui. | **Ya** |
| `lib/storage/index.ts` | `??` | Factory `createAttachmentStorage()`, singleton `getAttachmentStorage()`, dan ekspor terpusat. | Titik masuk tunggal untuk seluruh endpoint. | **Ya** |
| `lib/attachment-validation.ts` | `??` | Validasi maks 5 MB/file, maks 5 file/transaksi, ekstensi, *magic bytes*, MIME DOCX akurat, dan hash `SHA-256`. | Mencegah spoofing tipe file & pembengkakan ukuran. | **Ya** |
| `lib/lampiran-service.ts` | `??` | Orkestrasi upload staging + kompensasi, serializer aman, streaming headers, decode legacy Base64, penghapusan 3-fase (`deleteAttachmentReliably`), `retryPendingAttachmentDeletions`, dan `deletePengeluaranWithAttachments`. | Menjamin konsistensi antara PostgreSQL & storage. | **Ya** |
| `app/api/lampiran/[id]/route.ts` | `??` | Endpoint `GET` streaming terautentikasi (`status = ACTIVE`, header keamanan) & `DELETE` 3-fase *retryable* khusus `ADMIN`. | Jalur akses & hapus lampiran modern. | **Ya** |
| `app/api/lampiran/cleanup/route.ts` | `??` | Endpoint `POST` khusus `ADMIN` untuk menjalankan pembersihan ulang baris `PENDING_DELETE`. | Jalur pemulihan manual bagi Admin. | **Ya** |
| `app/api/pengeluaran/[id]/nota/[index]/route.ts` | `??` | Endpoint `GET` streaming terautentikasi untuk lampiran Base64 lama pada `Pengeluaran.notaUrls`. | Menjaga kompatibilitas baca data legacy selama masa transisi. | **Ya** |

### Kategori 6 — QR Code — 0 Berkas Diubah

- Tidak ada perubahan pada `app/api/barang/[id]/qr/route.ts`, `app/api/barang/qr-bulk/route.ts`, `hooks/useQrScanner.ts`, maupun field `Barang.qrCode`. QR Code tetap terpisah dan tidak dimasukkan dalam migrasi lampiran.

### Kategori 7 — Testing — 15 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `vitest.config.ts` | `??` | Konfigurasi Vitest 5 (`environment: "node"`, alias `@`, coverage `v8`). | Menjalankan seluruh suite whitebox TypeScript. | **Ya** |
| `tests/api-user-privacy.test.mjs` | `M` | Penyesuaian mock storage & ekspektasi lampiran baru (`lampiran.create`, tanpa Base64). | Menjaga 20/20 test privasi tetap relevan. | **Ya** |
| `tests/peminjaman-concurrency.integration.mjs` | `M` | Penambahan uji concurrency pengembalian 3 ronde deterministik (lock overlap `FOR UPDATE`) untuk perbaikan `C-03`. | Membuktikan hanya 1 return berhasil (`200`) & 1 ditolak (`409`). | **Ya** |
| `tests/peminjaman-deadline.test.mjs` | `M` | Penyesuaian mock `updateMany`/`$transaction` interaktif untuk endpoint `/kembali`. | Menjaga 16/16 test keterlambatan 18:00 WIB lulus. | **Ya** |
| `tests/pengeluaran-input.test.mjs` | `M` | Penyesuaian mock storage & `%PDF-1.4` magic bytes untuk validasi Stage 2. | Menjaga 24/24 test validasi input pengeluaran lulus. | **Ya** |
| `tests/pengeluaran-input.integration.mjs` | `M` | Penambahan temp `STORAGE_LOCAL_ROOT`, uji upload storage, streaming `/api/lampiran/[id]`, header keamanan, hapus RBAC, & legacy Base64 read. | Verifikasi end-to-end pengeluaran + storage di PostgreSQL riil. | **Ya** |
| `tests/lampiran-delete-reliability.integration.mjs` | `??` | Suite integrasi PostgreSQL riil + trigger kegagalan + lock barrier `FOR UPDATE` untuk seluruh 10 skenario wajib penghapusan lampiran. | Membuktikan reliabilitas 3-fase delete & retry. | **Ya** |
| `tests/whitebox/peminjaman-route.test.ts` | `??` | 27 unit test whitebox basis-path untuk `GET`/`POST /api/peminjaman`. | Menjamin cakupan cabang peminjaman (catatan: 2 error ESLint `any`). | **Ya** |
| `tests/whitebox/attachment-storage.test.ts` | `??` | 17 unit test Stage 1 (config, key traversal, `LocalStorageDriver`, `S3StorageDriver` mock, validasi 5 MB/5 file/magic bytes/DOCX/SHA-256). | Verifikasi fondasi storage. | **Ya** |
| `tests/whitebox/attachment-stage2-api.test.ts` | `??` | 15 unit test Stage 2 API (upload, kompensasi, streaming, RBAC, delete, export, legacy Base64). | Verifikasi integrasi API Stage 2 (catatan: 10 error ESLint `any`). | **Ya** |
| `tests/whitebox/attachment-delete-reliability.test.ts` | `??` | 11 unit test whitebox (10 skenario wajib + bonus `DELETE /api/pengeluaran/[id]`). | Verifikasi deterministik 3-fase delete & retry. | **Ya** |
| `tests/whitebox/basis-path/BASIS_PATH_ANALYSIS.md` | `??` | Dokumentasi analisis basis-path CFG untuk `app/api/peminjaman/route.ts`. | Bukti pengujian whitebox akademik. | **Ya** |
| `tests/whitebox/basis-path/BASIS_PATH_TEST_MATRIX.md` | `??` | Matriks jalur uji basis-path (`GET` & `POST`). | Bukti pengujian whitebox akademik. | **Ya** |
| `tests/whitebox/basis-path/CFG_GET.mmd` | `??` | Diagram Control Flow Graph handler `GET /api/peminjaman`. | Artefak whitebox. | **Ya** |
| `tests/whitebox/basis-path/CFG_POST.mmd` | `??` | Diagram Control Flow Graph handler `POST /api/peminjaman`. | Artefak whitebox. | **Ya** |

### Kategori 8 — Documentation (Laporan Audit, ERD, & Arsitektur) — 18 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `TYPESCRIPT_AUDIT.md` | `??` | Laporan audit penghapusan `ignoreBuildErrors` & pemeriksaan TypeScript. | Dokumentasi revisi mayor 1. | **Ya** |
| `TYPESCRIPT_BUILD_VERIFICATION.md` | `??` | Laporan verifikasi build produksi & test pasca-penghapusan `ignoreBuildErrors`. | Bukti verifikasi revisi mayor 1. | **Ya** |
| `CONCURRENCY_AUDIT.md` | `??` | Laporan audit concurrency peminjaman & pengembalian (temuan `C-03`). | Dokumentasi revisi mayor 3. | **Ya** |
| `CONCURRENCY_VERIFICATION.md` | `??` | Laporan verifikasi `CONC-01` s.d. `CONC-07` pada PostgreSQL sementara. | Bukti verifikasi concurrency. | **Ya** |
| `CONCURRENCY_FIX_REPORT.md` | `??` | Laporan perbaikan race condition `app/api/peminjaman/[id]/kembali/route.ts`. | Bukti perbaikan `C-03`. | **Ya** |
| `ATTACHMENT_STORAGE_AUDIT.md` | `??` | Audit awal penyimpanan lampiran Base64. | Dokumentasi revisi arsitektur lampiran. | **Ya** |
| `ATTACHMENT_PREIMPLEMENTATION_REPORT.md` | `??` | Laporan pre-implementation audit & backup lokal. | **FAIL (keamanan/privasi):** baris 26 memuat hostname Neon asli & baris 113 memuat path absolut lokal. | **Perlu redact sebelum commit** |
| `ATTACHMENT_STORAGE_STAGE1_REPORT.md` | `??` | Laporan implementasi Stage 1 (fondasi storage & validasi). | Dokumentasi progres Stage 1. | **Ya** |
| `ATTACHMENT_STORAGE_STAGE2_REPORT.md` | `??` | Laporan implementasi Stage 2 (integrasi API & frontend). | Dokumentasi progres Stage 2. | **Ya** |
| `ATTACHMENT_STORAGE_DELETE_RELIABILITY_REPORT.md` | `??` | Laporan perbaikan 3-phase retryable deletion & hasil 10 skenario uji. | Dokumentasi reliabilitas penghapusan. | **Ya** |
| `ERD_DATABASE_AUDIT_REPORT.md` | `??` | Laporan audit 9 model, 11 FK, 10 migrasi, PostgreSQL lokal, & ERD lama. | Acuan resmi pembaruan ERD. | **Ya** |
| `ERD_DATABASE_UPDATED.md` | `??` | Diagram Mermaid ERD terbaru (9 entitas, 11 FK, 7 enum, dual-path, checklist). | Acuan ERD akademik TTU. | **Ya** |
| `ERD_DATABASE_UPDATED.mmd` | `??` | Sumber Mermaid mandiri ERD (identik dengan `ERD_DATABASE_UPDATED.md`). | Sumber render visual ERD. | **Ya** |
| `ERD_DATABASE_CHANGELOG.md` | `??` | Daftar perubahan dari ERD lama ke ERD baru. | Jejak revisi ERD. | **Ya** |
| `ARCHITECTURE_AUDIT_REPORT.md` | `??` | Laporan audit arsitektur aktual vs dokumentasi lama. | Acuan resmi pembaruan arsitektur. | **Ya** |
| `ARCHITECTURE_UPDATED.md` | `??` | Diagram arsitektur utama + alur lampiran + peta bukti kode + checklist. | Acuan diagram arsitektur TTU. | **Ya** |
| `ARCHITECTURE_UPDATED.mmd` | `??` | Sumber Mermaid mandiri arsitektur utama (identik dengan Diagram 1 MD). | Sumber render visual arsitektur. | **Ya** |
| `ARCHITECTURE_CHANGELOG.md` | `??` | Daftar perubahan arsitektur lama vs baru (termasuk koreksi minor cron & utils). | Jejak revisi arsitektur. | **Ya** |

### Kategori 9 — Configuration dan Dependencies — 5 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `.env.example` | `M` | Menambahkan template env `STORAGE_DRIVER`, `STORAGE_LOCAL_ROOT`, `S3_*` (tanpa nilai rahasia). | Panduan konfigurasi environment storage. | **Ya** |
| `.gitignore` | `M` | Menambahkan `/storage/` untuk mengabaikan local private attachment storage. | Mencegah file upload lokal masuk Git. | **Ya** |
| `next.config.ts` | `M` | Menghapus blok `typescript: { ignoreBuildErrors: true }` (koreksi mayor 1). | Memaksa `next build` gagal apabila ada error TypeScript. | **Ya** |
| `package.json` | `M` | Menambahkan `@aws-sdk/client-s3` (`^3.1183.0`), `vitest` (`^5.1.1`), dan `@vitest/coverage-v8` (`^5.1.1`). | Mendukung S3 driver dan whitebox unit testing. | **Ya** |
| `bun.lock` | `M` | Pembaruan lockfile yang cocok dengan 3 dependency tambahan di `package.json`. | Menjaga reproduksibilitas instalasi Bun. | **Ya** |

### Kategori 10 — Other Changes (IDE & Artefak Screenshot Parsial) — 10 Berkas

| File | Status | Fungsi & Alasan Perubahan | Dampak ke Aplikasi | Diperlukan? |
| --- | :-: | --- | --- | :-: |
| `.vscode/settings.json` | `??` | Konfigurasi lokal VS Code (`python.terminal.useEnvFile: true`). | Tidak berhubungan dengan aplikasi Next.js. | **Tidak (exclude / tambah ke `.gitignore`)** |
| `scripts/capture_ttu3_screenshots.py` | `??` | Script Python Playwright pengambil screenshot TTU 3 (tanpa kredensial hardcoded; baca env var). | Utilitas dokumentasi terpisah. | **Opsional (commit terpisah jika diinginkan)** |
| `Dokumentasi_TTU3/README_Dokumentasi_TTU3.md` | `??` | Output otomatis capture 2026-11-19 (`6 berhasil, 6 gagal, 11 belum dijalankan`). | Dokumentasi parsial/belum tuntas. | **Tidak siap push (capture belum lengkap)** |
| `Dokumentasi_TTU3/hasil_capture.json` | `??` | Log JSON hasil capture 2026-11-19 (`dirty: true`, 6 timeout error). | Artefak debug/parsial. | **Tidak siap push** |
| `Dokumentasi_TTU3/01_Halaman_Umum/01_Login.png` | `??` | Screenshot PNG (1920x1080). | Aset dokumentasi TTU 3 parsial. | **Opsional / tunggu capture lengkap** |
| `Dokumentasi_TTU3/02_Dashboard/02_Dashboard_Admin.png` | `??` | Screenshot PNG (1920x1080). | Sama seperti di atas. | **Opsional / tunggu capture lengkap** |
| `Dokumentasi_TTU3/03_Manajemen_Aset/05_Data_Barang.png` | `??` | Screenshot PNG (1920x1080). | Sama seperti di atas. | **Opsional / tunggu capture lengkap** |
| `Dokumentasi_TTU3/03_Manajemen_Aset/06_Detail_Barang.png` | `??` | Screenshot PNG (1920x1080). | Sama seperti di atas. | **Opsional / tunggu capture lengkap** |
| `Dokumentasi_TTU3/05_Manajemen_Pengguna/14_Tim_Anggota_Aktif.png` | `??` | Screenshot PNG (1920x1080, data tersensor). | Sama seperti di atas. | **Opsional / tunggu capture lengkap** |
| `Dokumentasi_TTU3/06_Hak_Akses/21_Menu_Admin.png` | `??` | Screenshot PNG (1920x130, format crop lama). | Tidak sinkron dengan perbaikan 1920x1080 di script. | **Tidak siap push** |

---

## 4. Application Code Audit

**Status Bagian:** `WARNING` (logika aplikasi `PASS`, namun ada 2 diff minor yang perlu dirapikan: `app/api/peminjaman/route.ts` & `RiwayatManager.tsx`)

- **Peminjaman & Pengembalian (`PASS`):** `app/api/peminjaman/[id]/kembali/route.ts` menerapkan `$transaction` interaktif + conditional `updateMany` (`status: "AKTIF"`), evaluasi keterlambatan 18:00 WIB tetap utuh (`16/16` test deadline lulus), barang *soft-deleted* tidak dihidupkan kembali, dan permintaan bersamaan ditolak `409 Conflict` tanpa log ganda. `app/api/peminjaman/route.ts` tetap memiliki klaim atomik `updateMany`, hanya saja 1 baris `eslint-disable` tidak sengaja terhapus sehingga memunculkan 1 error ESLint baru.
- **Pengeluaran & Frontend (`PASS`):** `LaporanManager.tsx`, `BarangDetailModal.tsx`, `app/universitas/pembelian/page.tsx`, dan `types/index.ts` seluruhnya memakai URL terautentikasi `/api/lampiran/[id]` dan tetap kompatibel dengan `notaUrls` legacy tanpa merender Base64 mentah.
- **Perubahan Kosmetik (`WARNING`):** `components/features/RiwayatManager.tsx` hanya mengubah spasi di akhir baris dan tidak diperlukan untuk pekerjaan revisi.

---

## 5. Database and Prisma Audit

**Status Bagian:** `FAIL` (karena isu tracking parsial `generated/prisma/`; skema, migrasi, & ERD itu sendiri `PASS`)

- **Schema & Migrasi (`PASS`):** `prisma/schema.prisma` dan 2 migrasi baru (`20261202073500_add_lampiran_pengeluaran` & `20261202090000_add_lampiran_delete_status`) murni aditif, tidak mengubah data lama, tidak menghapus `Pengeluaran.notaUrls` maupun `Barang.qrCode`, dan tidak menyentuh enum `Role.SUPERADMIN`.
- **ERD Consistency (`PASS`):** Validasi programatik terbaru mengonfirmasi `ERD_DATABASE_UPDATED.md` dan `ERD_DATABASE_UPDATED.mmd` 100% sinkron terhadap `prisma/schema.prisma` (`9` entitas, `109` atribut, `15` atribut `LampiranPengeluaran`, `11` FK = `6` mandatory + `5` optional, `7` enum, `0` FK fiktif, `SUPERADMIN` hanya pada catatan drift terpisah).
- **Tracking Parsial `generated/prisma/` (`FAIL`):** 8 file di `generated/prisma/` berstatus `M`, sementara `generated/prisma/models/LampiranPengeluaran.ts` dan `KelompokPembelian.ts` berstatus ignored (`!!`) karena aturan `/generated/` di `.gitignore`. Men-commit 8 file `M` tersebut akan meninggalkan `generated/prisma/models.ts` yang rusak di repository.
- **Database Produksi:** `NOT VERIFIED` (tidak diakses sesuai batasan).

---

## 6. Architecture Documentation Audit

**Status Bagian:** `PASS`

- Keempat berkas (`ARCHITECTURE_AUDIT_REPORT.md`, `ARCHITECTURE_CHANGELOG.md`, `ARCHITECTURE_UPDATED.md`, `ARCHITECTURE_UPDATED.mmd`) telah diverifikasi ulang secara programatik:
  - `ARCHITECTURE_UPDATED.md` (Diagram 1) dan `ARCHITECTURE_UPDATED.mmd` **100% identik** (`mdAndMmdIdentical: true`).
  - Sintaks Mermaid valid (`mermaidSyntaxValid: true`; Diagram 1: `17` node, `6` subgraph, `34` edge; Diagram 2: `16` node, `3` subgraph, `14` edge; tanpa `<`/`>` mentah).
  - Seluruh **11 komponen wajib** dan **28 file rujukan kode** terverifikasi ada dan akurat.
  - Koreksi minor telah terkonfirmasi: label `Cron Endpoint & Retry Cleanup` dengan keterangan eksplisit `[Jadwal cron produksi belum diverifikasi / belum dipastikan aktif]`, serta relasi `UTILS` sesuai import aktual (`API_CORE` → `exceljs`, `xlsx`, `qrcode`, `zod`; `API_EXP` → `xlsx`, `zod`).

---

## 7. Attachment Storage Audit

**Status Bagian:** `PASS` (implementasi lokal & driver kode `PASS`; target bucket produksi `NOT VERIFIED`)

- **Storage Adapter Pattern (`PASS`):** `lib/storage/` (`types.ts`, `config.ts`, `key.ts`, `local-driver.ts`, `s3-driver.ts`, `index.ts`) bersih, tanpa kredensial hardcoded, `LocalStorageDriver` menolak direktori di dalam `public/` serta menahan *path traversal*, dan `S3StorageDriver` menggunakan `@aws-sdk/client-s3` (teruji mock, tidak mengaktifkan S3 secara default).
- **Validasi, Upload, Streaming, Legacy Read, & 3-Phase Delete (`PASS`):** `lib/attachment-validation.ts`, `lib/lampiran-service.ts`, `/api/lampiran/[id]`, `/api/lampiran/cleanup`, dan `/api/pengeluaran/[id]/nota/[index]` konsisten penuh dengan dokumentasi dan laporan Stage 1, Stage 2, serta Delete Reliability.
- **Transisi & Batas Lingkup (`PASS`):** 4 file legacy di `public/uploads/nota/` tetap utuh, Stage 3 backfill belum dijalankan, dan `Barang.qrCode` tidak tersentuh.

---

## 8. API and Security Audit

**Status Bagian:** `FAIL` (karena pengungkapan hostname Neon di `ATTACHMENT_PREIMPLEMENTATION_REPORT.md`; keamanan kode aplikasi & `.env` sendiri `PASS`)

| Area Pemeriksaan | Status | Temuan Aktual |
| --- | :-: | --- |
| `.env` & `.gitignore` | `PASS` | `.env` ter-ignore (`!! .env`), `.next/`, `node_modules/`, `coverage/`, `TTU_Playwright_Localhost/`, `/storage/`, `*.tsbuildinfo` semuanya ter-ignore. Folder `storage/private` tidak ada di working tree. |
| `.env.example` | `PASS` | Hanya berisi default aman (`STORAGE_DRIVER="local"`, `STORAGE_LOCAL_ROOT="./storage/private"`) dan nilai kosong/placeholder untuk `S3_*`, `JWT_SECRET`, `DATABASE_URL`. Zero secret. |
| Hardcoded Secrets di Kode & Test | `PASS` | Pemindaian seluruh 84 berkas menemukan **0** AWS key, **0** private key, **0** hardcoded `S3_SECRET`, **0** real `JWT_SECRET`, **0** Bearer token nyata, **0** password nyata, **0** connection string berkredensial. |
| File Backup / Dump di Repo | `PASS` | 0 file `.dump`/`.sql` backup/archive di root repo; backup lokal tersimpan di luar repo. |
| Kebocoran Infrastruktur di Laporan | **`FAIL`** | `ATTACHMENT_PREIMPLEMENTATION_REPORT.md:26` mencantumkan hostname endpoint Neon asli (`<redacted-neon-host>:5432`) dan baris `113` mencantumkan path absolut lokal (`<external-backup-dir>/...`). Harus disamarkan sebelum push ke GitHub. |
| `docker-compose.yml` (tidak diubah) | `WARNING` | Berkas lama (tidak berubah di batch ini) memuat kredensial dev `admin:adminpassword` untuk container PostgreSQL lokal dan belum memiliki volume `/storage`. Dicatat untuk kesadaran saja. |
| RBAC & Auth API | `PASS` | Seluruh **49 protected API handlers** (termasuk `/api/lampiran/[id]`, `/api/lampiran/cleanup`, `/api/pengeluaran/[id]/nota/[index]`) lulus seluruh skenario penolakan sesi di `tests/session-access.test.mjs`. |

---

## 9. Dependency and Configuration Audit

**Status Bagian:** `PASS` (dengan 1 `WARNING` minor terkait `app/generated/prisma/` legacy)

- **`package.json` & `bun.lock` (`PASS`):** Penambahan hanya 3 paket yang memang dipakai (`@aws-sdk/client-s3@^3.1183.0`, `vitest@^5.1.1`, `@vitest/coverage-v8@^5.1.1`), tidak ada dependency yang dihapus, dan seluruh entri + hash integritas cocok di `bun.lock`.
- **`next.config.ts` (`PASS`):** `ignoreBuildErrors: true` telah dihapus; seluruh header keamanan (`X-Frame-Options`, `nosniff`, `HSTS`, `Cache-Control: no-store` untuk `/api/:path*`) tetap aktif.
- **`tsconfig.json` (`PASS`):** `strict: true`, `noEmit: true`, tidak berubah.
- **`vitest.config.ts` (`PASS`):** Hanya memindai `tests/whitebox/**/*.test.ts`, output coverage ke `./coverage` yang sudah di-ignore `.gitignore`.
- **Artefak Lama (`WARNING`):** Folder `app/generated/prisma/` (warisan lama sebelum perpindahan ke `generated/prisma/`) masih ada di disk (tidak masuk daftar 84 perubahan).

---

## 10. Testing and Build Results (Eksekusi Segar 2026-12-03)

| Pemeriksaan | Command | Status | Hasil Aktual |
| --- | --- | :-: | --- |
| TypeScript Strict Check | `npx tsc --noEmit --incremental false --pretty false` | **`PASS`** | Exit code `0`, **0 error** (`ignoreBuildErrors` dihapus). |
| Production Build | `bun run build` | **`PASS`** | Exit code `0`; Prisma Client 7.9.1 generated, compiled 3.9s, TypeScript 8.2s, 38 static pages & seluruh route API (termasuk `/api/lampiran/[id]`, `/api/lampiran/cleanup`, `/api/pengeluaran/[id]/nota/[index]`) sukses. |
| Vitest Unit & Whitebox Tests | `bunx vitest run` | **`PASS`** | Exit code `0`; **4/4 test files, 70/70 tests passed** (`peminjaman-route`: 27, `attachment-storage`: 17, `attachment-stage2-api`: 15, `attachment-delete-reliability`: 11). |
| Node Security, Privacy & Input Tests | `node --test tests/api-user-privacy.test.mjs tests/peminjaman-deadline.test.mjs tests/peminjaman-input.test.mjs tests/pengeluaran-input.test.mjs tests/session-access.test.mjs` | **`PASS`** | Exit code `0`; **119/119 tests passed** (termasuk seluruh 49 protected API handlers). |
| ERD & Architecture Mermaid Cross-Check | `verify-erd.mjs` & `verify-architecture.mjs` | **`PASS`** | Exit code `0`; ERD (`9` entitas, `109` atribut, `11` FK, `7` enum) & Arsitektur (`mdAndMmdIdentical: true`, `mermaidSyntaxValid: true`, `11` komponen, `28` file) cocok 100%. |
| ESLint Check | `bun run lint` | **`FAIL` / `WARNING`** | Exit code `1`: **169 masalah (`104 errors, 65 warnings`)** di seluruh repo. Pada berkas yang diubah/baru: **16 errors, 6 warnings** — rincian: `1` error baru akibat hapus `eslint-disable` di `app/api/peminjaman/route.ts:30`; `12` error `no-explicit-any` di mock file test (`attachment-stage2-api.test.ts`: 10, `peminjaman-route.test.ts`: 2); `3` error pre-existing React Compiler (`set-state-in-effect`) pada `LaporanManager.tsx`, `RiwayatManager.tsx`, `BarangDetailModal.tsx`; `2` warning unused var pada `lib/lampiran-service.ts`. Seluruh kode baru `lib/storage/*`, `lib/attachment-validation.ts`, `app/api/lampiran/*`, dan `app/api/pengeluaran/*` memiliki **0 error ESLint**. |
| PostgreSQL Integration Suites (Temp DB) | `tests/lampiran-delete-reliability.integration.mjs`, `tests/pengeluaran-input.integration.mjs`, `tests/peminjaman-concurrency.integration.mjs` | **`NOT VERIFIED`** *(pada sesi audit ini)* | Sengaja **tidak dijalankan ulang** pada pre-push audit *read-only* ini karena membuat/menghapus database sementara di PostgreSQL lokal. Eksekusi terakhir tercatat 2026-12-02 16:03 dengan **28/28 PASS**, dan tidak ada perubahan kode aplikasi setelah eksekusi tersebut. |

---

## 11. Git History and Remote Status

**Status Bagian:** `WARNING` (status remote live `NOT VERIFIED` tanpa `git fetch`)

- **5 Commit Terakhir di `staging`:**
  1. `17117ae` (`HEAD -> staging, origin/staging`) `chore: remove outdated documentation`
  2. `7bfbb30` (`main, origin/main`) `Remove stale Claude skill submodule reference`
  3. `a4c46dd` `fix: validate cashflow input before business writes`
  4. `15b10d5` `fix: validate loan API input before database operations`
  5. `9f26a84` `fix: align loan overdue checks with 18:00 WIB deadline`
- **Risiko Push / Konflik:** Secara lokal `staging` sejajar dengan `origin/staging` (`17117ae`) dan berada 1 commit di depan `main` (`7bfbb30`). Tidak ada commit lokal yang belum di-push; seluruh 84 perubahan berada di working tree. Sebelum `git push origin staging`, disarankan `git fetch origin` untuk memastikan tidak ada commit baru di remote dari perangkat lain.

---

## 12. Issues and Risks

| No | Tingkat | Kategori | Ringkasan Masalah & Risiko | Tindakan yang Disarankan (Menunggu Persetujuan) |
| :-: | :-: | --- | --- | --- |
| 1 | **`FAIL`** | Git / Prisma | **Tracking parsial `generated/prisma/`:** 8 file `M` akan merujuk ke `models/LampiranPengeluaran.ts` yang justru ter-ignore oleh `.gitignore`. | Untrack direktori `generated/` (`git rm -r --cached generated/`) atau jangan men-stage 8 file `M generated/prisma/*` (ingat `postinstall` & `build` sudah menjalankan `prisma generate`). |
| 2 | **`FAIL`** | Security | **Hostname Neon asli & path absolut lokal** tertulis di `ATTACHMENT_PREIMPLEMENTATION_REPORT.md:26,113`. | Samarkan (*redact*) hostname Neon menjadi `<redacted-neon-host>:5432` dan path lokal menjadi `<external-backup-dir>/fti_uksw_db_20261202_091825.dump` sebelum commit. |
| 3 | **`WARNING`** | Git Hygiene | **`.vscode/settings.json`** ikut untracked dan tidak relevan dengan proyek Next.js. | Tambahkan `.vscode/` ke `.gitignore` dan jangan di-commit. |
| 4 | **`WARNING`** | Dokumentasi | **`Dokumentasi_TTU3/`** berisi hasil capture parsial (6 timeout gagal, 11 belum jalan, `21_Menu_Admin.png` 1920x130). | Kecualikan `Dokumentasi_TTU3/` dari push kode ini sampai proses capture ulang bersih dan tuntas. |
| 5 | **`WARNING`** | Lint / Diff | **`app/api/peminjaman/route.ts`** menghapus 1 komentar `eslint-disable` → 1 error ESLint baru; **`RiwayatManager.tsx`** hanya diff whitespace; **`tests/whitebox/*.test.ts`** memiliki 12 error ESLint `no-explicit-any`. | Kembalikan 1 baris `app/api/peminjaman/route.ts`, buang diff whitespace `RiwayatManager.tsx`, dan (opsional) bersihkan 12 `any` di file test baru + 2 warning di `lib/lampiran-service.ts`. |
| 6 | **`NOT VERIFIED`** | Produksi | Database produksi (Neon/Vercel), bucket S3/R2 produksi, env Vercel, dan jadwal cron produksi belum diverifikasi. | Jangan mengaktifkan `STORAGE_DRIVER=s3` atau backfill Tahap 3 sebelum verifikasi produksi disetujui. |

---

## 13. Recommended Commit Grouping (Setelah 2 Isu `FAIL` Diselesaikan)

Jangan menggabungkan seluruh perubahan ke dalam 1 commit raksasa. Disarankan membagi ke dalam **6 commit terfokus & atomik** (mengecualikan `.vscode/settings.json`, `Dokumentasi_TTU3/`, diff kosmetik `RiwayatManager.tsx`, serta menyelesaikan `generated/prisma/`):

1. **`chore(ts): remove ignoreBuildErrors and fix strict typecheck`**
   - `next.config.ts`, `TYPESCRIPT_AUDIT.md`, `TYPESCRIPT_BUILD_VERIFICATION.md`
2. **`fix(peminjaman): prevent concurrent return race condition (C-03)`**
   - `app/api/peminjaman/[id]/kembali/route.ts`, `tests/peminjaman-concurrency.integration.mjs`, `tests/peminjaman-deadline.test.mjs`, `CONCURRENCY_AUDIT.md`, `CONCURRENCY_VERIFICATION.md`, `CONCURRENCY_FIX_REPORT.md`
3. **`test(whitebox): add Vitest setup and peminjaman basis-path tests`**
   - `vitest.config.ts`, `package.json` (bagian vitest), `bun.lock`, `tests/whitebox/peminjaman-route.test.ts`, `tests/whitebox/basis-path/*`
4. **`feat(storage): implement Attachment Storage Stage 1-2 and 3-phase retryable deletion`**
   - `package.json` (`@aws-sdk/client-s3`), `bun.lock`, `.env.example`, `.gitignore`, `prisma/schema.prisma`, `prisma/migrations/20261202073500_add_lampiran_pengeluaran/migration.sql`, `prisma/migrations/20261202090000_add_lampiran_delete_status/migration.sql`, `lib/storage/*`, `lib/attachment-validation.ts`, `lib/lampiran-service.ts`, `lib/pengeluaran-input.ts`, `app/api/lampiran/*`, `app/api/pengeluaran/**`, `app/api/barang/[id]/invoice/route.ts`, `app/api/cron/purge-expired/route.ts`, `types/index.ts`, `components/features/LaporanManager.tsx`, `components/features/barang/BarangDetailModal.tsx`, `app/universitas/pembelian/page.tsx`, `tests/whitebox/attachment-*.test.ts`, `tests/lampiran-delete-reliability.integration.mjs`, `tests/api-user-privacy.test.mjs`, `tests/pengeluaran-input.test.mjs`, `tests/pengeluaran-input.integration.mjs`
   - *(Opsional commit pendamping: `chore(prisma): stop tracking gitignored generated prisma client` via `git rm -r --cached generated/`)*
5. **`docs(storage): add attachment storage audit, stage 1-2, and delete reliability reports`**
   - `ATTACHMENT_STORAGE_AUDIT.md`, `ATTACHMENT_PREIMPLEMENTATION_REPORT.md` *(setelah redaksi baris 26 & 113)*, `ATTACHMENT_STORAGE_STAGE1_REPORT.md`, `ATTACHMENT_STORAGE_STAGE2_REPORT.md`, `ATTACHMENT_STORAGE_DELETE_RELIABILITY_REPORT.md`
6. **`docs(architecture): add updated ERD and system architecture audit diagrams`**
   - `ERD_DATABASE_AUDIT_REPORT.md`, `ERD_DATABASE_UPDATED.md`, `ERD_DATABASE_UPDATED.mmd`, `ERD_DATABASE_CHANGELOG.md`, `ARCHITECTURE_AUDIT_REPORT.md`, `ARCHITECTURE_UPDATED.md`, `ARCHITECTURE_UPDATED.mmd`, `ARCHITECTURE_CHANGELOG.md`

---

## 14. Final Push Readiness

**Keputusan Akhir:** **`NOT READY TO PUSH`** *(hanya karena 2 isu `FAIL` pra-commit berikut — bukan karena kegagalan aplikasi)*:

1. Selesaikan inkonsistensi tracking parsial **`generated/prisma/`** (`8` file `M` vs `2` file model baru yang ter-ignore).
2. Samarkan (*redact*) **hostname Neon asli dan path backup lokal** pada `ATTACHMENT_PREIMPLEMENTATION_REPORT.md` (baris 26 & 113).
3. Saring keluar berkas lokal/parsial (`.vscode/settings.json`, `Dokumentasi_TTU3/`, diff kosmetik `RiwayatManager.tsx`, dan kembalikan 1 baris `eslint-disable` di `app/api/peminjaman/route.ts`).

Setelah ketiga tindakan singkat di atas disetujui dan dilakukan, seluruh paket revisi siap di-commit sesuai pengelompokan pada Bagian 13 dan di-push ke `origin/staging`.
