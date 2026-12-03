# Laporan Audit & Perbaikan Konsistensi Penghapusan Lampiran (Attachment Storage Stage 2)

**Tanggal:** 2026-12-02  
**Lingkungan:** Lokal (`localhost:5432/fti_uksw_db`, branch `staging`, tanpa perubahan pada database Neon/produksi maupun bucket produksi)  
**Ruang Lingkup:** Perbaikan reliabilitas dan konsistensi penghapusan lampiran (*retryable deletion*) pada Attachment Storage Stage 2.

---

## 1. Kondisi Awal & Akar Masalah (*Root Cause*)

Pada implementasi awal Stage 2, tiga endpoint penghapusan — `DELETE /api/lampiran/[id]`, `DELETE /api/pengeluaran/[id]/nota`, dan `DELETE /api/pengeluaran/[id]` — menjalankan urutan *storage-first*:

1. Membaca baris `LampiranPengeluaran` tanpa *row lock* ataupun penanda status siklus hidup.
2. Menghapus objek fisik dari storage terlebih dahulu (`deleteStorageObjectWithRetry`).
3. Menjalankan transaksi PostgreSQL untuk menghapus baris `LampiranPengeluaran` serta mencatat `LogAktivitas` (dan pada `DELETE /api/pengeluaran/[id]`, penghapusan `Pengeluaran` dan pencatatan `LogAktivitas` belum berada dalam satu transaksi atomik).

### Celah Konsistensi yang Ditemukan

1. **Dangling metadata (broken 404 bagi pengguna):** Apabila objek fisik berhasil dihapus pada langkah 2 tetapi transaksi PostgreSQL pada langkah 3 gagal (putus koneksi, *deadlock*, *constraint/trigger error*), baris metadata tetap terlihat aktif di PostgreSQL meskipun file fisik sudah hilang. Pengguna tetap melihat lampiran pada daftar pengeluaran dan menerima `404` saat membuka/mengunduh.
2. **Kegagalan `LogAktivitas` setelah file terhapus:** Karena `tx.logAktivitas.create` berada dalam transaksi yang sama dengan `tx.lampiranPengeluaran.delete` **setelah** file fisik dihapus, kegagalan pencatatan log me-rollback penghapusan metadata sementara file fisik sudah terlanjur lenyap.
3. **Race condition saat dua request hapus datang bersamaan:** Dua request `DELETE` bersamaan sama-sama membaca baris aktif, sama-sama memanggil `storage.deleteObject`, lalu berlomba menjalankan `tx.lampiranPengeluaran.delete`; request kedua gagal dengan error Prisma `P2025` dan mengembalikan `500` alih-alih penolakan deterministik.
4. **Cascade menghapus metadata objek yang gagal dihapus pada `DELETE /api/pengeluaran/[id]`:** Jika sebuah transaksi memiliki beberapa lampiran dan penghapusan file kedua di storage gagal, file pertama sudah hilang sementara metadatanya tetap aktif. Selain itu tidak ada status pelacakan maupun mekanisme *retry/cleanup* otomatis.

---

## 2. Desain Solusi & Alasan Pemilihan

Dipilih arsitektur **Three-Phase Retryable Deletion (`ACTIVE` → `PENDING_DELETE` → Hard Delete)** dengan mekanisme pembersihan ulang yang *idempotent*.

### A. Siklus Hidup Status (`LampiranPengeluaran`)

Ditambahkan kolom aditif pada `lampiran_pengeluaran`:
- `status` (`TEXT NOT NULL DEFAULT 'ACTIVE'`): bernilai `'ACTIVE'` atau `'PENDING_DELETE'`.
- `deleteRequestedAt` (`TIMESTAMP(3)`): waktu permintaan/klaim penghapusan terakhir.
- `deleteRequestedById` (`TEXT`): ID `ADMIN` yang memulai penghapusan.
- `deleteError` (`TEXT`): kode kesalahan tersanitasi apabila Fase 2 atau Fase 3 gagal (tidak pernah menyimpan *credential*, `storageKey`, path absolut, atau *stack trace*).
- `deleteAttempts` (`INTEGER NOT NULL DEFAULT 0`): jumlah percobaan penghapusan/retry.
- Indeks komposit `lampiran_pengeluaran_pengeluaranId_status_idx` dan `lampiran_pengeluaran_status_idx`.

