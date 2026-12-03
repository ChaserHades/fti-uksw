# Laporan Pre-Implementation Audit & Backup — Arsitektur Penyimpanan Lampiran

Tanggal: 2026-12-02  
Acuan: `ATTACHMENT_STORAGE_AUDIT.md` dan keputusan arsitektur yang disetujui.  
Batasan yang dipatuhi: seluruh pemeriksaan bersifat **read-only**; tidak ada perubahan source code, `schema.prisma`, migrasi, konfigurasi, data database, maupun 4 file lama di `public/uploads/nota/`; tidak ada commit/push; tidak ada credential/connection string yang ditampilkan.

---

## 1. Executive Summary

- **Audit Database:** Kedua database yang terkonfigurasi di `.env` telah diaudit secara read-only:
  - **Remote Neon (`neondb`):** dapat diakses, namun **kosong total (`0` tabel di seluruh skema non-sistem, `0` migrasi)**.
  - **Lokal aktif (`fti_uksw_db`):** berisi 9 tabel lengkap (`8` migrasi), namun memiliki **`0` record `Pengeluaran`** dan **`0` lampiran Base64**.
- **Backup & Verifikasi Restore:** Backup penuh `pg_dump` (format custom) terhadap `fti_uksw_db` berhasil dibuat di luar repositori (`exit code 0`), diverifikasi checksum SHA-256, diverifikasi TOC (`64` entri), dan **berhasil di-restore penuh** ke database sementara terisolasi dengan jumlah tabel & baris 100% identik (`9` tabel, `981` barang, `4` user, `3` peminjaman, `0` pengeluaran).
- **Audit Keamanan:** Ditemukan 1 temuan **Critical**, 3 **High**, 5 **Medium**, dan 2 **Low** pada implementasi lampiran saat ini.
- **Kesimpulan Kesiapan:**
  - **READY** untuk memulai implementasi kode & migrasi skema Tahap 1 di lingkungan lokal/staging (driver `local` + `s3` adapter, model `LampiranPengeluaran`, endpoint `/api/lampiran/[id]`, validasi 5 MB / 5 file / magic bytes, tetap mempertahankan `notaUrls` dan 4 file lama).
  - **NOT READY** untuk cutover produksi ke S3/R2 sampai dikonfirmasi (1) apakah ada database produksi lain di Vercel selain Neon `neondb` yang kosong, dan (2) target infrastruktur produksi final (MinIO/Docker volume vs Cloudflare R2).

---

## 2. Status Koneksi Database Produksi & Lokal

| Target | Sumber Konfigurasi | Host & Database (Tanpa Credential) | Versi PostgreSQL | Status Koneksi | Skema & Migrasi |
|---|---|---|---|---|---|
| **Remote (Neon)** | `# DIRECT_URL` (dikomentari di `.env`) | `<redacted-neon-host>:5432` / `neondb` (`sslmode=require`) | PostgreSQL `18.7` | **Tersambung (READ ONLY)** | **0 tabel** (seluruh skema non-sistem), **0 migrasi** |
| **Lokal (Aktif)** | `DATABASE_URL` (aktif di `.env`) | `localhost:5432` / `fti_uksw_db` | PostgreSQL `18.4` | **Tersambung (READ ONLY)** | **9 tabel** (`public`), **8 migrasi** |

- **FACT:** Koneksi remote Neon yang tersimpan di `.env` tidak memiliki tabel aplikasi sama sekali. Tidak ditemukan URL database produksi lain di repositori maupun environment lokal.
- **RISK:** Jika deployment aktif (mis. Vercel) menggunakan connection string database produksi lain yang hanya disimpan di dashboard hosting, data lampiran pada database tersebut belum teraudit dari lingkungan lokal ini.
- **RECOMMENDATION:** Sebelum menjalankan migrasi di lingkungan produksi, konfirmasikan apakah ada database produksi aktif selain `neondb` di atas; bila ada, jalankan script audit read-only yang sama di lingkungan tersebut terlebih dahulu.

---

