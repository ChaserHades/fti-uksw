# Laporan Perbaikan Concurrency — Endpoint Pengembalian (`C-03`)

Tanggal: 2026-12-02  
Acuan: Temuan `C-03` pada `CONCURRENCY_AUDIT.md`.  
Batasan yang dipatuhi: tidak mengubah skema/migrasi database, tidak menambah dependensi, tidak mengubah `next.config.ts` / konfigurasi TypeScript, tidak mengakses database produksi/Neon, tidak melakukan commit atau push.

---

## 1. Masalah Awal (`C-03`)

Pada implementasi sebelumnya di `app/api/peminjaman/[id]/kembali/route.ts` (baris `17–56`):

- Pembacaan `prisma.peminjaman.findUnique({ where: { id } })` dan `prisma.barang.findUnique(...)` dilakukan **di luar** transaksi (`check-then-act`).
- Pembaruan di dalam batch `$transaction` memakai `prisma.peminjaman.update({ where: { id }, ... })` **tanpa syarat `status: "AKTIF"`**.
- Akibatnya, jika dua petugas mengirim permintaan pengembalian untuk `peminjaman.id` yang sama secara bersamaan:
  1. Keduanya sama-sama membaca `status: "AKTIF"` sebelum transaksi dimulai.
  2. Keduanya sama-sama mengeksekusi transaksi pengembalian.
  3. Terbentuk **2 log aktivitas (`UPDATE PEMINJAMAN`) duplikat**, dan transaksi kedua berpotensi menimpa `barang.status` menjadi `TERSEDIA` jika barang sempat langsung dipinjam ulang di antara kedua transaksi.

---

## 2. File dan Bagian Kode yang Diubah

| File | Baris | Ringkasan Perubahan |
|---|---|---|
| `app/api/peminjaman/[id]/kembali/route.ts` | `16–67` | Mengganti pola `findUnique` di luar transaksi + batch `$transaction` menjadi interactive `prisma.$transaction(async (tx) => { ... })` dengan conditional `tx.peminjaman.updateMany({ where: { id, status: "AKTIF" }, ... })`, guard `deletedAt: null` saat mengembalikan status barang ke `TERSEDIA`, dan respons `409 Conflict` bila sudah dikembalikan. |
| `tests/peminjaman-concurrency.integration.mjs` | `225–285` | Menambah subtest integrasi PostgreSQL: `two overlapping return requests: one 200, one 409, one return log (three rounds)` dengan overlap lock deterministik (`SELECT ... FOR UPDATE` + `pg_stat_activity`), uji ulang pasca-kembali (`409`), uji pinjam ulang (`201`), dan uji ID tidak valid (`400`). |
| `tests/peminjaman-deadline.test.mjs` | `179–215` | Menyesuaikan mock `$transaction` pada fixture unit test pengembalian agar mendukung callback interactive transaction (`updateMany`, `findUniqueOrThrow`, `barang.updateMany`) tanpa mengubah satu pun assertion fungsional. |

---

## 3. Pendekatan Perbaikan

1. **Klaim atomik di dalam interactive `$transaction`:**
   ```ts
   const claimed = await tx.peminjaman.updateMany({
     where: { id, status: "AKTIF" },
     data: { status: "SELESAI", tanggalKembali: now },
   });
   ```
   Pada PostgreSQL (`READ COMMITTED`), statement `UPDATE` ini menahan **row-level lock** pada baris `peminjaman` hingga transaksi selesai. Permintaan kedua untuk `id` yang sama menunggu lock; saat dilepas, PostgreSQL mengevaluasi ulang predikat `status = 'AKTIF'` terhadap baris terbaru (`status = 'SELESAI'`), sehingga menghasilkan `claimed.count === 0`.
2. **Penolakan deterministik:**
   - Jika `claimed.count === 0` dan `tx.peminjaman.findUnique({ where: { id } })` tidak ditemukan → **`400 Bad Request`** (`"Peminjaman tidak valid"`).
   - Jika baris ditemukan (sudah `SELESAI`) → **`409 Conflict`** (`"Peminjaman sudah dikembalikan sebelumnya. Muat ulang data sebelum mencoba lagi."`).
3. **Konsistensi keterlambatan, status barang, dan log dalam satu transaksi:**
   - Evaluasi keterlambatan menggunakan `isLoanLate({ ...peminjaman, status: "AKTIF" }, now)` agar batas 18.00 WIB tetap akurat setelah transisi status.
   - Status barang dikembalikan ke `TERSEDIA` hanya jika `deletedAt === null` dengan guard `where: { id: peminjaman.barangId, deletedAt: null }`.
   - Tepat satu entri `tx.logAktivitas.create` (`aksi: "UPDATE"`, `entitas: "PEMINJAMAN"`) dicatat dalam transaksi yang sama; kegagalan di langkah mana pun membatalkan seluruh transaksi (`ROLLBACK`).

---

## 4. Hasil Pengujian Concurrency (`peminjaman-concurrency.integration.mjs`)

Dijalankan terhadap production build terbaru (`next start` pada `127.0.0.1`) dan database PostgreSQL 18 lokal sementara (`fti_loan_test_<uuid>`, dihapus otomatis setelah selesai).