### B. Alur Penghapusan 3 Fase (`deleteAttachmentReliably`)

1. **Fase 1 — Klaim Atomik & Audit Log (Satu PostgreSQL `$transaction`, SEBELUM menyentuh storage):**
   - Menjalankan conditional `updateMany` dengan syarat `id = $1 AND status = 'ACTIVE'` (ditambah `pengeluaranId = $2` pada jalur `/api/pengeluaran/[id]/nota`).
   - PostgreSQL mengunci baris secara eksklusif (*row-level lock*): bila dua request hapus datang bersamaan, hanya satu pemenang (`count === 1`). Request kedua melihat `status = 'PENDING_DELETE'` dengan `deleteError = null` yang masih segar dan ditolak bersih dengan **`409 Conflict`** (atau **`404 Not Found`** jika pemenang sudah menyelesaikan Fase 3) tanpa menggandakan log.
   - Dalam transaksi yang sama, `tx.logAktivitas.create` dijalankan. **Jika pencatatan `LogAktivitas` gagal, seluruh Fase 1 di-rollback:** `status` kembali `ACTIVE`, `deleteAttempts` tetap `0`, dan **storage tidak pernah disentuh**.
   - Jika baris sudah `PENDING_DELETE` dengan kegagalan sebelumnya (`deleteError IS NOT NULL` atau melewati ambang *stale* 60 detik), `ADMIN` dapat mengklaim ulang secara atomik untuk melanjutkan Fase 2 → Fase 3 **tanpa membuat `LogAktivitas` duplikat**.
2. **Fase 2 — Penghapusan Objek Fisik di Storage (Di luar transaksi DB):**
   - Memanggil `deleteStorageObjectWithRetry(storage, record.storageKey, 2)`. Baik `LocalStorageDriver` (`ENOENT`) maupun `S3StorageDriver` (`NoSuchKey`/`404`) bersifat *idempotent* bila file sudah tidak ada.
   - Bila gagal: mencatat kode error tersanitasi pada `deleteError` (`STORAGE_DELETE_FAILED:...`), mempertahankan status `PENDING_DELETE`, dan mengembalikan **`502`** dengan `{ retryable: true, status: "PENDING_DELETE" }`. Karena seluruh query baca memfilter `status = 'ACTIVE'`, pengguna tidak melihat lampiran yang rusak, sementara `storageKey` tetap tersimpan untuk *retry*.
3. **Fase 3 — Finalisasi Penghapusan Metadata DB (`$transaction`):**
   - Setelah objek fisik dipastikan tidak ada, baris `LampiranPengeluaran` dihapus dari PostgreSQL (`P2025` dianggap sudah selesai/idempotent).
   - Bila transaksi DB gagal pada Fase 3: kode error tersanitasi dicatat best-effort pada `deleteError` (`DB_FINALIZE_FAILED:...`), baris tetap `PENDING_DELETE` (bukan `ACTIVE`, sehingga tidak menghasilkan broken 404 bagi pengguna), dan mengembalikan **`500`** dengan `{ retryable: true, status: "PENDING_DELETE" }`.

### C. Mekanisme Retry & Cleanup

