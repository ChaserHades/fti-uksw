# Verifikasi Concurrency — Proses Peminjaman Aset SARPRAS FTI UKSW

Tanggal verifikasi: 2026-12-01  
Acuan: `CONCURRENCY_AUDIT.md` (Tahap Verifikasi `CONC-01` s.d. `CONC-07`).  
Batasan yang dipatuhi: tidak mengubah source code, konfigurasi, migrasi, atau dependensi; tidak menggunakan `fti_uksw_db`; tidak mengakses database Neon; tidak mencetak credential atau isi `.env`; tidak melakukan commit/push.

---

## 1. Lingkungan & Isolasi Pengujian

| Aspek | Kondisi Aktual |
|---|---|
| Berkas uji | `tests/peminjaman-concurrency.integration.mjs` |
| Perintah | `node --test tests/peminjaman-concurrency.integration.mjs` (dengan `TEST_DATABASE_ADMIN_URL` mengarah ke database maintenance `postgres` pada `localhost:5432`) |
| Server aplikasi | Next.js `16.2.6` hasil production build (`.next/BUILD_ID`, tanpa `ignoreBuildErrors`) dijalankan oleh runner uji pada `127.0.0.1` dengan port acak (`next start`) |
| Basis data uji | Database sementara baru `fti_loan_test_<uuid>` di PostgreSQL 18 lokal, diinisialisasi dari seluruh 8 berkas `prisma/migrations/*/migration.sql` |
| Pembersihan pasca-uji | `DROP DATABASE fti_loan_test_<uuid> WITH (FORCE)` otomatis di blok `finally` |
| Verifikasi sisa DB sementara | `SELECT count(*) FROM pg_database WHERE datname LIKE 'fti_loan_test_%'` → **`0`** |
| Verifikasi DB aplikasi `fti_uksw_db` | Tetap tidak berubah: `users=4`, `barang=981`, `peminjaman=3`, `pengeluaran=0` |

---

## 2. Ringkasan Eksekusi

| Metrik | Hasil |
|---|---|
| Total test dilaporkan runner | **10** (1 induk + 9 subtest) |
| Lulus (`pass`) | **10** |
| Gagal (`fail`) | **0** |
| Dilewati / Dibatalkan | **0** |
| Total durasi | `10.61 s` (`10605.97 ms`) |
| Exit code | **`0`** |

---

## 3. Hasil Pengujian per Skenario (`CONC-01` s.d. `CONC-07`)

### Pembuktian Overlap Deterministik pada `CONC-01`

Pengujian tidak hanya mengandalkan dua pemanggilan `fetch` paralel yang berdekatan waktunya:
1. Koneksi PostgreSQL terpisah (`blocker`) membuka transaksi `BEGIN` dan menahan kunci baris dengan `SELECT id FROM barang WHERE id = $1 FOR UPDATE`.
2. Dua permintaan HTTP `POST /api/peminjaman` (`ADMIN` dan `TEKNISI`) dikirim bersamaan via `Promise.all`.
3. Runner memantau `pg_stat_activity` (`WHERE datname = current_database() AND wait_event_type = 'Lock'`) dan memverifikasi **`waiting >= 2`** sebelum `blocker` menjalankan `COMMIT`.
4. Hal ini membuktikan kedua transaksi benar-benar bertumpang tindih di dalam PostgreSQL saat memperebutkan baris `barang` yang sama.

### Matriks Hasil Skenario

