# Audit Concurrency — Proses Peminjaman Aset SARPRAS FTI UKSW

Tanggal audit: 2026-12-01  
Sifat pekerjaan: **Audit saja (read-only)**. Tidak ada perubahan pada kode sumber, konfigurasi, migrasi, maupun data basis data; tidak mengakses database Neon; tidak melakukan commit/push.

---

## 1. Alur Kode Saat Ini (Lokasi File dan Baris)

### 1.1 Endpoint Utama: `POST /api/peminjaman` (`app/api/peminjaman/route.ts`)

| Tahap | Baris | Implementasi Aktual |
|---|---|---|
| Autentikasi & RBAC | `74–78` | `checkApiAuth()` memverifikasi sesi; hanya role `ADMIN` dan `TEKNISI` yang diizinkan (selain itu `403`). |
| Parsing & validasi input | `80–90` | `req.json()` dibungkus `try/catch` (`400`), lalu `peminjamanInput.safeParse(body)` (`400`) sebelum menyentuh basis data. |
| Pembukaan transaksi | `92` | `await prisma.$transaction(async (tx) => { ... })` — **interactive transaction** dengan opsi default Prisma (`ReadCommitted`, `maxWait: 2000ms`, `timeout: 5000ms`). |
| Klaim atomik barang | `94–97` | `tx.barang.updateMany({ where: { id: barangId, status: "TERSEDIA", deletedAt: null }, data: { status: "DIPINJAM" } })`. |
| Penanganan klaim gagal | `98–107` | Jika `claimed.count === 0`: panggil `tx.barang.findUnique({ where: { id: barangId } })`. Jika `!barang \|\| barang.deletedAt !== null` → return `{ status: 400 }`; selain itu (sudah `DIPINJAM` atau `MAINTENANCE`) → return `{ status: 409 }`. |
| Penyimpanan peminjaman | `109–124` | `tx.peminjaman.create(...)` dengan `status: "AKTIF"`, `terlambat: false`. |
| Pencatatan log aktivitas | `126–134` | `tx.logAktivitas.create(...)` di dalam transaksi yang sama. |
| Commit & respons HTTP | `136–142` | Jika `"error" in result` → `NextResponse.json({ error }, { status: result.status })`; jika berhasil → `201 Created`. |

### 1.2 Endpoint Terkait & Infrastruktur Basis Data

- **Koneksi Prisma (`lib/prisma.ts`, baris `6–10`):** `PrismaClient` (`7.9.1`) menggunakan `@prisma/adapter-pg` dengan PostgreSQL (`postgresql`).
- **Skema & Migrasi (`prisma/schema.prisma`, baris `89–154`; `prisma/migrations/`):** Tabel `barang` dan `peminjaman` menggunakan primary key `id` dan foreign key `barangId -> barang(id)`. **Belum ada partial unique index** pada `peminjaman("barangId") WHERE status = 'AKTIF'`.
- **Pengembalian (`app/api/peminjaman/[id]/kembali/route.ts`, baris `17–56`):** Membaca `peminjaman` (baris `17`) dan `barang` (baris `25`) **di luar** `$transaction`, lalu menjalankan batch transaction `prisma.$transaction(transactions)` (baris `55`) dengan `peminjaman.update({ where: { id } })` tanpa syarat `status: "AKTIF"`.
- **Frontend (`components/features/PinjamManager.tsx`, baris `136–150, 368`):** Tombol konfirmasi menggunakan state `saving` (`disabled={saving}`) untuk mencegah klik ganda dari satu browser, namun tidak mencegah dua petugas dari dua sesi berbeda.
- **Riwayat perbaikan & tes yang sudah ada di repo:**
  - Commit `677672e` (`2026-10-20`, *fix: prevent concurrent loans of the same asset*) sudah mengubah `POST /api/peminjaman` menjadi pola conditional `updateMany` di dalam `$transaction`.
  - Sudah tersedia tes integrasi PostgreSQL di `tests/peminjaman-concurrency.integration.mjs` (baris `134–211`) dan catatan verifikasi lama di `docs/Verifikasi_Perbaikan_04.md`.

---

## 2. Evaluasi 7 Aspek Audit & Temuan Masalah

### Ringkasan 7 Aspek yang Diperiksa