1. **Helper terpusat `retryPendingAttachmentDeletions`** di `lib/lampiran-service.ts`: memindai baris `PENDING_DELETE` yang memiliki `deleteError != null` atau melampaui ambang *stale*, mengklaim secara atomik, menghapus objek fisik secara idempotent (tetap sukses bila file sudah tidak ada), lalu menghapus baris metadata di PostgreSQL tanpa menggandakan `LogAktivitas`.
2. **Endpoint ADMIN `POST /api/lampiran/cleanup`**: terproteksi `checkApiAuth()` + khusus role `ADMIN` (`401`/`403` untuk selainnya), mengembalikan ringkasan tersanitasi tanpa `storageKey` atau detail internal.
3. **Integrasi terjadwal di `GET /api/cron/purge-expired`**: tetap dilindungi `CRON_SECRET`, menjalankan `retryPendingAttachmentDeletions` bersamaan dengan *purge* aset kadaluarsa.
4. **Penghapusan transaksi induk (`deletePengeluaranWithAttachments` pada `DELETE /api/pengeluaran/[id]`):** Menandai seluruh lampiran aktif milik transaksi menjadi `PENDING_DELETE`, menghapus seluruh objek fisik lebih dulu, dan **menahan** penghapusan baris `Pengeluaran` (return `502` retryable) jika ada objek fisik yang gagal dihapus agar `onDelete: Cascade` tidak melenyapkan metadata sebelum file fisik benar-benar terhapus. Setelah seluruh objek fisik terhapus, `Pengeluaran` dihapus dan `LogAktivitas` dicatat dalam satu `$transaction` atomik.
5. **Isolasi Baca (*Defense-in-Depth*):** Seluruh jalur baca (`GET /api/lampiran/[id]`, `GET /api/pengeluaran`, `GET /api/pengeluaran/[id]`, `GET /api/barang/[id]/invoice`, penghitungan kuota 5 file di `POST /api/pengeluaran/[id]/nota` & `PUT /api/pengeluaran/[id]`, serta serializer `serializePengeluaranResponse`) hanya mengekspos lampiran berstatus `ACTIVE`.

---

## 3. Daftar File yang Diubah & Ditambahkan

| File | Jenis | Ringkasan Perubahan |
| --- | --- | --- |
| `prisma/schema.prisma` | Diubah | Menambahkan kolom aditif `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts` dan 2 indeks pada `LampiranPengeluaran`. |
| `prisma/migrations/20261202090000_add_lampiran_delete_status/migration.sql` | Baru | Migrasi SQL murni aditif (`ALTER TABLE` + `CREATE INDEX`) untuk tabel `lampiran_pengeluaran`. |
| `lib/lampiran-service.ts` | Diubah | Menambahkan konstanta status, `lampiranActiveInclude`/`lampiranActiveIdInclude`, filter defensif pada serializer, `sanitizeDeleteErrorCode`, `deleteAttachmentReliably`, `retryPendingAttachmentDeletions`, dan `deletePengeluaranWithAttachments`. |
| `app/api/lampiran/[id]/route.ts` | Diubah | Memblokir `GET` untuk lampiran non-`ACTIVE` (`404`) dan mengganti `DELETE` ke alur 3 fase `deleteAttachmentReliably` (`200`/`404`/`409`/`500`/`502`). |
| `app/api/lampiran/cleanup/route.ts` | Baru | Endpoint `POST` khusus `ADMIN` untuk menjalankan `retryPendingAttachmentDeletions` secara terkontrol tanpa mengekspos `storageKey`. |
| `app/api/pengeluaran/[id]/nota/route.ts` | Diubah | Menghitung kuota & mengembalikan hanya lampiran `ACTIVE`, serta memindahkan `DELETE` lampiran baru ke `deleteAttachmentReliably` dengan validasi kepemilikan `expectedPengeluaranId`. |
| `app/api/pengeluaran/[id]/route.ts` | Diubah | Memfilter lampiran `ACTIVE` pada `GET`/`PUT` dan memindahkan `DELETE` ke `deletePengeluaranWithAttachments`. |
| `app/api/pengeluaran/route.ts` | Diubah | Menggunakan `lampiranActiveInclude` pada `GET` dan `POST`. |
| `app/api/barang/[id]/invoice/route.ts` | Diubah | Menggunakan `lampiranActiveInclude` pada seluruh query pengeluaran terkait invoice barang. |
| `app/api/cron/purge-expired/route.ts` | Diubah | Mengintegrasikan `retryPendingAttachmentDeletions` pada tugas cron terjadwal. |
| `tests/whitebox/attachment-stage2-api.test.ts` | Diubah | Menyesuaikan mock Prisma `lampiranPengeluaran.updateMany` pada 3 test delete Stage 2 terhadap alur 2-fase baru. |
| `tests/whitebox/attachment-delete-reliability.test.ts` | Baru | Suite unit/API Vitest (11 test) mencakup seluruh 10 skenario wajib + bonus pengujian penghapusan `Pengeluaran` dengan banyak lampiran. |
| `tests/lampiran-delete-reliability.integration.mjs` | Baru | Suite integrasi end-to-end (8 subtest mencakup seluruh 10 skenario wajib) melawan Next.js server riil, Prisma, PostgreSQL lokal sementara terisolasi (termasuk trigger kegagalan DB/log & barrier `SELECT ... FOR UPDATE`), serta `LocalStorageDriver` riil. |