## 3. Hasil Audit Jumlah dan Kondisi Lampiran

| No | Metrik Pemeriksaan | Remote Neon (`neondb`) | Lokal Aktif (`fti_uksw_db`) |
|---|---|---|---|
| 1 | Identitas database | `neondb` (kosong, belum dimigrasi) | `fti_uksw_db` (aktif development) |
| 2 | Total record `Pengeluaran` | `0` (tabel belum ada) | `0` |
| 3 | Record `Pengeluaran` dengan `notaUrls` tidak kosong | `0` | `0` |
| 4 | Jumlah keseluruhan lampiran Base64 (`notaUrls`) | `0` | `0` |
| 5 | Distribusi MIME type & ekstensi lampiran | Tidak ada (`{}`) | Tidak ada (`{}`) |
| 6 | Estimasi total ukuran lampiran (byte / MB) | `0 B` (`0,000 MB`) | `0 B` (`0,000 MB`) |
| 7 | Jumlah lampiran tidak valid / gagal didekode | `0` | `0` |
| 8 | URL/path lama mengarah ke `/uploads/nota/` di DB | `0` | `0` |
| 9 | Data lampiran berpotensi duplikat (SHA-256) | `0` | `0` |
| 10 | Record tidak konsisten / orphan FK | `0` | `0` |
| *Ref* | `Barang` total / dengan `qrCode` / dengan `foto` | `0 / 0 / 0` | `981 / 1 / 0` |

- **FACT:** Pada kedua database yang dapat diakses dari lingkungan proyek, terdapat **0 lampiran `notaUrls`** sehingga saat ini tidak ada data Base64 lama yang berisiko hilang saat skema `LampiranPengeluaran` ditambahkan. Sementara itu, di repositori lokal terdapat 4 file lama pada `public/uploads/nota/` (~2,5 MB) yang dipertahankan sementara sesuai keputusan Anda.
- **RISK:** Jika terdapat database produksi terpisah di luar `.env` lokal, jumlah lampiran di sana masih belum diketahui.
- **RECOMMENDATION:** Tetap bangun script backfill idempoten + `--dry-run` dan pertahankan kolom `notaUrls` selama masa transisi agar siap memigrasikan data bila database produksi lain ditemukan kemudian.

---

## 4. Hasil Audit Keamanan

### Critical

| ID | Temuan | Bukti Kode | Detail (FACT / RISK / RECOMMENDATION) |
|---|---|---|---|
| **SEC-01** | **Tidak ada batas ukuran & jumlah file upload + seluruh file dibaca ke RAM sebagai Base64** | `lib/pengeluaran-input.ts:59-68`, `app/api/pengeluaran/route.ts:94-112`, `app/api/pengeluaran/[id]/route.ts:38-57`, `app/api/pengeluaran/[id]/nota/route.ts:18-38` | **FACT:** Tidak ada cek `nota.size` maupun jumlah elemen `form.getAll("nota")`. Seluruh file dimuat penuh via `arrayBuffer()` lalu diubah ke Base64.<br>**RISK:** Upload file besar atau banyak sekaligus dapat memicu kehabisan memori (DoS/OOM) pada server Node.js dan pembengkakan tabel PostgreSQL.<br>**RECOMMENDATION:** Terapkan batas ketat `5 MB` per file dan maks `5` file per transaksi di layer validasi terpusat sebelum membaca/menyimpan biner. |

### High

