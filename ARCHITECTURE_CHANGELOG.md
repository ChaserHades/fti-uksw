# Changelog Pembaruan Diagram Arsitektur Sistem — SARPRAS FTI UKSW

**Tanggal:** 2026-12-02  
**Acuan Audit:** [ARCHITECTURE_AUDIT_REPORT.md](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_AUDIT_REPORT.md)  
**Dokumen Baru:** [ARCHITECTURE_UPDATED.md](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_UPDATED.md) & [ARCHITECTURE_UPDATED.mmd](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_UPDATED.mmd)  
**Dokumen Lama yang Dibandingkan (Tidak Ditimpa):**
- `docs/Alur_Sistem.md` (Bagian 1, baris 29–88; Bagian 9, baris 451–498)
- `docs/Laporan_Kerja.md` (Bagian 2, baris 32–60)
- `docs/Laporan_Tugas_Talenta_Unggul.md` (baris 25, 141, 282)

---

## 1. Perbandingan Komponen Arsitektur Lama vs Baru

| Aspek Arsitektur | Diagram / Dokumen Lama (`docs/Alur_Sistem.md` & `docs/Laporan_Kerja.md`) | Arsitektur Baru (`ARCHITECTURE_UPDATED.md` & `.mmd`) | Bukti Kode Aktual |
| --- | --- | --- | --- |
| **Penjaga Route Halaman** | Menggambarkan `Middleware` edge (`docs/Alur_Sistem.md:43,65-67,85`) | **Koreksi:** Menghapus `Middleware` fiktif (tidak ada `middleware.ts`/`proxy.ts`); menggantinya dengan **Server Component Layouts** (`requireAuth()` / `requireRole()`) | `app/admin/layout.tsx:20`, `app/petugas/layout.tsx:18`, `app/universitas/layout.tsx:16`, `lib/auth.ts:5-18` |
| **Autentikasi & Pencabutan Sesi** | Hanya menyebut validasi token JWT + `bcryptjs` | Ditambahkan alur **Server Actions** (`actions/auth.ts`, `actions/verifikasi.ts`), validasi silang `getSession()` ke PostgreSQL (`role`, `statusVerifikasi`, `mustChangePassword`, `sessionVersion`), dan `lib/public-user.ts` | `lib/session.ts:38-73`, `actions/auth.ts:80-102`, `actions/verifikasi.ts:7-33` |
| **Koneksi Prisma & PostgreSQL** | Hanya menyebut `Prisma Client` | Diperbarui menjadi **Prisma ORM 7.9.1 + `@prisma/adapter-pg` (`PrismaPg`)**, transaksi interaktif & conditional `updateMany`, serta 9 tabel domain (lokal terverifikasi; produksi belum diverifikasi) | `lib/prisma.ts:1-15`, `prisma/schema.prisma:1-247` |
| **Storage Abstraction** | Tidak ada (`docs/Alur_Sistem.md:471` hanya menulis *"Simpan file nota ke storage"* secara abstrak tanpa lapisan) | Ditambahkan lapisan **Storage Adapter Pattern** (`lib/storage/`: `AttachmentStorage`, `config.ts`, `key.ts`, `index.ts`) | `lib/storage/types.ts`, `config.ts`, `key.ts`, `index.ts` |
| **Local Private Storage** | Tidak ada | Ditambahkan **`LocalStorageDriver`** (`./storage/private` di luar `public/`, anti path traversal, idempoten `ENOENT`) dengan label **[Aktif Lokal]** | `lib/storage/local-driver.ts:25-112` |
| **S3-Compatible Driver** | Tidak ada | Ditambahkan **`S3StorageDriver`** (`@aws-sdk/client-s3`) dengan label tegas **[Tersedia di Kode — Belum Aktif di Produksi]** | `lib/storage/s3-driver.ts:63-156` |
| **Layanan Validasi & Lampiran** | Tidak ada | Ditambahkan `lib/attachment-validation.ts` (5 MB, 5 file, *magic bytes*, DOCX MIME, SHA-256) dan `lib/lampiran-service.ts` (upload staging + kompensasi, serializer aman, penghapusan 3-fase) | `lib/attachment-validation.ts:4-120`, `lib/lampiran-service.ts` |
| **Authenticated Streaming** | Tidak ada | Ditambahkan **`GET /api/lampiran/[id]`** (khusus `status = ACTIVE`, header `nosniff`, `private, no-store`, sanitized `Content-Disposition`) dan **`DELETE /api/lampiran/[id]`** (3-fase *retryable*) | `app/api/lampiran/[id]/route.ts:18-127` |
| **Legacy Base64 Read** | Lampiran Base64 dikirim mentah di `notaUrls` (`docs/Laporan_Tugas_Talenta_Unggul.md:141,282`) | Ditambahkan jalur transisi **`GET /api/pengeluaran/[id]/nota/[index]`** yang mendekode Base64 di server dan mengalirkannya secara terautentikasi tanpa membocorkan Base64 pada JSON list/detail | `app/api/pengeluaran/[id]/nota/[index]/route.ts:17-52` |
| **Cron Endpoint & Retry Cleanup** | Cron hanya untuk *purge* barang terhapus > 6 hari (`docs/Alur_Sistem.md:62,81`) | Ditambahkan **`POST /api/lampiran/cleanup`** (`ADMIN`) dan integrasi `retryPendingAttachmentDeletions()` ke dalam **`GET /api/cron/purge-expired`** (`CRON_SECRET`), dengan label **`Cron Endpoint & Retry Cleanup`** serta keterangan eksplisit bahwa **jadwal cron produksi belum diverifikasi** | `app/api/lampiran/cleanup/route.ts`, `app/api/cron/purge-expired/route.ts:62-75` |
| **Library Impor/Ekspor & Relasi Utilitas** | `docs/Alur_Sistem.md:59` & `docs/Laporan_Kerja.md:46` menyebut `exceljs` untuk impor sekaligus ekspor | Dikoreksi sesuai pemakaian aktual: `API_CORE` terhubung ke `exceljs` (`lib/excel-parser.ts` via `/api/barang/import/preview`), `xlsx` (`/api/barang/export`, `/api/peminjaman/export`), `qrcode`, dan `zod`; sedangkan `API_EXP` terhubung ke `xlsx` (`/api/pengeluaran/export`) dan `zod` (`lib/pengeluaran-input.ts`) | `lib/excel-parser.ts:1`, `app/api/barang/import/preview/route.ts:3`, `app/api/barang/export/route.ts:4`, `app/api/peminjaman/export/route.ts:4`, `app/api/pengeluaran/export/route.ts:4`, `lib/peminjaman-input.ts:1`, `lib/pengeluaran-input.ts:1` |
| **Batas Lingkup QR Code** | Tidak memisahkan QR Code dari lampiran (`Laporan_Tugas_Talenta_Unggul.md:141` mengelompokkan keduanya) | Dipisahkan eksplisit: **`Barang.qrCode`** (via `/api/barang/[id]/qr` + `qrcode`) adalah cache regenerable dan **bukan** bagian dari migrasi penyimpanan lampiran | `app/api/barang/[id]/qr/route.ts:9-26` |

---

## 2. Daftar Berkas Lama yang Tetap Dipertahankan (Belum Ditimpa)

- `docs/Alur_Sistem.md`
- `docs/Laporan_Kerja.md`
- `docs/Laporan_Tugas_Talenta_Unggul.md` & seluruh dokumen Word TTU
- Seluruh berkas kode aplikasi, `prisma/schema.prisma`, `prisma/migrations/*`, `.env`, `.env.example`, dan 4 file legacy di `public/uploads/nota/`