---

## 4. Migrasi Database yang Dibuat

- **Nama migrasi:** `20261202090000_add_lampiran_delete_status`
- **File:** `prisma/migrations/20261202090000_add_lampiran_delete_status/migration.sql`
- **Sifat:** Murni aditif (hanya `ALTER TABLE "lampiran_pengeluaran" ADD COLUMN ...` dengan default aman dan `CREATE INDEX`). Tidak menyentuh enum `Role`, kolom `Pengeluaran.notaUrls`, `Barang.qrCode`, ataupun data existing.
- **Target penerapan:** Hanya diterapkan pada database lokal `localhost:5432/fti_uksw_db` melalui `npx prisma migrate deploy` + `npx prisma generate`. Database Neon/produksi tidak disentuh.

---

## 5. Hasil Pengujian 10 Skenario Wajib

Seluruh 10 skenario wajib diuji pada **dua lapis**: unit/API Vitest (`tests/whitebox/attachment-delete-reliability.test.ts`) dan integrasi riil PostgreSQL + Next.js + `LocalStorageDriver` (`tests/lampiran-delete-reliability.integration.mjs`).

| No | Skenario Pengujian | Unit/API (Vitest) | Integrasi Riil (PG + HTTP + FS) | Bukti Konsistensi |
| --- | --- | --- | --- | --- |
| 1 | Penghapusan object dan metadata berhasil | **PASS** (`200`) | **PASS** (`200`) | File fisik terhapus, baris `lampiran_pengeluaran` terhapus, `Pengeluaran` induk utuh, tercatat tepat 1 `LogAktivitas` DELETE, respons bebas `storageKey`. |
| 2 | Storage gagal menghapus object | **PASS** (`502`) | **PASS** (`502`, *unlink blocker* di filesystem) | Status menjadi `PENDING_DELETE`, `deleteError = STORAGE_DELETE_FAILED:...`, `deleteAttempts = 1`, `GET /api/lampiran/[id]` → `404`, disembunyikan dari daftar pengeluaran, objek & `storageKey` tetap terjaga untuk retry. |
| 3 | Storage berhasil menghapus object, tetapi transaksi DB finalisasi gagal | **PASS** (`500`) | **PASS** (`500`, trigger PostgreSQL `BEFORE DELETE`) | File fisik sudah terhapus, metadata tetap berstatus `PENDING_DELETE` dengan `deleteError = DB_FINALIZE_FAILED:...` (bukan `ACTIVE`), disembunyikan dari seluruh endpoint baca. |
| 4 | Pencatatan `LogAktivitas` gagal | **PASS** (`500`) | **PASS** (`500`, trigger PostgreSQL `BEFORE INSERT`) | Transaksi Fase 1 rollback penuh: `status` tetap `ACTIVE`, `deleteAttempts = 0`, 0 log DELETE, **storage tidak tersentuh**, file fisik utuh dan tetap dapat diunduh (`200`). |
| 5 | Proses retry dijalankan setelah kegagalan sebelumnya | **PASS** (`200`) | **PASS** (`200` via `POST /api/lampiran/cleanup`) | Setelah storage pulih, file fisik terhapus, baris `PENDING_DELETE` terhapus, `scanned=1, deleted=1, failed=0`, `LogAktivitas` tetap 1 (tidak ganda). |
| 6 | Object sudah tidak ada ketika retry dilakukan (idempotent) | **PASS** (`200`) | **PASS** (`200` via `GET /api/cron/purge-expired`) | Setelah trigger Fase 3 dilepas saat file sudah absen di disk, retry berjalan idempotent, baris `PENDING_DELETE` bersih, `LogAktivitas` tetap 1. |
| 7 | Dua request penghapusan datang bersamaan (*concurrent delete*) | **PASS** (`200` & `409`) | **PASS** (true overlap via PostgreSQL `SELECT ... FOR UPDATE` + `pg_stat_activity` wait count ≥ 2) | Tepat 1 request berhasil (`200`), 1 request ditolak bersih (`409`/`404`), 0 error `500`, tepat 1 `LogAktivitas` DELETE, 0 baris & 0 file tersisa. |
| 8 | Pengguna belum login mencoba menghapus | **PASS** (`401`) | **PASS** (`401`) | `DELETE /api/lampiran/[id]`, `DELETE /api/pengeluaran/[id]/nota`, dan `POST /api/lampiran/cleanup` menolak `401`; DB & file tidak berubah. |
| 9 | Role selain `ADMIN` (`TEKNISI`, `UNIVERSITAS`) mencoba menghapus | **PASS** (`403`) | **PASS** (`403`) | Seluruh endpoint mutasi/cleanup menolak `403`; DB & file tidak berubah. |
| 10 | `ADMIN` menghapus lampiran milik resource yang tidak sesuai / tidak ditemukan | **PASS** (`404`) | **PASS** (`404`) | `DELETE /api/pengeluaran/{expA}/nota` dengan `attachmentId` milik `expB` maupun ID non-existent ditolak `404`; lampiran `expB` tetap `ACTIVE`, file fisik utuh, 0 log tercipta. |

