# Laporan Implementasi Attachment Storage — Tahap 2 (API, Backend Integration & Frontend)

Tanggal: 2026-12-02  
Acuan: Fondasi Tahap 1 (`ATTACHMENT_STORAGE_STAGE1_REPORT.md`) dan source code aktual.  
Batasan yang dipatuhi: tidak mengubah database produksi/Neon, tidak mengubah env Vercel, tidak menghubungkan ke bucket produksi, tidak menjalankan backfill Base64, tidak menghapus `Pengeluaran.notaUrls`, tidak menghapus 4 file lama di `public/uploads/nota/`, tidak mengubah `Barang.qrCode`, dan tidak melakukan deployment/commit/push.

---

## 1. Ringkasan Implementasi

1. **Layanan Lampiran Terpusat (`lib/lampiran-service.ts`):** Memusatkan otorisasi berbasis role & resource, sanitasi `Content-Disposition`, streaming Node `Readable` → Web `ReadableStream`, serialisasi respons aman tanpa Base64/`storageKey`/`sha256`, upload dengan kompensasi storage ↔ DB, penghapusan storage dengan retry, serta pembacaan aman Base64 legacy.
2. **Endpoint Lampiran Terautentikasi Baru:**
   - `GET /api/lampiran/[id]` — streaming file langsung dari Storage Adapter dengan header keamanan dan pemeriksaan sesi + role + eksistensi relasi `Pengeluaran`.
   - `DELETE /api/lampiran/[id]` — khusus `ADMIN`, menghapus objek fisik terlebih dahulu (dengan retry), lalu menghapus metadata dan mencatat `LogAktivitas` dalam satu transaksi Prisma tanpa menghapus `Pengeluaran` induk.
   - `GET /api/pengeluaran/[id]/nota/[index]` — streaming terautentikasi khusus lampiran Base64 lama pada `Pengeluaran.notaUrls` selama masa transisi tanpa mengubah data lama.
3. **Integrasi Seluruh Endpoint Pengeluaran, Invoice, & Export:**
   - `POST /api/pengeluaran`, `PUT /api/pengeluaran/[id]`, dan `POST /api/pengeluaran/[id]/nota` menggunakan validasi Stage 1 (`5 MB`, maks `5` file termasuk existing, magic bytes, SHA-256) dan `getAttachmentStorage()`, menyimpan metadata ke `LampiranPengeluaran`, serta **tidak lagi menyimpan Base64 ke `Pengeluaran.notaUrls`**.
   - `GET /api/pengeluaran`, `GET /api/pengeluaran/[id]`, dan `GET /api/barang/[id]/invoice` mengembalikan metadata `lampiran` + URL endpoint terautentikasi tanpa string Base64, tanpa `storageKey`, dan tanpa `sha256`.
   - `GET /api/pengeluaran/export` kini memakai Prisma explicit `select` tanpa `notaUrls` maupun `lampiran`.
4. **Integrasi Frontend:** `types/index.ts`, `components/features/LaporanManager.tsx`, `components/features/barang/BarangDetailModal.tsx`, dan `app/universitas/pembelian/page.tsx` diperbarui untuk memakai metadata `lampiran`, preview/unduh lewat endpoint streaming terautentikasi, penghapusan lewat `DELETE /api/lampiran/[id]`, loading state saat upload, dan pesan error yang jelas.

---

## 2. Daftar Endpoint yang Dibuat dan Diubah

