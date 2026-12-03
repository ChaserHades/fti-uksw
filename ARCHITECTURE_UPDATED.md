# Arsitektur Sistem Terbaru — SARPRAS FTI UKSW

**Tanggal Pembaruan:** 2026-12-02  
**Sumber Kebenaran:**
- [ARCHITECTURE_AUDIT_REPORT.md](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_AUDIT_REPORT.md)
- Kode aktual pada `next.config.ts`, `app/**`, `actions/**`, `components/features/**`, `lib/auth.ts`, `lib/session.ts`, `lib/prisma.ts`, `lib/storage/**`, `lib/attachment-validation.ts`, `lib/lampiran-service.ts`, dan `prisma/schema.prisma`.

> **Sumber Mermaid Mandiri:** Diagram utama di bawah tersedia identik pada [ARCHITECTURE_UPDATED.mmd](file:///d:/ProjectTTU/fti-uksw/ARCHITECTURE_UPDATED.mmd).  
> **Status Dokumen:** Versi terverifikasi berbasis kode aktual. Dokumentasi lama pada `docs/` dan naskah Word TTU **belum diubah** pada tahap ini.

---

## 1. Diagram Arsitektur Sistem Utama

```mermaid
flowchart TD
    subgraph CLIENT["1. Pengguna & Browser"]
        BROWSER["Pengguna (ADMIN / TEKNISI / UNIVERSITAS)\nWeb Browser (HTTP/HTTPS + Cookie fti_session)"]
    end

    subgraph FRONTEND["2. Frontend Next.js 16 (App Router + Security Headers)"]
        LAYOUTS["Server Component Layouts & Pages\n(/admin, /petugas, /universitas, /login)\nrequireAuth() & requireRole() - tanpa middleware.ts"]
        UI["React 19 Client UI\n(BarangManager, PinjamManager, LaporanManager,\nBarangDetailModal, halaman Universitas)"]
        ACTIONS["Next.js Server Actions\n(actions/auth.ts, actions/verifikasi.ts)\nLogin, Register, Change Password, Verifikasi"]
    end

    subgraph SECURITY["3. Authentication & RBAC Layer"]
        AUTH["lib/auth.ts & lib/session.ts\ncheckApiAuth() / getSession()\nVerifikasi JWT HS256 (jose) + Cek DB\n(role, statusVerifikasi, mustChangePassword, sessionVersion)\nbcryptjs password hash & lib/public-user.ts"]
    end

    subgraph BACKEND["4. Backend API Routes & Domain Services (app/api/** & lib/)"]
        API_CORE["API Operasional Inti\n/api/barang, /api/kategori, /api/ruangan,\n/api/peminjaman & /kembali (atomic tx),\n/api/users, /api/log, /api/dashboard/stats\n(QR cache terpisah: /api/barang/[id]/qr ke Barang.qrCode)"]
        API_EXP["API Pengeluaran, Upload, & Export\nPOST/GET /api/pengeluaran\nPUT/DELETE /api/pengeluaran/[id]\nPOST/DELETE /api/pengeluaran/[id]/nota\nGET /api/pengeluaran/export | GET /api/barang/[id]/invoice"]
        LAMP_SVC["Layanan Validasi & Lampiran\nlib/attachment-validation.ts (maks 5 MB, maks 5 file, magic bytes, SHA-256)\nlib/lampiran-service.ts\n(Upload staging + kompensasi, serializer aman,\npenghapusan 3-fase ACTIVE ke PENDING_DELETE ke delete)"]
        API_STREAM["Authenticated Attachment Streaming\nGET /api/lampiran/[id] (status ACTIVE only)\nDELETE /api/lampiran/[id] (3-fase retryable)\nHeaders: nosniff, private no-store, safe Content-Disposition"]
        API_LEGACY["Legacy Base64 Attachment Read (Transisi)\nGET /api/pengeluaran/[id]/nota/[index]\nDecode Base64 Data URL di server lalu stream terautentikasi\n(tanpa membocorkan Base64 di JSON list/detail)"]
        API_RETRY["Cron Endpoint & Retry Cleanup\nPOST /api/lampiran/cleanup (ADMIN)\nGET /api/cron/purge-expired (CRON_SECRET)\nretryPendingAttachmentDeletions() + purge barang lebih dari 6 hari\n[Jadwal cron produksi belum diverifikasi / belum dipastikan aktif]"]
        UTILS["Utilitas Server\nexceljs (Import .xlsx: /api/barang/import/preview)\nxlsx (Export CSV/XLSX: barang, peminjaman, pengeluaran)\nzod (Validasi Input: peminjaman, pengeluaran, register)\nqrcode (QR Aset: /api/barang/[id]/qr & qr-bulk - bukan lampiran)"]
    end

    subgraph DATA["5-6. Data Access & Database Layer"]
        PRISMA["Prisma ORM 7.9.1\nlib/prisma.ts + @prisma/adapter-pg (PrismaPg)\nInteractive $transaction & Conditional updateMany"]
        PG[("PostgreSQL Database (9 Tabel Domain)\nMetadata: LampiranPengeluaran + 8 tabel inti\nTransisi: Pengeluaran.notaUrls (Base64 legacy)\nTerpisah: Barang.qrCode (cache QR)\n[Lokal fti_uksw_db terverifikasi; DB produksi belum diverifikasi]")]
    end

    subgraph STORAGE["7-9. Attachment Storage Layer (lib/storage/)"]
        ADAPTER["Storage Abstraction (Adapter Pattern)\nlib/storage/index.ts & types.ts (AttachmentStorage)\nlib/storage/config.ts (STORAGE_DRIVER: local | s3)\nlib/storage/key.ts (key terstruktur + anti-traversal)"]
        LOCAL[("Local Private Storage [Aktif Lokal]\nlib/storage/local-driver.ts (LocalStorageDriver)\nRoot privat di luar public/ (default ./storage/private)\nTerverifikasi lokal (unit + integrasi)")]
        S3[("S3-Compatible Storage Driver [Tersedia di Kode]\nlib/storage/s3-driver.ts (S3StorageDriver)\n@aws-sdk/client-s3 (R2 / MinIO / S3)\nTeruji mock; bucket produksi BELUM aktif/terkonfigurasi")]
    end

    BROWSER -->|"Navigasi halaman"| LAYOUTS
    BROWSER -->|"Form auth / verifikasi"| ACTIONS
    BROWSER -->|"Fetch JSON / multipart upload"| UI
    LAYOUTS -->|"Render & hidrasi"| UI
    LAYOUTS -->|"Verifikasi sesi & role"| AUTH
    ACTIONS -->|"Verifikasi & buat sesi"| AUTH

    UI -->|"Operasi aset, pinjam, user, log"| API_CORE
    UI -->|"CRUD pengeluaran & upload nota"| API_EXP
    UI -->|"Preview / unduh / hapus lampiran baru"| API_STREAM
    UI -->|"Preview / unduh nota Base64 lama"| API_LEGACY
    UI -->|"Trigger retry cleanup (ADMIN)"| API_RETRY

    API_CORE -->|"checkApiAuth + RBAC"| AUTH
    API_EXP -->|"checkApiAuth + RBAC"| AUTH
    API_STREAM -->|"checkApiAuth + RBAC"| AUTH
    API_LEGACY -->|"checkApiAuth + RBAC"| AUTH
    API_RETRY -->|"checkApiAuth ADMIN / CRON_SECRET"| AUTH

    AUTH -->|"Cek user & sessionVersion"| PRISMA
    API_CORE -->|"Query & $transaction"| PRISMA
    API_CORE -.->|"exceljs (import), xlsx (export), qrcode, zod"| UTILS
    API_EXP -.->|"xlsx (export pengeluaran), zod (validasi input)"| UTILS

    API_EXP -->|"Validasi, staging, serialize, delete"| LAMP_SVC
    API_STREAM -->|"Stream headers & 3-fase delete"| LAMP_SVC
    API_LEGACY -->|"decodeLegacyNotaDataUrl & stream"| LAMP_SVC
    API_RETRY -->|"retryPendingAttachmentDeletions"| LAMP_SVC

    LAMP_SVC -->|"Metadata & status transaksi"| PRISMA
    API_EXP -->|"Query Pengeluaran & Lampiran"| PRISMA
    API_STREAM -->|"Cek metadata ACTIVE & parent"| PRISMA
    API_LEGACY -->|"Baca Pengeluaran.notaUrls"| PRISMA
    API_RETRY -->|"Scan PENDING_DELETE & purge"| PRISMA

    PRISMA <-->|"SQL / Connection Pool"| PG

    LAMP_SVC -->|"putObject / deleteObject"| ADAPTER
    API_STREAM -->|"getObjectStream (key)"| ADAPTER

    ADAPTER -->|"STORAGE_DRIVER=local (aktif lokal)"| LOCAL
    ADAPTER -.->|"STORAGE_DRIVER=s3 (belum aktif di produksi)"| S3
```

---

## 2. Diagram Alur Lampiran Aktual (Upload, Baca/Download, & Penghapusan 3-Fase)

```mermaid
flowchart LR
    subgraph UPLOAD["A. Alur Upload Lampiran (ADMIN Only)"]
        U1["POST /api/pengeluaran\nPUT /api/pengeluaran/[id]\nPOST /api/pengeluaran/[id]/nota"]
        U2["checkApiAuth() + Role ADMIN\nvalidateUploadedFiles()\n(maks 5 MB, maks 5 file, magic bytes, DOCX MIME, SHA-256)"]
        U3["stageAttachmentsToStorage()\nAttachmentStorage.putObject(key)"]
        U4["Prisma create LampiranPengeluaran\n(notaUrls: []) + LogAktivitas"]
        U5["Jika DB gagal:\ncompensateUploadedObjects()\nhapus objek yatim di storage"]
        U1 --> U2 --> U3 --> U4
        U4 -.->|"Rollback / Error DB"| U5
    end

    subgraph READ["B. Alur Baca / Download Terautentikasi (ADMIN / TEKNISI / UNIVERSITAS)"]
        R1["Lampiran Modern:\nGET /api/lampiran/[id]"]
        R2["Cek sesi + RBAC +\nstatus == ACTIVE + parent ada"]
        R3["AttachmentStorage.getObjectStream(storageKey)\nStream + nosniff + private no-store\n+ sanitized Content-Disposition"]
        R4["Lampiran Legacy (Transisi):\nGET /api/pengeluaran/[id]/nota/[index]"]
        R5["Cek sesi + RBAC +\nBaca Pengeluaran.notaUrls[index]\ndecodeLegacyNotaDataUrl() lalu Stream aman"]
        R1 --> R2 --> R3
        R4 --> R5
    end

    subgraph DEL["C. Alur Penghapusan 3-Fase & Retry (ADMIN Only)"]
        D1["DELETE /api/lampiran/[id]\nDELETE /api/pengeluaran/[id]/nota"]
        D2["Fase 1 ($transaction):\nupdateMany ACTIVE ke PENDING_DELETE\n+ LogAktivitas\n(Log gagal = rollback, storage utuh;\nduplikat serentak = 409)"]
        D3["Fase 2 (Storage):\ndeleteStorageObjectWithRetry()\n(idempoten jika file sudah hilang)"]
        D4["Fase 3 ($transaction):\nDELETE LampiranPengeluaran"]
        D5["Jika Fase 2/3 gagal:\nSimpan deleteError tersanitasi\nStatus tetap PENDING_DELETE (tersembunyi)\nReturn 502/500 retryable: true"]
        D6["Cron Endpoint & Retry Cleanup:\nPOST /api/lampiran/cleanup (ADMIN)\nGET /api/cron/purge-expired (CRON_SECRET)\nretryPendingAttachmentDeletions()\n[Jadwal cron produksi belum diverifikasi]"]
        D1 --> D2 --> D3 --> D4
        D3 -.->|"Storage gagal"| D5
        D4 -.->|"DB finalize gagal"| D5
        D5 --> D6 --> D3
    end
```

---

## 3. Batasan Lingkup & Status Kesiapan Komponen

### A. Pemisahan Fitur Terpisah & Kompatibilitas Transisi
- **QR Code Aset (`Barang.qrCode`):** Dihasilkan deterministik oleh `qrcode` melalui `GET /api/barang/[id]/qr` (`app/api/barang/[id]/qr/route.ts:9-26`) dan disimpan sebagai cache Data URL pada kolom `Barang.qrCode`. **Tidak termasuk** dalam migrasi penyimpanan lampiran.
- **Dukungan Pembacaan Base64 Lama (`Pengeluaran.notaUrls`):** Dipertahankan selama masa transisi melalui endpoint terautentikasi `GET /api/pengeluaran/[id]/nota/[index]` (`app/api/pengeluaran/[id]/nota/[index]/route.ts:17-52`). Endpoint daftar/detail (`GET /api/pengeluaran`, `GET /api/pengeluaran/[id]`, `GET /api/barang/[id]/invoice`) tidak lagi mengirim string Base64 mentah ke browser, melainkan URL endpoint terautentikasi via `serializePengeluaranResponse()`. Empat file lama di `public/uploads/nota/` tetap utuh.

### B. Pembedaan Implementasi Terverifikasi Lokal vs Belum Aktif di Produksi
- **Aktif & Terverifikasi Lokal:** Next.js 16 App Router, React 19 UI, Server Actions, JWT+DB `sessionVersion` RBAC, 36 berkas API Route Handlers, Prisma 7.9.1 + `@prisma/adapter-pg`, PostgreSQL lokal `fti_uksw_db`, Storage Adapter Pattern (`lib/storage/`), `LocalStorageDriver` (`./storage/private`), validasi file & SHA-256, streaming terautentikasi, penghapusan 3-fase *retryable*, retry cleanup, dan baca legacy Base64.
- **Tersedia di Kode, Belum Aktif di Produksi:** `S3StorageDriver` (`lib/storage/s3-driver.ts`, `@aws-sdk/client-s3`) telah selesai diimplementasikan dan lulus uji unit terhadap *mock client*, namun **belum terhubung ke bucket produksi/staging live** (R2/MinIO/S3) dan variabel `STORAGE_DRIVER=s3` + `S3_*` belum dikonfigurasi pada produksi.
- **Belum Dapat Diverifikasi / Belum Dikonfigurasi:** Database produksi (Neon/Vercel), environment variables produksi Vercel, jadwal cron produksi (`CRON_SECRET`), backfill Tahap 3, serta rencana Google OAuth/SSO dan hosting Cloudflare.

---

## 4. Peta Bukti Kode per Komponen

| No | Komponen Wajib | Lokasi File & Baris Implementasi |
| :-: | --- | --- |
| 1 | Pengguna & Browser | Cookie `fti_session` (`lib/session.ts:9,29-35`); client UI (`components/features/LaporanManager.tsx`, `BarangDetailModal.tsx`, `app/universitas/pembelian/page.tsx`) |
| 2 | Frontend Next.js | `next.config.ts:4-38`, `app/admin/layout.tsx:19-28`, `app/petugas/layout.tsx:17-26`, `app/universitas/layout.tsx:15-24`, `actions/auth.ts:1-134`, `actions/verifikasi.ts:1-33` |
| 3 | Authentication & RBAC | `lib/auth.ts:5-32`, `lib/session.ts:21-78`, `lib/public-user.ts`, `lib/lampiran-service.ts:18-19,80-86` |
| 4 | API Routes / Backend | 36 berkas di `app/api/**/route.ts` (termasuk `app/api/pengeluaran/**`, `app/api/lampiran/**`, `app/api/peminjaman/**`, `app/api/barang/**`, `app/api/cron/purge-expired/route.ts`) |
| 5 | Prisma ORM | `lib/prisma.ts:1-15` (`PrismaClient` 7.9.1 + `PrismaPg`), `prisma/schema.prisma:1-247` |
| 6 | PostgreSQL | 10 migrasi pada `prisma/migrations/`; database lokal `localhost:5432/fti_uksw_db` (9 tabel domain + `_prisma_migrations`) |
| 7 | Storage Abstraction | `lib/storage/types.ts`, `lib/storage/config.ts:31-83`, `lib/storage/key.ts`, `lib/storage/index.ts:22-43`, `.env.example:15-26` |
| 8 | Local Private Storage | `lib/storage/local-driver.ts:25-112` (menolak `public/`, validasi path traversal, idempoten `ENOENT`) |
| 9 | S3-Compatible Storage Driver | `lib/storage/s3-driver.ts:63-156` (`@aws-sdk/client-s3`: `PutObjectCommand`, `GetObjectCommand`, `DeleteObjectCommand`; teruji mock di `tests/whitebox/attachment-storage.test.ts`) |
| 10 | Authenticated Attachment Streaming | `app/api/lampiran/[id]/route.ts:18-65`, `lib/lampiran-service.ts:88-140` (`buildStreamingFileResponse`, `buildSafeContentDisposition`) |
| 11 | Legacy Base64 Attachment Read | `app/api/pengeluaran/[id]/nota/[index]/route.ts:17-52`, `lib/lampiran-service.ts:149-164` (`decodeLegacyNotaDataUrl`) |

---

## 5. Checklist Verifikasi Arsitektur

- [x] Seluruh 11 komponen wajib tercakup pada diagram utama (`ARCHITECTURE_UPDATED.md` & `ARCHITECTURE_UPDATED.mmd`).
- [x] Alur upload, baca/download (modern & legacy), serta penghapusan 3-fase + retry digambarkan sesuai kode aktual.
- [x] Perbedaan komponen aktif lokal (`LocalStorageDriver`, `fti_uksw_db`) vs tersedia di kode tetapi belum aktif di produksi (`S3StorageDriver`, bucket produksi, DB produksi) dinyatakan eksplisit.
- [x] Tidak ada klaim bucket produksi terhubung atau database produksi terverifikasi.
- [x] `Middleware` fiktif dari diagram lama telah dihapus dan diganti dengan mekanisme aktual (`requireRole()` di Server Component Layouts + `checkApiAuth()` + `getSession()` berbasis `sessionVersion`).
- [x] QR Code aset (`Barang.qrCode`) dipisahkan secara tegas dari migrasi penyimpanan lampiran.
- [x] Dukungan pembacaan data Base64 lama (`GET /api/pengeluaran/[id]/nota/[index]`) tetap tercakup.
- [x] Tidak ada perubahan pada kode aplikasi, schema Prisma, migrasi, database, environment variables, dokumen lama, maupun dokumen Word TTU.