---

## 6. Hasil Pengujian Regresi Lengkap

| Pemeriksaan | Perintah | Hasil |
| --- | --- | --- |
| TypeScript Strict Check | `npx tsc --noEmit --incremental false --pretty false` | **PASS** (exit 0, 0 error; `ignoreBuildErrors` tetap dihapus) |
| Production Build | `bun run build` | **PASS** (exit 0; 38 static pages & seluruh route termasuk `/api/lampiran/cleanup` terkompilasi) |
| Vitest Unit & Whitebox Suite | `bunx vitest run --reporter=verbose` | **PASS** — **4/4 files, 70/70 tests passed** (`attachment-storage` 17, `peminjaman-route` 27, `attachment-stage2-api` 15, `attachment-delete-reliability` 11) |
| Node Security & Input Suite | `node --test tests/*.test.mjs` | **PASS** — **119/119 tests passed** (termasuk verifikasi otomatis seluruh **49 protected API handlers** di `session-access.test.mjs`) |
| PostgreSQL Integration Suites (Temp DB Terisolasi) | `node --test tests/lampiran-delete-reliability.integration.mjs tests/pengeluaran-input.integration.mjs tests/peminjaman-concurrency.integration.mjs` | **PASS** — **28/28 tests passed** (Delete reliability 8 subtests + Peminjaman concurrency 10 subtests + Pengeluaran input/storage 7 subtests; durasi 8,97s) |

---

## 7. Kondisi Database Lokal Sebelum & Sesudah