| Endpoint | Status | Ringkasan Peran |
|---|---|---|
| `GET /api/lampiran/[id]` | **Baru** | Streaming terautentikasi dari Storage Adapter (`getObjectStream`) dengan header keamanan (`nosniff`, `private, no-store`, sanitized `Content-Disposition`). |
| `DELETE /api/lampiran/[id]` | **Baru** | Khusus `ADMIN`; hapus objek storage (retry 2x) → transaksi hapus `LampiranPengeluaran` + catat `LogAktivitas` (`DELETE`). |
| `GET /api/pengeluaran/[id]/nota/[index]` | **Baru** | Streaming terautentikasi khusus Base64 legacy di `Pengeluaran.notaUrls` selama masa transisi (read-only). |
| `GET /api/pengeluaran` | **Diubah** | Mengembalikan `lampiran` (metadata aman) dan `notaUrls` berisi URL endpoint terautentikasi (0 Base64). |
| `POST /api/pengeluaran` | **Diubah** | Validasi penuh (`lib/pengeluaran-input.ts` → `lib/attachment-validation.ts`), upload via Storage Adapter dengan kompensasi, simpan `LampiranPengeluaran` (`notaUrls: []`), catat `LogAktivitas` beserta ID lampiran. |
| `GET /api/pengeluaran/[id]` | **Diubah** | Mengembalikan detail pengeluaran + `lampiran` aman tanpa Base64/`storageKey`/`sha256`. |
| `PUT /api/pengeluaran/[id]` | **Diubah** | Validasi kuota 5 file termasuk lampiran existing (`lampiran.length + notaUrls.length`), upload + kompensasi, tidak menimpa/menghapus lampiran lama. |
| `DELETE /api/pengeluaran/[id]` | **Diubah** | Menghapus objek fisik semua `lampiran` terkait terlebih dahulu (dengan retry) sebelum menghapus `Pengeluaran` & mencatat `LogAktivitas`. |
| `POST /api/pengeluaran/[id]/nota` | **Diubah** | Upload nota tambahan via Storage Adapter, validasi kuota 5 file total, transaksi simpan `LampiranPengeluaran` + catat `LogAktivitas` (`CREATE`), kompensasi jika DB gagal. |
| `DELETE /api/pengeluaran/[id]/nota` | **Diubah** | Mendukung hapus lampiran baru via `attachmentId` maupun legacy via `legacyIndex`/`url`, lengkap dengan `LogAktivitas`. |
| `GET /api/barang/[id]/invoice` | **Diubah** | Menyertakan `lampiran` aman dan menyerialisasi semua pengeluaran terkait agar 0 Base64 bocor. |
| `GET /api/pengeluaran/export` | **Diubah** | Menggunakan explicit Prisma `select` (hanya `id, tanggal, judul, pembelianKe, jenis, nominal, deskripsi`) — tidak menarik `notaUrls` atau `lampiran`. |

---

## 3. Perubahan Response API

Setiap record pengeluaran pada `GET /api/pengeluaran`, `GET /api/pengeluaran/[id]`, `POST /api/pengeluaran`, `PUT /api/pengeluaran/[id]`, `POST/DELETE /api/pengeluaran/[id]/nota`, dan `GET /api/barang/[id]/invoice` kini menyertakan:

```json
{
  "lampiran": [
    {
      "id": "<uuid>",
      "originalName": "nota-pembelian.pdf",
      "mimeType": "application/pdf",
      "sizeBytes": 12345,
      "createdAt": "2026-12-02T08:00:00.000Z",
      "url": "/api/lampiran/<uuid>",
      "isLegacy": false
    }
  ],
  "notaUrls": ["/api/lampiran/<uuid>"]
}
```

- **Tidak pernah dikirim:** string `data:...;base64,...`, `storageKey`, `storageDriver`, `sha256`, atau credential.
- **Kompatibilitas consumer:** field `notaUrls` tetap ada sebagai array URL endpoint terautentikasi agar komponen atau test lama yang mengecek `notaUrls.length` tetap berfungsi tanpa kebocoran Base64.

---

## 4. Perubahan Frontend

- **`types/index.ts`:** Menambah interface `LampiranPengeluaranItem` dan field `lampiran?: LampiranPengeluaranItem[]` pada `Pengeluaran`.
- **`components/features/LaporanManager.tsx`:**
  - Membaca `p.lampiran` (dengan fallback `resolveAttachments` bila perlu) — tidak bergantung pada Base64 `notaUrls`.
  - Modal Invoice menampilkan metadata (`originalName`, ukuran terformat), preview gambar/PDF via URL streaming terautentikasi, tombol unduh (`?download=1`), penghapusan lampiran baru via `DELETE /api/lampiran/[id]`, serta loading state (`uploadingNota`) dan pesan error API yang jelas saat upload gagal.