| ID | Temuan | Bukti Kode | Detail (FACT / RISK / RECOMMENDATION) |
|---|---|---|---|
| **SEC-02** | **Validasi file hanya berdasarkan ekstensi nama file (rentan MIME spoofing)** | `lib/pengeluaran-input.ts:63-66`, `app/api/pengeluaran/[id]/nota/route.ts:22-37` | **FACT:** Hanya memeriksa suffix `nota.name.split(".").pop()`; MIME ditentukan dari ekstensi tanpa memeriksa konten biner. Ekstensi `.docx` juga keliru dipetakan ke `application/msword`.<br>**RISK:** File HTML/SVG/skrip atau biner berbahaya dapat disamarkan sebagai `.png`/`.pdf` dan dieksekusi saat dirender dalam `<iframe>` atau browser.<br>**RECOMMENDATION:** Verifikasi magic bytes biner (JPEG, PNG, GIF, WEBP, PDF, DOC, DOCX) dan cocokkan dengan MIME type yang benar; tolak file yang tidak cocok. |
| **SEC-03** | **File lama di `public/uploads/nota/` dapat diakses publik tanpa autentikasi RBAC** | `public/uploads/nota/*` (4 file ter-track di Git), `Dockerfile:43` (`COPY public ./public`) | **FACT:** 4 file bukti nota (3 PNG, 1 PDF) berada di dalam `public/` sehingga disajikan langsung oleh Next.js tanpa melewati `checkApiAuth()`.<br>**RISK:** Kebocoran dokumen bukti pembayaran tanpa login jika URL diketahui atau terindeks.<br>**RECOMMENDATION:** Pertahankan sementara sesuai keputusan tahap ini; jangan pernah menyimpan lampiran baru di `public/`. Simpan driver lokal di direktori private di luar `public/` dan layani hanya lewat `/api/lampiran/[id]`. |
| **SEC-04** | **Kebocoran payload Base64 penuh di list API dan ekspor tanpa `select`** | `app/api/pengeluaran/route.ts:39-46`, `app/api/pengeluaran/export/route.ts:27-30`, `app/api/barang/[id]/invoice/route.ts:25-27,44-47` | **FACT:** `GET /api/pengeluaran` (limit hingga 500) dan `GET /api/barang/[id]/invoice` mengirim seluruh array Base64 pada JSON; `export/route.ts` menarik seluruh `notaUrls` ke memori meski tidak diekspor.<br>**RISK:** Pembengkakan payload respons, lambatnya halaman Cashflow, dan tingginya konsumsi RAM server.<br>**RECOMMENDATION:** Kembalikan hanya metadata ringan (`id`, `originalName`, `mimeType`, `sizeBytes`, `url: "/api/lampiran/<id>"`) pada list/detail API, dan gunakan `select` eksplisit pada `export`. |

### Medium