1. **Alur pemeriksaan ketersediaan hingga penyimpanan:** Pada `POST /api/peminjaman`, pemeriksaan status (`TERSEDIA`, `deletedAt: null`) tidak lagi dilakukan terpisah sebelum transaksi, melainkan digabung langsung ke klausa `WHERE` pada `tx.barang.updateMany` di dalam `$transaction`.
2. **Prisma `$transaction`, isolasi, dan locking:** Menggunakan interactive `$transaction` dengan isolasi default PostgreSQL (`READ COMMITTED`). Locking bersifat **implisit tingkat baris (row-level `FOR NO KEY UPDATE` lock)** oleh statement `UPDATE` PostgreSQL; tidak memakai `SELECT ... FOR UPDATE` eksplisit maupun `Serializable`.
3. **Atomisitas pemeriksaan status & perubahan menjadi `DIPINJAM`:** **Ya, atomic** pada PostgreSQL. Satu statement `UPDATE ... WHERE id = $1 AND status = 'TERSEDIA' AND "deletedAt" IS NULL` menggabungkan pengecekan kondisi dan perubahan status dalam satu operasi terkunci.
4. **Kemungkinan dua petugas meminjam barang yang sama bersamaan:** **Tertahan pada `POST /api/peminjaman`.** Transaksi pertama mengunci baris `barang` dan mengubahnya ke `DIPINJAM`. Transaksi kedua menunggu kunci baris hingga transaksi pertama commit; setelah dilepas, PostgreSQL `READ COMMITTED` mengevaluasi ulang predikat `WHERE` terhadap versi baris terbaru (`EvalPlanQual`), sehingga `claimed.count === 0` dan transaksi kedua ditolak dengan HTTP `409 Conflict`.
5. **Penanganan dua permintaan ke `barangId` yang sama:** Satu permintaan mendapat `201 Created`, permintaan kedua mendapat `409 Conflict` dengan pesan *"Barang sudah dipinjam atau tidak lagi tersedia. Muat ulang data sebelum mencoba lagi."*
6. **Mekanisme rollback:** Jika `tx.peminjaman.create` atau `tx.logAktivitas.create` melempar error, Prisma mengirim `ROLLBACK` ke PostgreSQL sehingga `barang.status` kembali `TERSEDIA` dan tidak ada data `peminjaman` atau `log_aktivitas` yang tertinggal.
7. **Kesesuaian dengan PostgreSQL & Prisma `7.9.1`:** Pola conditional `updateMany` di dalam interactive `$transaction` kompatibel penuh dengan PostgreSQL 18 dan Prisma `7.9.1` (`@prisma/adapter-pg`).

### Temuan Masalah & Celah Residual (dengan Bukti Kode)

| ID | Temuan | Lokasi File & Baris | Prioritas |
|---|---|---|---|
| **C-01** | **Bukti eksekusi concurrency terbaru & laporan TTU belum sinkron.** Laporan TTU (revisi 20 Okt 2026, Bagian 4.5, 4.8, 5.2) masih menyatakan pemeriksaan status dilakukan sebelum transaksi dan belum ditangani. Selain itu, `tests/peminjaman-concurrency.integration.mjs` belum dijalankan ulang terhadap build produksi terbaru (`17117ae` + working tree tanpa `ignoreBuildErrors`). | Laporan TTU & `tests/peminjaman-concurrency.integration.mjs` | **Tinggi** |
| **C-02** | **Tidak ada proteksi invariant di level database (Partial Unique Index).** Jaminan "maksimal 1 peminjaman `AKTIF` per barang" hanya dijaga di kode aplikasi (`barang.status`). Tidak ada `UNIQUE INDEX` parsial di PostgreSQL untuk `peminjaman("barangId") WHERE status = 'AKTIF'`. | `prisma/schema.prisma:133-154`, `prisma/migrations/*` | **Sedang** |
| **C-03** | **Race condition pada endpoint pengembalian (`POST /api/peminjaman/[id]/kembali`).** Pembacaan `peminjaman` dan `barang` dilakukan di luar `$transaction`, dan `peminjaman.update` tidak memfilter `status: "AKTIF"`. Dua permintaan pengembalian bersamaan dapat sama-sama sukses, menghasilkan 2 log `UPDATE` duplikat, atau menimpa status `DIPINJAM` milik peminjaman baru yang masuk di antara dua proses pengembalian. | `app/api/peminjaman/[id]/kembali/route.ts:17-55` | **Sedang** |
| **C-04** | **Tidak ada `try/catch` di sekitar `prisma.$transaction` pada `POST /api/peminjaman`.** Rollback tetap berjalan di DB, tetapi kegagalan tak terduga (timeout transaksi, error DB, atau pelanggaran constraint) tidak menghasilkan respons JSON terstruktur (`500`/`409`). | `app/api/peminjaman/route.ts:92-137` | **Rendah** |