- **`components/features/barang/BarangDetailModal.tsx`:** Menampilkan `originalName` & ukuran file, preview `<img>`/`<iframe>`, dan link unduh (`?download=1`) melalui URL terautentikasi.
- **`app/universitas/pembelian/page.tsx`:** Membuka lampiran melalui URL terautentikasi `/api/lampiran/[id]` (atau `/api/pengeluaran/[id]/nota/[index]` untuk legacy), sekaligus memperbaiki masalah browser modern yang memblokir `target="_blank"` ke `data:` URL.

---

## 5. Mekanisme Authorization & Keamanan

- **Role aktual (`prisma/schema.prisma`):** `ADMIN`, `TEKNISI`, `UNIVERSITAS` (`SUPERADMIN` tidak ada di schema/session aktif; dicatat sebagai temuan konsistensi dari Tahap 1).
- **Akses baca (`GET /api/lampiran/[id]`, `GET /api/pengeluaran/[id]/nota/[index]`, `GET /api/pengeluaran*`, `GET /api/barang/[id]/invoice`):**
  1. `checkApiAuth()` menolak anonim (`401`) serta akun `PENDING`/`REJECTED`/`mustChangePassword` (`403`) berbasis sesi DB terbaru (`sessionVersion`).
  2. `canReadPengeluaran(session.role)` membatasi hanya `ADMIN`, `TEKNISI`, dan `UNIVERSITAS` (`403` untuk role di luar allowlist).
  3. Verifikasi resource & relasi: `GET /api/lampiran/[id]` memeriksa keberadaan `LampiranPengeluaran` **dan** relasi `pengeluaran` induk sebelum mengakses storage; jika tidak ditemukan mengembalikan `404` seragam tanpa membocorkan metadata.
- **Akses mutasi (`POST/PUT/DELETE` pengeluaran & `DELETE /api/lampiran/[id]`):** dibatasi ketat hanya untuk `ADMIN` (`canMutatePengeluaran`).
- **Header keamanan streaming:** `Content-Type` dari metadata tervalidasi, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, dan `Content-Disposition` tersanitasi (menghapus CR/LF, kutip, path separator, serta menyertakan `filename*` RFC 5987; `inline` hanya untuk gambar/PDF aman, `attachment` untuk `.doc`/`.docx` atau `?download=1`).

---

## 6. Mekanisme Kompensasi Storage ↔ Database

- **Upload (`POST /api/pengeluaran`, `PUT /api/pengeluaran/[id]`, `POST /api/pengeluaran/[id]/nota`):**
  1. Validasi penuh dilakukan sebelum menyentuh storage/DB.
  2. `stageAttachmentsToStorage` mengunggah file ke Storage Adapter; jika file ke-N gagal, seluruh file 1..(N-1) langsung dibersihkan (`compensateUploadedObjects`).
  3. Jika insert/update database atau pencatatan `LogAktivitas` gagal setelah upload storage sukses, blok `catch` menjalankan `compensateUploadedObjects` untuk menghapus objek yang baru diunggah (dengan retry 2x + logging aman bila cleanup gagal) dan mengembalikan HTTP `500` (tidak pernah mengembalikan status sukses palsu).
- **Delete (`DELETE /api/lampiran/[id]`, `DELETE /api/pengeluaran/[id]`):**
  1. Menghapus objek fisik di storage terlebih dahulu via `deleteStorageObjectWithRetry` (2 percobaan).
  2. Jika penghapusan storage gagal, operasi dihentikan (`502`) dan metadata database **tidak dihapus** agar tidak terbentuk file yatim yang hilang referensinya.
  3. Setelah storage bersih, metadata dihapus bersama pencatatan `LogAktivitas` dalam satu `prisma.$transaction`.

---

## 7. Penanganan Base64 Legacy