| ID | Temuan | Bukti Kode | Detail (FACT / RISK / RECOMMENDATION) |
|---|---|---|---|
| **SEC-05** | **Belum ada proteksi path traversal & sanitasi `storageKey` (untuk implementasi storage baru)** | Belum ada modul storage (`lib/storage/` belum dibuat) | **FACT:** Saat ini belum ada akses disk pada endpoint aktif.<br>**RISK:** Pada driver local filesystem, memakai nama file pengguna langsung sebagai path membuka celah path traversal (`../`) atau overwrite file lain.<br>**RECOMMENDATION:** Bangun `storageKey` murni dari ID ter-generate (`pengeluaran/{YYYY}/{MM}/{pengeluaranId}/{attachmentId}.{ext}`), verifikasi `path.resolve(root, key).startsWith(root)`, dan sanitasi `originalName` untuk header `Content-Disposition`. |
| **SEC-06** | **Risiko file yatim (orphan object) saat kegagalan parsial DB ↔ Storage** | `app/api/pengeluaran/route.ts:93-151`, `app/api/pengeluaran/[id]/route.ts:36-126`, `app/api/pengeluaran/[id]/nota/route.ts:38-45` | **FACT:** Saat ini penyimpanan berada di satu kolom DB; setelah dipisah ke object storage, penulisan storage dan DB menjadi dua sistem terpisah.<br>**RISK:** Jika upload storage sukses lalu `prisma.create` gagal (atau sebaliknya saat delete), akan muncul file yatim atau broken link.<br>**RECOMMENDATION:** Pada upload: simpan ke storage dulu lalu insert DB; jika DB gagal, jalankan kompensasi `deleteObject`. Pada delete: hapus metadata DB dalam transaksi terlebih dahulu, lalu hapus objek storage (catat kegagalan hapus objek ke log). |
| **SEC-07** | **Operasi tambah/hapus nota di `/api/pengeluaran/[id]/nota` tidak mencatat `LogAktivitas`** | `app/api/pengeluaran/[id]/nota/route.ts:39-45,62-70` | **FACT:** `POST` dan `DELETE` pada `/nota` tidak membuat entri `logAktivitas`, berbeda dengan `POST/PUT/DELETE` pada `/api/pengeluaran`.<br>**RISK:** Penghapusan atau penambahan bukti nota tidak meninggalkan jejak audit.<br>**RECOMMENDATION:** Catat `LogAktivitas` (`CREATE`/`DELETE` atau `UPDATE` pada entitas `PENGELUARAN`) setiap kali lampiran ditambah atau dihapus. |
| **SEC-08** | **Header respons file belum diatur (`Content-Disposition`, `Cache-Control`, `X-Content-Type-Options`)** | `next.config.ts:20-35` (sudah ada `no-store` di `/api/:path*` dan `nosniff` global), belum ada endpoint `/api/lampiran/[id]` | **FACT:** Belum ada endpoint streaming file.<br>**RISK:** Tanpa `Content-Disposition` yang tepat dan `Cache-Control: private, no-store`, browser dapat men-cache dokumen internal atau mengeksekusi konten aktif secara inline.<br>**RECOMMENDATION:** Pada `GET /api/lampiran/[id]`, paksa `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Disposition: inline` khusus gambar/PDF aman dan `attachment` untuk `.doc`/`.docx`. |
| **SEC-09** | **Credential storage & fallback default di `docker-compose.yml`** | `docker-compose.yml:11-12,23-24`, `.env` (belum ada env storage) | **FACT:** `docker-compose.yml` memuat credential default PostgreSQL dan fallback `JWT_SECRET`; belum ada variabel storage S3/R2.<br>**RISK:** Kredensial bucket S3/R2 dapat bocor jika ditulis di `docker-compose.yml`, log, atau respons error API.<br>**RECOMMENDATION:** Baca seluruh credential storage hanya dari environment variable (`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`), jangan pernah di-hardcode atau di-log. |

### Low

| ID | Temuan | Bukti Kode | Detail (FACT / RISK / RECOMMENDATION) |
|---|---|---|---|
| **SEC-10** | **Kontrol akses baca lampiran di `GET /api/pengeluaran` & `GET /api/barang/[id]/invoice`** | `app/api/pengeluaran/route.ts:10-11`, `app/api/pengeluaran/[id]/route.ts:12-13`, `app/api/barang/[id]/invoice/route.ts:17-18` | **FACT:** Semua role terautentikasi (`ADMIN`, `TEKNISI`, `UNIVERSITAS`) dengan status `APPROVED` dapat membaca pengeluaran & invoice aset melalui `checkApiAuth()`. Mutasi (`POST/PUT/DELETE`) dibatasi ketat hanya untuk `ADMIN`.<br>**RISK:** Sesuai matriks RBAC `docs/Alur_Sistem.md:218-219`, namun endpoint baru `/api/lampiran/[id]` harus tetap memverifikasi `checkApiAuth()` dan relasi record `Pengeluaran` yang valid.<br>**RECOMMENDATION:** Terapkan `checkApiAuth()` pada `GET /api/lampiran/[id]` (izin baca `ADMIN`, `TEKNISI`, `UNIVERSITAS`) dan `session.role === "ADMIN"` pada `DELETE /api/lampiran/[id]`. |
| **SEC-11** | **`DELETE /api/pengeluaran/[id]/nota` mencocokkan string Base64 penuh di body JSON** | `app/api/pengeluaran/[id]/nota/route.ts:54-60`, `components/features/LaporanManager.tsx:464` | **FACT:** Klien mengirim seluruh string Data URL kembali ke server hanya untuk menghapus 1 lampiran.<br>**RISK:** Boros bandwidth dan rawan gagal pada file besar.<br>**RECOMMENDATION:** Ganti penghapusan lampiran baru dengan `DELETE /api/lampiran/[id]` berbasis ID metadata (pertahankan kompatibilitas `DELETE /nota` hanya untuk fallback transisi `notaUrls`). |