| Metrik | Sebelum Perbaikan | Sesudah Perbaikan | Status |
| --- | --- | --- | --- |
| Target Database | `localhost:5432/fti_uksw_db` | `localhost:5432/fti_uksw_db` | Sama (lokal saja) |
| Jumlah Migrasi Terpasang | 9 (`20261202073500_add_lampiran_pengeluaran`) | 10 (`20261202090000_add_lampiran_delete_status`) | +1 migrasi aditif |
| Kolom `lampiran_pengeluaran` | 10 kolom | 15 kolom (+`status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`) | Sesuai desain |
| Jumlah Baris `users` | 4 | 4 | Utuh |
| Jumlah Baris `barang` | 981 | 981 | Utuh |
| Jumlah Baris `peminjaman` | 3 | 3 | Utuh |
| Jumlah Baris `pengeluaran` | 0 | 0 | Utuh |
| Jumlah Baris `lampiran_pengeluaran` | 0 | 0 | Utuh |
| Jumlah Baris `log_aktivitas` | 12 | 12 | Utuh |
| Sisa Temp DB (`fti_%_test_%`) | 0 | 0 | Bersih |
| 4 File Legacy di `public/uploads/nota/` | 4 file utuh | 4 file utuh (ukuran & timestamp tidak berubah) | Utuh |

---

## 8. Risiko Tersisa (*Remaining Risks*)

1. **Pembersihan otomatis bergantung pada jadwal cron di produksi:** Jika kegagalan sementara terjadi pada Fase 2/3 dan `ADMIN` tidak melakukan retry manual, baris `PENDING_DELETE` akan menunggu eksekusi berikutnya dari `GET /api/cron/purge-expired` (atau pemanggilan `POST /api/lampiran/cleanup`). Pastikan jadwal cron (`CRON_SECRET`) aktif di lingkungan produksi.
2. **Batas *stale* 60 detik untuk crash mendadak sebelum pencatatan `deleteError`:** Jika proses server mati mendadak tepat di tengah Fase 2/3 tanpa sempat menulis `deleteError`, baris tetap aman berstatus `PENDING_DELETE` dan otomatis dapat diambil ulang oleh *retry* setelah 60 detik (dapat disesuaikan lewat parameter `staleAfterMs`).
3. **Kegagalan permanen storage (mis. permission IAM/bucket salah):** Baris `PENDING_DELETE` akan terus gagal pada setiap siklus *retry* dengan `deleteAttempts` yang terus bertambah. Untuk jangka panjang di produksi, disarankan pemantauan (*alerting*) terhadap baris `PENDING_DELETE` dengan `deleteAttempts >= 5` agar operator segera memeriksa kredensial/policy bucket.
4. **S3/R2 nyata belum diuji terhadap jaringan live:** Seluruh uji S3 saat ini dilakukan terhadap *mock* AWS SDK (`S3StorageDriver`), sedangkan pengujian integrasi riil dijalankan pada `LocalStorageDriver` di lingkungan lokal sesuai batasan keamanan.

---

## 9. Hal yang Memerlukan Persetujuan Sebelum Production Cutover

1. **Penerapan Migrasi Produksi:** Persetujuan menjalankan `prisma migrate deploy` (termasuk `20261202073500_add_lampiran_pengeluaran` dan `20261202090000_add_lampiran_delete_status`) pada database produksi setelah backup terverifikasi.
2. **Konfigurasi Object Storage & Cron Produksi:** Penetapan bucket S3/R2/MinIO produksi, kredensial IAM berizin minimal (`PutObject`, `GetObject`, `DeleteObject`), `STORAGE_DRIVER=s3`, serta penjadwalan cron `GET /api/cron/purge-expired` dengan `CRON_SECRET`.
3. **Uji Asap (*Smoke Test*) Bucket S3/R2 Staging:** Verifikasi konektivitas nyata upload, download stream, delete, dan idempotent delete (`NoSuchKey`) terhadap bucket staging sebelum mengaktifkan trafik produksi.
4. **Persetujuan Tahap 3 (Backfill) & Tahap 4 (Cleanup/Cutover):** Belum dijalankan pada tahap ini; memerlukan persetujuan terpisah termasuk keputusan terkait 4 file lama di `public/uploads/nota/` dan kolom `Pengeluaran.notaUrls`.