---

## 3. Analisis Risiko Race Condition

| Skenario Concurrency | Mekanisme Saat Ini | Risiko Aktual | Dampak |
|---|---|---|---|
| **2 petugas meminjam `barangId` yang sama bersamaan** (`POST /api/peminjaman`) | Conditional `updateMany` + row lock PostgreSQL dalam `$transaction` | **Terkendali (Rendah)** | 1 sukses (`201`), 1 ditolak (`409`). Tidak ada peminjaman ganda. |
| **2 petugas meminjam `barangId` berbeda bersamaan** | Row lock hanya pada baris masing-masing | **Aman (Rendah)** | Keduanya sukses (`201`) tanpa saling memblokir. |
| **Kegagalan di tengah transaksi** (setelah `updateMany`, gagal saat `peminjaman.create` / `logAktivitas.create`) | Interactive `$transaction` melakukan `ROLLBACK` otomatis | **Terkendali (Rendah)** | Status barang kembali `TERSEDIA`, tidak ada data yatim. Respons 500 belum terformat JSON (C-04). |
| **2 petugas mengembalikan peminjaman yang sama bersamaan** (`POST /api/peminjaman/[id]/kembali`) | Check-then-act di luar transaksi (baris `17–25`), `update` tanpa guard `status: "AKTIF"` | **Rentan (Sedang)** | Log aktivitas duplikat; berpotensi menimpa status `DIPINJAM` jika barang langsung dipinjam lagi. |
| **Mutasi status barang dari jalur lain / bug kode di masa depan** | Tidak ada partial unique index di PostgreSQL | **Rentan (Sedang)** | Database tidak menolak baris `peminjaman` `AKTIF` kedua jika guard aplikasi terlewati. |

---

## 4. Rekomendasi Mekanisme Perbaikan

1. **Prioritas Tinggi — Jalankan ulang verifikasi concurrency di PostgreSQL uji terisolasi (tanpa menyentuh DB aplikasi/Neon):**
   - Jalankan `tests/peminjaman-concurrency.integration.mjs` terhadap production build terbaru (menggunakan database sementara `fti_loan_test_<uuid>` di PostgreSQL lokal) untuk memperoleh bukti aktual pasca penghapusan `ignoreBuildErrors`.
   - Perbarui narasi laporan TTU (Bagian 4.5, 4.8, 5.2, 5.3) agar sesuai dengan implementasi aktual dan hasil verifikasi.
2. **Prioritas Sedang — Pertimbangkan perbaikan `POST /api/peminjaman/[id]/kembali` (opsional, menunggu persetujuan):**
   - Pindahkan pengecekan status ke dalam interactive `$transaction` dengan conditional `updateMany({ where: { id, status: "AKTIF" }, data: { status: "SELESAI", ... } })` agar konsisten dengan pola `POST /api/peminjaman`.
3. **Prioritas Sedang — Pertimbangkan defense-in-depth Partial Unique Index (opsional, memerlukan migrasi DB):**
   - Menambahkan partial unique index di PostgreSQL:
     `CREATE UNIQUE INDEX "peminjaman_barangId_aktif_key" ON "peminjaman" ("barangId") WHERE "status" = 'AKTIF';`
   - *Catatan:* Membutuhkan migrasi baru dan penanganan kode error `P2002` di `POST /api/peminjaman`. Hanya dilakukan jika disetujui.
4. **Prioritas Rendah — Tambahkan `try/catch` terstruktur di sekitar `prisma.$transaction`** pada `POST /api/peminjaman` agar kegagalan tak terduga mengembalikan JSON `{ error: ... }` yang konsisten.

---

## 5. Rancangan Skenario Pengujian Concurrency

Skenario berikut dirancang agar dijalankan terhadap **database PostgreSQL lokal sementara yang terisolasi** (tidak pernah menyentuh `fti_uksw_db` maupun Neon), terhadap server Next.js hasil production build:

| Kode | Skenario | Mekanisme Pengujian | Hasil yang Diharapkan |
|---|---|---|---|
| **CONC-01** | **Dua permintaan bersamaan meminjam barang yang sama (overlap deterministik)** | Koneksi blocker menahan `SELECT id FROM barang WHERE id = $1 FOR UPDATE`; 2 request HTTP (`ADMIN` dan `TEKNISI`) dikirim paralel (`Promise.all`); verifikasi `pg_stat_activity` menunjukkan `waiting >= 2` (`wait_event_type = 'Lock'`), lalu blocker `COMMIT`. Diulang 3 putaran. | Tepat satu `201 Created` dan satu `409 Conflict` (pesan konflik). Di DB: `barang.status = 'DIPINJAM'`, jumlah `peminjaman` = `1` (`AKTIF` = `1`), jumlah `log_aktivitas` (`CREATE PEMINJAMAN`) = `1`. |
| **CONC-02** | **Percobaan ulang setelah konflik** | Kirim request ke-3 untuk `barangId` yang sama sebelum dikembalikan. | Ditolak `409 Conflict`; jumlah `peminjaman` tetap `1`. |
| **CONC-03** | **Dua permintaan bersamaan untuk barang berbeda** | Kirim 2 request paralel untuk 2 `barangId` berbeda berstatus `TERSEDIA`. | Keduanya berhasil `201 Created`; masing-masing `DIPINJAM` dengan `1` pinjaman dan `1` log. |
| **CONC-04** | **Rollback saat kegagalan INSERT `peminjaman`** | Pasang trigger sementara `BEFORE INSERT ON peminjaman` yang melempar exception; kirim 1 request pinjam; lepas trigger lalu coba pinjam ulang. | Request gagal (`500`); `barang.status` kembali `TERSEDIA`, `0` pinjaman, `0` log baru. Setelah trigger dilepas, peminjaman ulang berhasil `201`. |
| **CONC-05** | **Rollback saat kegagalan INSERT `log_aktivitas`** | Pasang trigger sementara `BEFORE INSERT ON log_aktivitas` yang melempar exception; kirim 1 request pinjam; lepas trigger lalu coba pinjam ulang. | Request gagal (`500`); `barang.status` kembali `TERSEDIA`, `0` pinjaman, `0` log baru. Setelah trigger dilepas, peminjaman ulang berhasil `201`. |
| **CONC-06** | **Barang tidak valid / terhapus / `MAINTENANCE`** | Kirim request pinjam untuk ID tidak ada, barang `deletedAt != null`, dan barang `status = 'MAINTENANCE'`. | `400` untuk hilang/terhapus, `409` untuk `MAINTENANCE`; `0` pinjaman dan `0` log dibuat. |
| **CONC-07** | **Pengembalian lalu peminjaman ulang** | Kembalikan barang (`POST /api/peminjaman/[id]/kembali`), lalu pinjam ulang barang yang sama. | Pengembalian `200` (`SELESAI`, barang `TERSEDIA`); peminjaman ulang `201` (total `2` riwayat, `1` `AKTIF`). |
| **CONC-08** *(tambahan jika C-03 diperbaiki)* | **Dua permintaan pengembalian bersamaan untuk peminjaman yang sama** | Kirim 2 request paralel ke `POST /api/peminjaman/[id]/kembali` dengan overlap lock. | Tepat satu `200 OK` dan satu `400`/`409`; hanya `1` log `UPDATE PEMINJAMAN`. |

*(Skenario `CONC-01` s.d. `CONC-07` sudah terimplementasi pada `tests/peminjaman-concurrency.integration.mjs` dan siap dijalankan sebagai verifikasi tanpa mengubah kode produksi.)*

---

## 6. Kriteria Keberhasilan Pengujian

1. Pada `CONC-01` (minimal 3 putaran), kedua permintaan benar-benar terbukti bertumpang tindih di PostgreSQL (`wait_event_type = 'Lock'`, `waiting >= 2`) sebelum dilepas.
2. Dari 2 permintaan bersamaan ke barang yang sama, **tepat 1 berhasil (`201`)** dan **tepat 1 ditolak (`409`)** pada seluruh putaran.
3. Setelah pengujian, `barang.status === 'DIPINJAM'`, jumlah baris `peminjaman` berstatus `AKTIF` untuk barang tersebut **tepat `1`**, dan jumlah `log_aktivitas` (`CREATE PEMINJAMAN`) **tepat `1`** (tidak ada transaksi ganda).
4. Pada `CONC-04` dan `CONC-05`, kegagalan di tengah transaksi mengembalikan `barang.status` ke `TERSEDIA` dengan `0` baris `peminjaman` dan `0` baris `log_aktivitas` tertinggal, dan percobaan ulang setelah gangguan hilang berhasil `201`.
5. Database uji sementara terhapus bersih setelah pengujian selesai; database aplikasi lokal (`fti_uksw_db`) dan Neon tidak tersentuh.
6. Seluruh tes unit/regresi yang ada (`bunx vitest run` dan `node --test tests/api-user-privacy.test.mjs tests/session-access.test.mjs`) tetap lulus 100%.