---

## 5. Hasil Audit Infrastruktur Storage

| Aspek Infrastruktur | Status Aktual (FACT) | Keterangan |
|---|---|---|
| Target deployment di repositori | **Kombinasi (`Dockerfile`/`docker-compose.yml` + terhubung Vercel)** | `next.config.ts` memakai `output: "standalone"`. `Dockerfile` & `docker-compose.yml` tersedia (kontainer `fti_web` + `postgres:15`). Repo GitHub juga terhubung ke Vercel (`fti-uksw.vercel.app`, status deploy sebelumnya merah). |
| Persistensi filesystem server | **Bergantung target:** Persistent jika di VPS/Docker dengan volume; **Ephemeral jika di Vercel** | Pada `docker-compose.yml` saat ini hanya ada volume `pgdata` untuk PostgreSQL; **belum ada volume persistent** untuk storage aplikasi `web`. |
| Volume private untuk penyimpanan lokal | **Belum tersedia** | `docker-compose.yml` belum mendefinisikan volume mount untuk direktori private (mis. `/app/storage`). |
| MinIO / S3-compatible service | **Belum tersedia** | Tidak ada service MinIO di `docker-compose.yml` dan belum ada SDK S3 di `package.json`. |
| Cloudflare R2 | **Belum dikonfigurasi** | Tidak ada variabel `R2_*` / `S3_*` di `.env` maupun `.env.example`. |
| Mekanisme backup storage objek | **Belum ada** | Belum ada object storage aktif; backup database lokal baru dibuat manual pada tahap ini. |
| Pemisahan environment (`dev` / `staging` / `prod`) | **Parsial / sebagian belum diketahui** | Git memiliki branch `main` dan `staging`. `.env` lokal mengarah ke `localhost/fti_uksw_db` dengan Neon dikomentari. Konfigurasi environment variable di dashboard Vercel **belum diketahui** dari lingkungan lokal. |

---

## 6. Status Backup dan Hasil Verifikasi

| Parameter | Nilai Aktual |
|---|---|
| Target database yang di-backup | `fti_uksw_db` (`localhost:5432`, satu-satunya DB yang berisi skema & data) |
| Target remote `neondb` | Tidak di-dump karena **kosong total (`0` tabel, `0` data)** |
| Waktu backup | `2026-12-02 09:18:25 WIB` |
| Lokasi file backup (di luar repositori) | `<external-backup-dir>/fti_uksw_db_20261202_091825.dump` |
| Metode | `pg_dump -Fc --no-owner --no-acl` (PostgreSQL `18.4`) |
| Exit code `pg_dump` | **`0`** |
| Ukuran file backup | **`63.177 bytes`** (`0,060 MB`) |
| SHA-256 | `63DDB446CB900C8043DC0990671C57ADFC6BD8ED7266400A5B4BFFBEB3AE47E6` |
| Verifikasi TOC (`pg_restore --list`) | **LULUS (`exit code 0`, `64` entri TOC)** |
| Uji restore terisolasi (`fti_backup_verify_<id>`) | **LULUS (`pg_restore` `exit code 0`)** |
| Hasil pemeriksaan data pasca-restore | `tables=9`, `users=4`, `barang=981`, `peminjaman=3`, `pengeluaran=0` (**100% cocok dengan sumber**) |
| Pembersihan DB verifikasi sementara | `DROP DATABASE ... WITH (FORCE)` selesai; sisa DB `fti_backup_verify_*` = **`0`** |
| Backup storage objek eksternal | Belum berlaku (belum ada object storage aktif; 4 file di `public/uploads/nota/` tetap utuh di Git) |

---

## 7. Risiko yang Belum Diselesaikan