- Kolom `Pengeluaran.notaUrls` dan 4 file di `public/uploads/nota/` **tidak dihapus dan tidak diubah**.
- Jika suatu baris `Pengeluaran` masih memiliki elemen `data:<mime>;base64,...` di `notaUrls`, `serializePengeluaranResponse` mengubahnya menjadi metadata ringan ber-flag `isLegacy: true` dengan URL `/api/pengeluaran/{id}/nota/{index}`.
- `GET /api/pengeluaran/[id]/nota/[index]` memverifikasi autentikasi + role, mendekode Base64 secara ketat (hanya allowlist MIME aman), lalu mengirimkannya sebagai stream ber-header keamanan tanpa pernah menulis/mengubah DB dan tanpa membuat URL publik.

---

## 8. Perubahan Query Export (`GET /api/pengeluaran/export`)

```ts
const data = await prisma.pengeluaran.findMany({
  where,
  orderBy: { tanggal: "desc" },
  select: {
    id: true,
    tanggal: true,
    judul: true,
    pembelianKe: true,
    jenis: true,
    nominal: true,
    deskripsi: true,
  },
});
```

- Tidak mengambil `notaUrls` maupun relasi `lampiran` dari PostgreSQL.
- Kolom CSV/XLSX (`NO, KODE, TANGGAL, JUDUL, PEMBELIAN KE, JENIS, NOMINAL, KETERANGAN`) dan perhitungannya tidak berubah.

---

## 9. Hasil Seluruh Pengujian & Verifikasi

| Pemeriksaan | Perintah | Hasil | Detail & Bukti |
|---|---|---|---|
| **TypeScript Check** | `npx tsc --noEmit --incremental false --pretty false` | **LULUS (`exit 0`)** | `0` diagnostic error pada seluruh proyek. |
| **Production Build** | `bun run build` | **LULUS (`exit 0`)** | Prisma Client `7.9.1` (`122ms`), Compiled `5.7s`, **`Running TypeScript` `12.3s` (0 error tanpa `ignoreBuildErrors`)**, `37/37` static pages; rute baru `/api/lampiran/[id]` & `/api/pengeluaran/[id]/nota/[index]` terbangun. |
| **Vitest Unit & API Suite** | `bunx vitest run` | **59/59 PASS** | `tests/whitebox/attachment-stage2-api.test.ts` (**15/15 PASS**), `tests/whitebox/attachment-storage.test.ts` (**17/17 PASS**), `tests/whitebox/peminjaman-route.test.ts` (**27/27 PASS**). |
| **Node Unit & Security Suite** | `node --test tests/*.test.mjs` | **119/119 PASS** | Mencakup `api-user-privacy`, `peminjaman-deadline`, `peminjaman-input`, `pengeluaran-input`, dan `session-access` (termasuk pengujian otomatis penolakan sesi tidak sah pada seluruh handler API terproteksi, termasuk 3 handler baru Stage 2). |
| **Integration Test (HTTP + Prisma + PostgreSQL + Local Storage)** | `node --test tests/pengeluaran-input.integration.mjs tests/peminjaman-concurrency.integration.mjs` | **19/19 PASS** | `pengeluaran-input.integration.mjs` (**8/8 PASS**: upload PDF/PNG ke storage lokal, `0` Base64 di `notaUrls`, download stream terautentikasi, delete RBAC, legacy Base64 streaming, export tanpa Base64) + `peminjaman-concurrency.integration.mjs` (**11/11 PASS**: regresi peminjaman & pengembalian bersamaan). |
| **Kebersihan & Integritas DB Lokal** | `psql` read-only check | **BERSIH & UTUH** | Sisa DB uji sementara (`fti_loan_test_*`, `fti_expense_test_*`) = **`0`**; DB lokal `fti_uksw_db` tetap utuh (`tables=10`, `users=4`, `barang=981`, `peminjaman=3`, `pengeluaran=0`, `lampiran=0`). |
| **4 File Lama `public/uploads/nota/`** | `Get-ChildItem` | **4/4 UTUH** | Tidak dihapus, dipindahkan, maupun diubah. |

---

## 10. Daftar File yang Dibuat dan Diubah

- **Dibuat (4 file):**
  - `lib/lampiran-service.ts`
  - `app/api/lampiran/[id]/route.ts`
  - `app/api/pengeluaran/[id]/nota/[index]/route.ts`
  - `tests/whitebox/attachment-stage2-api.test.ts`