| Kode | Skenario | Subtest pada `peminjaman-concurrency.integration.mjs` | Status HTTP Terverifikasi | Kondisi DB Terverifikasi (`barang`, `peminjaman`, `log_aktivitas`) | Durasi | Status |
|---|---|---|---|---|---|---|
| **CONC-01** | Dua permintaan bersamaan meminjam barang yang sama (3 putaran, `ADMIN` & `TEKNISI`, overlap lock `waiting >= 2`) | `two overlapping requests: one 201, one 409, one loan and one log (three rounds)` | Tepat **`[201, 409]`** di ketiga putaran; pesan `409` cocok dengan `/sudah dipinjam\|tidak lagi tersedia/`; respons `201` bebas `password`/`sessionVersion` | `status: 'DIPINJAM'`, `loans: 1`, `active: 1`, `logs (CREATE PEMINJAMAN): 1` pada tiap putaran | `326.61 ms` | **PASS** |
| **CONC-02** | Percobaan ulang setelah konflik (sebelum barang dikembalikan) | Bagian akhir subtest `two overlapping requests...` (baris `166–167`) | **`409 Conflict`** pada tiap putaran | `loans` tetap **`1`** (tidak bertambah) | *(bagian CONC-01)* | **PASS** |
| **CONC-03** | Dua permintaan bersamaan untuk 2 barang berbeda | `different assets can be borrowed together` | **`[201, 201]`** (keduanya berhasil tanpa saling memblokir) | Masing-masing barang: `status: 'DIPINJAM'`, `loans: 1`, `active: 1`, `logs: 1` | `17.25 ms` | **PASS** |
| **CONC-04** | Rollback saat kegagalan `INSERT` ke `peminjaman` (via trigger sementara) + retry setelah gangguan dilepas | `failure inserting peminjaman rolls back status, loan and log; retry succeeds` | Saat trigger aktif: **`500`**; saat retry: **`201`** | Pasca gagal: `status: 'TERSEDIA'`, `loans: 0`, `active: 0`, `logs: 0` (total `log_aktivitas` tidak bertambah). Pasca retry: `status: 'DIPINJAM'`, `loans: 1`, `active: 1`, `logs: 1` | `35.41 ms` | **PASS** |
| **CONC-05** | Rollback saat kegagalan `INSERT` ke `log_aktivitas` (via trigger sementara) + retry setelah gangguan dilepas | `failure inserting log_aktivitas rolls back status, loan and log; retry succeeds` | Saat trigger aktif: **`500`**; saat retry: **`201`** | Pasca gagal: `status: 'TERSEDIA'`, `loans: 0`, `active: 0`, `logs: 0` (total `log_aktivitas` tidak bertambah). Pasca retry: `status: 'DIPINJAM'`, `loans: 1`, `active: 1`, `logs: 1` | `25.83 ms` | **PASS** |
| **CONC-06** | Barang tidak ditemukan, sudah dihapus (`deletedAt != null`), atau `MAINTENANCE` | `missing, deleted and maintenance assets do not create loans` | Hilang: **`400`**; Terhapus: **`400`**; `MAINTENANCE`: **`409`** | Status barang tidak berubah; `loans: 0`, `active: 0`, `logs: 0` | `19.46 ms` | **PASS** |
| **CONC-07** | Pengembalian normal lalu peminjaman ulang barang yang sama | `normal return permits a later loan of the same asset` | Pinjam 1: **`201`**; Kembali: **`200`** (`status: 'SELESAI'`); Pinjam 2: **`201`** | Pasca kembali: `status: 'TERSEDIA'`, `loans: 1`, `active: 0`, `logs: 1`. Pasca pinjam 2: `status: 'DIPINJAM'`, `loans: 2`, `active: 1`, `logs: 2` | `40.67 ms` | **PASS** |

### Subtest Pendukung yang Turut Lulus dalam Rangkaian yang Sama

| Subtest | Durasi | Status |
|---|---|---|
| `invalid HTTP input returns 400 without changing assets, loans or logs` | `710.40 ms` | **PASS** |
| `anonymous and university users cannot borrow` (`401` dan `403`, `0` perubahan DB) | `6.86 ms` | **PASS** |
| `deadline flags, filters, dashboard, export and return agree without GET writes` | `329.71 ms` | **PASS** |

---

## 4. Catatan Teknis Lingkungan

- Pada percobaan pertama di dalam sandbox terminal Windows, koneksi TCP ke `localhost:5432` ditolak OS (`EACCES`). Pengujian kemudian dijalankan di luar sandbox tanpa mengubah perintah maupun kode dan seluruh 10 tes lulus.

---

## 5. Kesimpulan

1. **Penanganan concurrency pada `POST /api/peminjaman` terbukti berfungsi secara aktual** pada production build terbaru dengan PostgreSQL nyata: seluruh skenario **`CONC-01` s.d. `CONC-07` lulus 100%** (`10 pass, 0 fail`).
2. Dua permintaan yang benar-benar bertumpang tindih untuk barang yang sama menghasilkan tepat **1 `201 Created`** dan **1 `409 Conflict`**, dengan tepat **1 transaksi peminjaman aktif**, **1 log aktivitas**, dan status barang `DIPINJAM` (tidak ada transaksi ganda).
3. Kegagalan di tengah transaksi (`peminjaman` maupun `log_aktivitas`) terbukti melakukan **rollback penuh** tanpa meninggalkan data yatim.
4. Database sementara telah dibersihkan (`0` sisa `fti_loan_test_*`) dan `fti_uksw_db` tidak tersentuh.
5. **Menunggu persetujuan untuk tahap berikutnya:** temuan residual `C-03` pada `POST /api/peminjaman/[id]/kembali` (pengembalian bersamaan) belum diubah sesuai batasan tahap ini dan menunggu persetujuan Anda sebelum diperbaiki.