### Pembuktian Overlap Transaksi Nyata (Pengembalian)
Pada subtest baru (`three rounds`):
1. Koneksi blocker menahan `BEGIN; SELECT id FROM peminjaman WHERE id = $1 FOR UPDATE;`.
2. Dua request paralel `POST /api/peminjaman/{id}/kembali` (`ADMIN` dan `TEKNISI`) dikirim via `Promise.all`.
3. Runner memverifikasi `pg_stat_activity` (`wait_event_type = 'Lock'`) menunjukkan **`waiting >= 2`** sebelum blocker menjalankan `COMMIT`.

### Matriks Hasil Integrasi (11 Pass, 0 Fail, 0 Skipped — `5.25 s`)

| Subtest | Durasi | Status |
|---|---|---|
| `invalid HTTP input returns 400 without changing assets, loans or logs` | `479.22 ms` | **PASS** |
| `two overlapping requests: one 201, one 409, one loan and one log (three rounds)` | `353.14 ms` | **PASS** |
| `different assets can be borrowed together` | `17.51 ms` | **PASS** |
| `missing, deleted and maintenance assets do not create loans` | `18.08 ms` | **PASS** |
| `failure inserting peminjaman rolls back status, loan and log; retry succeeds` | `33.38 ms` | **PASS** |
| `failure inserting log_aktivitas rolls back status, loan and log; retry succeeds` | `22.99 ms` | **PASS** |
| `normal return permits a later loan of the same asset` | `34.18 ms` | **PASS** |
| **`two overlapping return requests: one 200, one 409, one return log (three rounds)`** | `365.02 ms` | **PASS** |
| `anonymous and university users cannot borrow` | `9.49 ms` | **PASS** |
| `deadline flags, filters, dashboard, export and return agree without GET writes` | `410.53 ms` | **PASS** |

---

## 5. Bukti Status HTTP dan Kondisi Database

Pada skenario pengembalian bersamaan (diulang **3 putaran**, seluruh putaran identik):

| Pemeriksaan | Hasil Aktual Terverifikasi |
|---|---|
| Status HTTP dua request bersamaan (`ADMIN` & `TEKNISI`) | Tepat **`[200, 409]`** |
| Body respons pemenang (`200`) | `id === loan.id`, `status === 'SELESAI'`, `tanggalKembali` terisi |
| Body respons ditolak (`409`) | `error` cocok `/sudah dikembalikan/` |
| Kondisi `barang` & `peminjaman` pasca-kembali | `barang.status = 'TERSEDIA'`, `loans = 1`, `active = 0`, `logs (CREATE) = 1` |
| Jumlah log pengembalian (`UPDATE PEMINJAMAN`) | Tepat **`1`** (tidak ada log ganda) |
| Pengulangan `POST /kembali` setelah selesai | **`409 Conflict`**, jumlah log pengembalian tetap **`1`** |
| Peminjaman ulang barang yang sama pasca-kembali | **`201 Created`**, `barang.status = 'DIPINJAM'`, `loans = 2`, `active = 1`, `logs (CREATE) = 2` |
| `POST /kembali` untuk ID tidak ada | **`400 Bad Request`** |
| Kebersihan DB pasca-uji | Sisa DB `fti_loan_test_*` = **`0`**; DB aplikasi `fti_uksw_db` utuh (`users=4`, `barang=981`, `peminjaman=3`, `pengeluaran=0`) |

---

## 6. Hasil Regression Test

| Pengujian | Perintah | Hasil |
|---|---|---|
| **Production Build & TypeScript** | `bun run build` | **LULUS (`exit 0`)** — Compiled `4.6s`, `Running TypeScript` selesai `7.1s` (0 error tanpa `ignoreBuildErrors`), `37/37` static pages. |
| **TypeScript penuh** | `npx tsc --noEmit --incremental false` | **LULUS (`exit 0`, 0 error)** |
| **Integrasi Concurrency PostgreSQL** | `node --test tests/peminjaman-concurrency.integration.mjs` | **11/11 PASS** (`0` fail, `0` skipped, `5.25 s`) |
| **White-Box Vitest** | `bunx vitest run` | **27/27 PASS** (`0` fail, `949 ms`) |
| **Seluruh Unit Test Node** (`api-user-privacy`, `peminjaman-deadline`, `peminjaman-input`, `pengeluaran-input`, `session-access`) | `node --test tests/*.test.mjs` | **119/119 PASS** (`0` fail, `0` skipped, `4.61 s`) |

---

## 7. Dampak Perubahan dan Risiko yang Masih Tersisa

### Dampak Perubahan
- Endpoint `POST /api/peminjaman/[id]/kembali` sekarang aman terhadap pengembalian bersamaan maupun klik/pengiriman ulang, serta konsisten menggunakan `409 Conflict` sebagaimana `POST /api/peminjaman`.
- Komponen `PinjamManager.tsx` sudah menangani error non-2xx dan menampilkan pesan error API melalui toast, sehingga tidak memerlukan perubahan UI.
- Status HTTP untuk pengembalian ulang peminjaman yang sudah `SELESAI` berubah dari `400` menjadi `409` (lebih akurat secara semantik HTTP); untuk ID peminjaman yang tidak ada tetap `400`.