1. **Ketidakpastian database produksi di luar `.env` lokal:** Jika ada instance produksi aktif di Vercel yang terhubung ke database lain selain `neondb`, data di sana belum teraudit dan belum ter-backup.
2. **Belum tersedianya target object storage produksi (MinIO atau Cloudflare R2):** Driver S3-compatible dapat diimplementasikan dan diuji terhadap mock/MinIO lokal, tetapi cutover produksi membutuhkan bucket & kredensial aktual.
3. **4 file lama di `public/uploads/nota/` masih dapat diakses publik** selama dipertahankan sementara pada masa transisi.
4. **Volume persistent pada `docker-compose.yml`** belum dikonfigurasi bila deployment VPS/Docker akan memakai driver `local`.

---

## 8. Rekomendasi Implementasi Berdasarkan Kondisi Aktual

1. **Tahap 1 — Fondasi Skema, Storage Adapter, & Validasi (Siap dikerjakan setelah persetujuan):**
   - Tambah model `LampiranPengeluaran` di `prisma/schema.prisma` + migrasi Prisma (pertahankan `Pengeluaran.notaUrls` untuk masa transisi).
   - Buat `lib/storage/` dengan interface `AttachmentStorage`, driver `local` (private dir di luar `public/`, proteksi path traversal), dan driver `s3` (`@aws-sdk/client-s3`, kompatibel MinIO & Cloudflare R2).
   - Buat `lib/attachment-validation.ts` (maks `5 MB`/file, maks `5` file/transaksi, validasi ekstensi + magic bytes + MIME akurat termasuk `.docx`).
2. **Tahap 2 — Endpoint API & Frontend:**
   - Tambah `app/api/lampiran/[id]/route.ts` (`GET` stream terautentikasi dengan header keamanan, `DELETE` khusus `ADMIN` + `LogAktivitas`).
   - Perbarui `POST/PUT /api/pengeluaran`, `POST/DELETE /api/pengeluaran/[id]/nota`, `GET /api/pengeluaran`, `GET /api/barang/[id]/invoice`, dan `GET /api/pengeluaran/export` (`select` tanpa `notaUrls`).
   - Perbarui `LaporanManager.tsx`, `BarangDetailModal.tsx`, dan `app/universitas/pembelian/page.tsx` untuk membaca `lampiran` baru dengan fallback `notaUrls` lama.
3. **Tahap 3 — Script Migrasi & Pengujian Menyeluruh:**
   - Siapkan script backfill `scripts/migrate-nota-to-storage.ts` (`--dry-run` + verifikasi `sha256` + `sizeBytes`) untuk digunakan apabila ditemukan data Base64 di lingkungan produksi.
   - Uji seluruh alur dengan unit test, integration test, `bun run build` tanpa `ignoreBuildErrors`, dan regression test.

---

## 9. Hal yang Masih Membutuhkan Keputusan

1. **Konfirmasi database produksi:** Apakah memang belum ada database produksi lain yang aktif selain `neondb` (yang kosong) dan `fti_uksw_db` lokal?
2. **Persetujuan penambahan 1 dependensi:** `@aws-sdk/client-s3` untuk driver S3-compatible (MinIO / Cloudflare R2).
3. **Persetujuan masuk ke Implementasi Tahap 1** (menambah model `LampiranPengeluaran` + migrasi Prisma di lokal, modul `lib/storage/`, modul validasi 5 MB / 5 file / magic bytes, dan endpoint `/api/lampiran/[id]`).

---

## 10. Kesimpulan Kesiapan

- **Untuk Implementasi Tahap 1 (Lokal / Staging):** **READY** — backup `fti_uksw_db` sudah terverifikasi restore-nya (`exit 0`, SHA-256 tercatat, data cocok 100%), audit keamanan selesai, dan tidak ada data lampiran Base64 di kedua DB yang terhubung.
- **Untuk Cutover & Deployment Produksi S3/R2:** **NOT READY** — menunggu konfirmasi keberadaan DB produksi lain (bila ada di Vercel) serta penyediaan bucket/kredensial S3-compatible (MinIO / Cloudflare R2) pada lingkungan produksi.