- **Diubah (14 file):**
  - `lib/pengeluaran-input.ts`
  - `lib/attachment-validation.ts` (penyesuaian named import `node:crypto` & namespace import `node:path` agar kompatibel dengan VM loader CJS)
  - `lib/storage/config.ts`, `lib/storage/key.ts`, `lib/storage/local-driver.ts`, `lib/storage/s3-driver.ts`, `lib/storage/index.ts` (import `@/lib/storage/...` & `process.cwd` guard)
  - `app/api/pengeluaran/route.ts`
  - `app/api/pengeluaran/[id]/route.ts`
  - `app/api/pengeluaran/[id]/nota/route.ts`
  - `app/api/barang/[id]/invoice/route.ts`
  - `app/api/pengeluaran/export/route.ts`
  - `types/index.ts`
  - `components/features/LaporanManager.tsx`
  - `components/features/barang/BarangDetailModal.tsx`
  - `app/universitas/pembelian/page.tsx`
  - `tests/api-user-privacy.test.mjs`, `tests/pengeluaran-input.test.mjs`, `tests/pengeluaran-input.integration.mjs`

---

## 11. Temuan Tambahan (Dicatat Tanpa Mengubah di Luar Scope)

1. **Override `Cache-Control` oleh `next.config.ts`:** Route handler `GET /api/lampiran/[id]` menetapkan `Cache-Control: private, no-store` (terverifikasi pada unit test), namun pada server produksi Next.js, konfigurasi global `headers()` pada `next.config.ts:20-25` untuk `/api/:path*` menimpanya menjadi `Cache-Control: no-store, max-age=0`. Keduanya tetap melarang penyimpanan cache (`no-store`), sehingga `next.config.ts` tidak diubah pada tahap ini.
2. **Pembacaan kolom `notaUrls` di sisi server saat list (`GET /api/pengeluaran`):** Selama masa transisi dual-read, `GET /api/pengeluaran` masih membaca `notaUrls` secara internal di server untuk menghitung metadata lampiran legacy sebelum membuang seluruh Base64 dari JSON respons. Ketika kolom `notaUrls` sudah dikosongkan/dihapus pada Tahap 4, overhead baca di sisi server tersebut akan hilang sepenuhnya.

---

## 12. Risiko yang Belum Diselesaikan

1. **Database produksi di Vercel & konfigurasi bucket S3/R2:** Belum dikonfigurasi; pengujian live S3 ke Cloudflare R2/MinIO belum dijalankan.
2. **4 file lama di `public/uploads/nota/`:** Masih dipertahankan sementara dan masih berada di dalam `public/`.
3. **Kegagalan parsial saat `DELETE /api/lampiran/[id]` jika storage berhasil terhapus tetapi DB commit gagal:** Sangat jarang terjadi, namun bila DB turun tepat setelah storage terhapus, metadata akan menunjuk objek yang sudah tidak ada (`GET` akan mengembalikan `404` bersih, dan retry `DELETE` tetap berhasil karena `deleteObject` idempoten).

---

## 13. Pekerjaan untuk Tahap 3 dan Tahap 4 (Menunggu Persetujuan Terpisah)

- **Tahap 3 (Backfill & Verifikasi Migrasi Data):**
  - Audit database produksi final (bila ada selain Neon `neondb`).
  - Menyusun & menjalankan script backfill idempoten (`--dry-run` + verifikasi SHA-256 & `sizeBytes`) untuk memindahkan seluruh `Pengeluaran.notaUrls` Base64 ke Storage Adapter + `LampiranPengeluaran`.
  - Menguji driver S3 terhadap instance MinIO/Cloudflare R2 target.
- **Tahap 4 (Cleanup & Cutover):**
  - Mengosongkan & menghapus kolom `Pengeluaran.notaUrls` serta endpoint transisi `/api/pengeluaran/[id]/nota/[index]` setelah verifikasi integritas 100%.
  - Menghapus 4 file lama di `public/uploads/nota/` setelah dipastikan tidak ada referensi.
  - Menyelesaikan konfigurasi volume Docker / env produksi, commit, dan deployment.