### Risiko yang Masih Tersisa (di luar ruang lingkup `C-03`)
1. **Belum ada Partial Unique Index di level database** untuk `peminjaman("barangId") WHERE status = 'AKTIF'` (temuan `C-02`). Proteksi masih bergantung pada disiplin endpoint aplikasi.
2. **Belum ada `try/catch` terstruktur di sekitar `prisma.$transaction`** pada `POST /api/peminjaman` dan `POST /api/peminjaman/[id]/kembali` (temuan `C-04`). Rollback tetap bekerja penuh di PostgreSQL, namun error DB tak terduga (mis. timeout koneksi) mengembalikan 500 default Next.js.

---

## 8. Rekomendasi Peningkatan Aplikasi (Terpisah dari Temuan Reviewer — Belum Diimplementasikan)

Bagian berikut adalah usulan peningkatan arsitektur/ketahanan aplikasi di luar ruang lingkup perbaikan `C-03` dan **tidak diimplementasikan** pada tahap ini.

### R-01: Partial Unique Index PostgreSQL untuk Peminjaman Aktif
- **Tujuan:** Menjadikan database sebagai lapisan pertahanan terakhir agar mustahil ada dua baris `peminjaman` berstatus `AKTIF` untuk `barangId` yang sama, bahkan jika ada bug di endpoint lain atau script manual.
- **Fungsi / cara kerja:** Menambahkan migrasi SQL `CREATE UNIQUE INDEX "peminjaman_barangId_aktif_key" ON "peminjaman" ("barangId") WHERE "status" = 'AKTIF';` dan memetakan error Prisma `P2002` menjadi HTTP `409`.
- **Efek samping / dampak:** Membutuhkan migrasi baru dan memastikan data lama di database lokal/produksi tidak memiliki duplikasi peminjaman `AKTIF` sebelum migrasi dijalankan.
- **Kekurangan / batasan:** Prisma Schema belum mendukung syntax partial unique index secara deklaratif tanpa SQL kustom di berkas migrasi.
- **Prioritas:** **Disarankan**.

### R-02: Penanganan Error Transaksi Terstruktur (`try/catch`) pada Endpoint Peminjaman & Pengembalian
- **Tujuan:** Memastikan error database tak terduga (timeout transaksi, connection drop, deadlock) selalu mengembalikan respons JSON `{ error: "..." }` yang rapi bagi frontend, bukan respons HTML/kosong 500 default.
- **Fungsi / cara kerja:** Membungkus `prisma.$transaction` dengan `try/catch`, mencatat error server, dan mengembalikan `NextResponse.json({ error: "..." }, { status: 500 })` (atau `503`/`409` sesuai kode Prisma).
- **Efek samping / dampak:** Menambah 1 branch `catch` pada kedua route sehingga matriks White-Box/coverage perlu menyertakan 1 test simulasi kegagalan transaksi.
- **Kekurangan / batasan:** Tidak mengubah mekanisme rollback PostgreSQL; hanya merapikan format respons error ke klien.
- **Prioritas:** **Disarankan**.

### R-03: Transaksi & Validasi Status pada Soft-Delete Barang (`DELETE /api/barang/[id]`)
- **Tujuan:** Mencegah barang yang sedang `DIPINJAM` di-soft-delete secara bersamaan dengan transaksi peminjaman, serta menjamin `barang.update` dan `logAktivitas.create` tersimpan atomik.
- **Fungsi / cara kerja:** Membungkus `DELETE /api/barang/[id]` dalam interactive `$transaction`, memeriksa/mengunci baris `barang`, dan menolak penghapusan jika `status === "DIPINJAM"` (atau mencatat secara konsisten dalam satu transaksi).
- **Efek samping / dampak:** Admin tidak lagi dapat men-soft-delete barang sebelum peminjaman aktif dikembalikan (perlu disesuaikan bila memang kebijakan SARPRAS mengizinkan soft-delete saat dipinjam).
- **Kekurangan / batasan:** Mengubah aturan bisnis penghapusan aset, sehingga memerlukan konfirmasi aturan operasional SARPRAS terlebih dahulu.
- **Prioritas:** **Opsional**.

### R-04: Pembersihan Folder Generated Prisma Usang (`app/generated/prisma/`)
- **Tujuan:** Menghilangkan 13 berkas skema lama (`KategoriBarang`, `Transaksi`) yang tidak lagi diimpor di mana pun dan menyisakan `// @ts-nocheck` di dalam direktori `app/`.
- **Fungsi / cara kerja:** Menghapus direktori `app/generated/prisma/` dari repositori (klien Prisma aktif berada di root `generated/prisma/`).
- **Efek samping / dampak:** Mengurangi kebingungan saat audit kode dan menghilangkan seluruh `@ts-nocheck` dari `app/`.
- **Kekurangan / batasan:** Tidak berdampak pada runtime maupun build saat ini (sudah diverifikasi 0 import).
- **Prioritas:** **Opsional**.
