# Laporan Audit ERD, Foreign Key, dan Cardinality Sistem SARPRAS FTI UKSW

**Tanggal Audit:** 2026-12-02  
**Sifat Pekerjaan:** Audit Read-Only (tanpa mengubah `prisma/schema.prisma`, file migrasi, kode aplikasi, database lokal/produksi, maupun diagram ERD yang ada)  
**Sumber Bukti:** `prisma/schema.prisma`, seluruh 10 migrasi pada `prisma/migrations/`, katalog sistem PostgreSQL lokal (`localhost:5432/fti_uksw_db` secara *read-only*), kode aplikasi pada `app/api/` & `lib/`, serta dokumentasi ERD/laporan pada `docs/`.

---

## 1. Ringkasan Hasil Audit

Secara struktural, basis data PostgreSQL aplikasi SARPRAS FTI UKSW saat ini terdiri dari **9 model/tabel domain** (ditambah tabel internal `_prisma_migrations`), **7 enum** pada `prisma/schema.prisma`, dan **11 Foreign Key constraint** yang terverifikasi aktif di katalog `pg_constraint` PostgreSQL lokal. Seluruh 11 relasi tersebut bersifat **satu-ke-banyak (1:N)** — **tidak terdapat relasi 1:1** (tidak ada kolom FK yang memiliki *unique constraint*) dan **tidak terdapat tabel penghubung M:N implisit/eksplisit** (hubungan banyak-ke-banyak antara `Barang` dan `Pengeluaran` dimodelkan melalui entitas perantara `KelompokPembelian` dengan dua FK 1:N opsional, di samping satu FK langsung `Barang.pengeluaranId`).

Namun, audit menemukan **ketidaksesuaian signifikan** antara struktur basis data terbaru dengan ERD dan naskah dokumentasi proyek:

1. **Entitas baru belum masuk ke ERD maupun naskah TTU:** Model `LampiranPengeluaran` (termasuk field siklus hidup penghapusan `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`) belum ada di ERD `docs/Alur_Sistem.md`, `docs/Laporan_Kerja.md`, maupun naskah `docs/Laporan_Tugas_Talenta_Unggul.md` (yang seluruhnya masih menyebut 8 model dan penyimpanan Base64).
2. **Kesalahan kardinalitas wajib vs opsional pada 3 relasi:** Kedua diagram Mermaid ERD yang ada (`docs/Alur_Sistem.md` dan `docs/Laporan_Kerja.md`) menggambarkan `RUANGAN ||--o{ BARANG`, `KELOMPOK_PEMBELIAN ||--o{ BARANG`, dan `KELOMPOK_PEMBELIAN ||--o{ PENGELUARAN` dengan notasi wajib (`||` = tepat satu), padahal ketiga FK tersebut bersifat **nullable (`String?`)** dengan `ON DELETE SET NULL`, sehingga kardinalitas sebenarnya adalah opsional (`|o--o{`, yakni `0..1` ke `0..N`).
3. **Kesalahan nilai enum & atribut yang hilang pada ERD lama:** `docs/Alur_Sistem.md` menuliskan nilai `JenisPengeluaran` sebagai `"SPB atau KWITANSI atau NOTA"` (seharusnya `PEMBELIAN_ASET | MAINTENANCE | LAINNYA`) dan `StatusPeminjaman` sebagai `"DIPINJAM atau DIKEMBALIKAN"` (seharusnya `AKTIF | SELESAI`). `docs/Laporan_Kerja.md` mencantumkan relasi `KATEGORI` tanpa blok definisi entitas dan menyebut 6 enum (seharusnya 7 enum).
4. **Schema drift antara migrasi/PostgreSQL dan `schema.prisma`:** Migrasi `20261002072806_add_superadmin_role` menambahkan nilai `'SUPERADMIN'` pada enum PostgreSQL `"Role"`, yang tidak tercantum di `prisma/schema.prisma`.

---

## 2. Daftar Model

Seluruh 9 model pada `prisma/schema.prisma` (dipetakan ke 9 tabel PostgreSQL) telah diperiksa beserta kunci, atribut penting, relasi, constraint, indeks, dan rekomendasi pencantumannya pada ERD laporan akademik:

| No | Model (`@@map`) | Primary Key | Field Penting | Foreign Key | Unique Constraint & Index | Rekomendasi untuk ERD Akademik |
| :-: | --- | --- | --- | --- | --- | --- |
| 1 | **`User`** (`users`) | `id` (`cuid`) | `name?`, `email`, `password?`, `provider`, `role` (`Role`), `statusVerifikasi`, `mustChangePassword`, `sessionVersion` (`Int @default(0)`), `createdAt`, `updatedAt` | Tidak ada (sisi induk dari 4 relasi 1:N) | `PK(id)`, `UNIQUE(email)` (`users_email_key`) | **Wajib (Entitas Utama)** — Aktor autentikasi & pencatat transaksi. |
| 2 | **`Kategori`** (`kategori`) | `id` (`cuid`) | `nama`, `keterangan?`, `createdAt`, `updatedAt` | Tidak ada (induk `Barang`) | `PK(id)`, `UNIQUE(nama)` (`kategori_nama_key`) | **Wajib (Entitas Utama)** — Master klasifikasi aset wajib. |
| 3 | **`Ruangan`** (`ruangan`) | `id` (`cuid`) | `kode`, `nama`, `lantai?`, `createdAt`, `updatedAt` | Tidak ada (induk `Barang`) | `PK(id)`, `UNIQUE(kode)` (`ruangan_kode_key`) | **Wajib (Entitas Utama)** — Master lokasi fisik aset (opsional). |
| 4 | **`Barang`** (`barang`) | `id` (`cuid`) | `namaBarang?`, `progdi?`, `label?`, `labelAset?`, `sn?`, `merek?`, `model?`, `tipe?`, `vendor?`, `kondisi`, `status`, `jumlah`, `harga?`, `tanggalDatang?`, `tanggalPindah?`, `pembelianKe?`, `hasSticker`, `qrCode?`, `foto?`, `deletedAt?` | `kategoriId` (NOT NULL), `ruanganId` (NULL), `pengeluaranId` (NULL), `kelompokPembelianId` (NULL) | `PK(id)` (catatan: `UNIQUE(label)` sudah dihapus pada migrasi `20260730164231`; belum ada indeks sekunder pada FK) | **Wajib (Entitas Utama)** — Inti sistem inventaris aset. |
| 5 | **`Peminjaman`** (`peminjaman`) | `id` (`cuid`) | `namaPeminjam`, `ruanganTujuan`, `tanggalPinjam`, `tanggalKembali?`, `deadlineKembali`, `status` (`AKTIF`/`SELESAI`), `terlambat`, `catatan?` | `barangId` (NOT NULL), `userId` (NOT NULL) | `PK(id)` (belum ada indeks sekunder pada FK) | **Wajib (Entitas Utama)** — Transaksi peminjaman & pengembalian. |
| 6 | **`Pengeluaran`** (`pengeluaran`) | `id` (`cuid`) | `judul`, `namaBarang?`, `progdi?`, `deskripsi?`, `nominal`, `tanggal`, `jenis` (`JenisPengeluaran`), `jenisBukti?`, `nomorBukti?`, `notaUrls` (`String[]`, transisi legacy), `kodePembelian?`, `pembelianKe?` | `userId` (NOT NULL), `kelompokPembelianId` (NULL) | `PK(id)` (belum ada indeks sekunder pada FK) | **Wajib (Entitas Utama)** — Pencatatan cashflow/pengeluaran. |
| 7 | **`KelompokPembelian`** (`kelompok_pembelian`) | `id` (`cuid`) | `kode` (`MMYYYY-NNN`), `tanggal`, `pembelianKe`, `createdAt`, `updatedAt` | Tidak ada (induk `Barang` & `Pengeluaran`) | `PK(id)`, `UNIQUE(kode)` (`kelompok_pembelian_kode_key`) | **Wajib (Entitas Utama)** — Pengelompokan periode pengadaan yang menghubungkan banyak aset & bukti bayar. |
| 8 | **`LampiranPengeluaran`** (`lampiran_pengeluaran`) | `id` (`cuid`) | `storageDriver`, `storageKey`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `status` (`ACTIVE`/`PENDING_DELETE`), `deleteRequestedAt?`, `deleteRequestedById?` *(bukan FK)*, `deleteError?`, `deleteAttempts`, `createdAt` | `pengeluaranId` (NOT NULL), `uploadedById` (NULL) | `PK(id)`, `UNIQUE(storageKey)`, `INDEX(pengeluaranId)`, `INDEX(pengeluaranId, status)`, `INDEX(status)` | **Wajib (Entitas Utama / Pendukung Keuangan)** — Menggantikan penyimpanan Base64 dan menjadi bagian inti revisi arsitektur penyimpanan lampiran. |
| 9 | **`LogAktivitas`** (`log_aktivitas`) | `id` (`cuid`) | `aksi` (`AksiLog`), `entitas`, `entitasId?` *(referensi polimorfik, bukan FK)*, `detail`, `createdAt` | `userId` (NOT NULL) | `PK(id)` (belum ada indeks sekunder pada `userId` atau `(entitas, entitasId)`) | **Disarankan Ditampilkan (Entitas Audit)** — Terhubung langsung ke `User` via FK; cantumkan catatan bahwa `entitas`/`entitasId` bersifat polimorfik non-FK. |

### Catatan Khusus Enum pada `prisma/schema.prisma` (7 Enum)
1. `Role`: `ADMIN`, `TEKNISI`, `UNIVERSITAS` *(drift di PostgreSQL: terdapat tambahan `SUPERADMIN`)*
2. `StatusVerifikasi`: `PENDING`, `APPROVED`, `REJECTED`
3. `KondisiBarang`: `BAIK`, `RUSAK_RINGAN`, `RUSAK_BERAT`
4. `StatusBarang`: `TERSEDIA`, `DIPINJAM`, `MAINTENANCE`
5. `StatusPeminjaman`: `AKTIF`, `SELESAI`
6. `JenisPengeluaran`: `PEMBELIAN_ASET`, `MAINTENANCE`, `LAINNYA`
7. `AksiLog`: `CREATE`, `UPDATE`, `DELETE`, `IMPORT`

---

## 3. Matriks Relasi

### A. Matriks Seluruh 11 Relasi Foreign Key Aktif

Seluruh relasi di bawah telah diverifikasi secara silang pada `prisma/schema.prisma`, file SQL di `prisma/migrations/`, dan katalog `pg_constraint` PostgreSQL lokal (`fti_uksw_db`). Seluruh constraint menerapkan `ON UPDATE CASCADE`. **Tidak ada relasi 1:1 maupun tabel pivot M:N.**

| Model asal | Foreign key | Model tujuan | Cardinality | Mandatory/Optional | OnDelete | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `Barang` | `kategoriId` | `Kategori` | `N : 1` (`Kategori 1` ↔ `Barang 0..N`) | Mandatory (`NOT NULL`) | `RESTRICT` | **Sesuai** di schema, migrasi, PG, & ERD |
| `Barang` | `ruanganId` | `Ruangan` | `N : 0..1` (`Ruangan 0..1` ↔ `Barang 0..N`) | Optional (`NULL`) | `SET NULL` | **Mismatch ERD** (ERD lama memakai `\|\|--o{`, seharusnya `\|o--o{`) |
| `Barang` | `pengeluaranId` | `Pengeluaran` | `N : 0..1` (`Pengeluaran 0..1` ↔ `Barang 0..N`) | Optional (`NULL`) | `SET NULL` | **Sesuai secara schema/ERD**, namun *dual-path* di aplikasi (lihat Bagian 5) |
| `Barang` | `kelompokPembelianId` | `KelompokPembelian` | `N : 0..1` (`KelompokPembelian 0..1` ↔ `Barang 0..N`) | Optional (`NULL`) | `SET NULL` | **Mismatch ERD** (ERD lama memakai `\|\|--o{`, seharusnya `\|o--o{`) |
| `Peminjaman` | `barangId` | `Barang` | `N : 1` (`Barang 1` ↔ `Peminjaman 0..N`) | Mandatory (`NOT NULL`) | `RESTRICT` | **Sesuai** di schema, migrasi, PG, & ERD |
| `Peminjaman` | `userId` | `User` | `N : 1` (`User 1` ↔ `Peminjaman 0..N`) | Mandatory (`NOT NULL`) | `RESTRICT` | **Sesuai** di schema, migrasi, PG, & ERD |
| `Pengeluaran` | `userId` | `User` | `N : 1` (`User 1` ↔ `Pengeluaran 0..N`) | Mandatory (`NOT NULL`) | `RESTRICT` | **Sesuai** di schema, migrasi, PG, & ERD |
| `Pengeluaran` | `kelompokPembelianId` | `KelompokPembelian` | `N : 0..1` (`KelompokPembelian 0..1` ↔ `Pengeluaran 0..N`) | Optional (`NULL`) | `SET NULL` | **Mismatch ERD** (ERD lama memakai `\|\|--o{`, seharusnya `\|o--o{`) |
| `LogAktivitas` | `userId` | `User` | `N : 1` (`User 1` ↔ `LogAktivitas 0..N`) | Mandatory (`NOT NULL`) | `RESTRICT` | **Sesuai** di schema, migrasi, PG, & ERD |
| `LampiranPengeluaran` | `pengeluaranId` | `Pengeluaran` | `N : 1` (`Pengeluaran 1` ↔ `LampiranPengeluaran 0..N`) | Mandatory (`NOT NULL`) | `CASCADE` | **Hilang di ERD** (belum ada di ERD lama & naskah TTU) |
| `LampiranPengeluaran` | `uploadedById` | `User` | `N : 0..1` (`User 0..1` ↔ `LampiranPengeluaran 0..N`) | Optional (`NULL`) | `SET NULL` | **Hilang di ERD** (belum ada di ERD lama & naskah TTU) |

### B. Verifikasi Detail per Relasi (Schema, Migrasi, & PostgreSQL)

1. **`Barang.kategoriId` → `Kategori.id`**
   - Schema: `prisma/schema.prisma:118,125` (`kategoriId String`, `@relation(fields: [kategoriId], references: [id])`, tanpa `@unique`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:144`, constraint `barang_kategoriId_fkey` (`NOT NULL`, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Barang` **wajib** memiliki tepat 1 `Kategori` (`1..1`); satu `Kategori` dapat memiliki `0..N` `Barang`.
2. **`Barang.ruanganId` → `Ruangan.id`**
   - Schema: `prisma/schema.prisma:119,126` (`ruanganId String?`, `ruangan Ruangan?`).
   - Migrasi & PG: `20260612013707_init/migration.sql:109`, constraint `barang_ruanganId_fkey` (`NULLABLE`, `ON DELETE SET NULL`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Barang` memiliki `0..1` `Ruangan` (opsional); satu `Ruangan` dapat menampung `0..N` `Barang`.
3. **`Barang.pengeluaranId` → `Pengeluaran.id`**
   - Schema: `prisma/schema.prisma:120,127` (`pengeluaranId String?`, `pengeluaran Pengeluaran?`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:147`, constraint `barang_pengeluaranId_fkey` (`NULLABLE`, `ON DELETE SET NULL`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Barang` memiliki `0..1` `Pengeluaran` langsung (opsional); satu `Pengeluaran` dapat direferensikan oleh `0..N` `Barang`.
4. **`Barang.kelompokPembelianId` → `KelompokPembelian.id`**
   - Schema: `prisma/schema.prisma:121,128` (`kelompokPembelianId String?`, `kelompokPembelian KelompokPembelian?`).
   - Migrasi & PG: `20260730120000_add_kelompok_pembelian/migration.sql:36`, constraint `barang_kelompokPembelianId_fkey` (`NULLABLE`, `ON DELETE SET NULL`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Barang` tergabung dalam `0..1` `KelompokPembelian`; satu `KelompokPembelian` menaungi `0..N` `Barang`.
5. **`Peminjaman.barangId` → `Barang.id`**
   - Schema: `prisma/schema.prisma:136,151` (`barangId String`, `barang Barang`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:150`, constraint `peminjaman_barangId_fkey` (`NOT NULL`, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Peminjaman` **wajib** merujuk tepat 1 `Barang`; satu `Barang` dapat memiliki `0..N` riwayat `Peminjaman`.
6. **`Peminjaman.userId` → `User.id`**
   - Schema: `prisma/schema.prisma:137,152` (`userId String`, `user User`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:153`, constraint `peminjaman_userId_fkey` (`NOT NULL`, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Peminjaman` **wajib** dicatat oleh tepat 1 `User` (petugas/admin); satu `User` dapat mencatat `0..N` `Peminjaman`.
7. **`Pengeluaran.userId` → `User.id`**
   - Schema: `prisma/schema.prisma:176,180` (`userId String`, `user User`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:156`, constraint `pengeluaran_userId_fkey` (`NOT NULL`, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Pengeluaran` **wajib** dicatat oleh tepat 1 `User`; satu `User` dapat menginput `0..N` `Pengeluaran`.
8. **`Pengeluaran.kelompokPembelianId` → `KelompokPembelian.id`**
   - Schema: `prisma/schema.prisma:177,182` (`kelompokPembelianId String?`, `kelompokPembelian KelompokPembelian?`).
   - Migrasi & PG: `20260730120000_add_kelompok_pembelian/migration.sql:44`, constraint `pengeluaran_kelompokPembelianId_fkey` (`NULLABLE`, `ON DELETE SET NULL`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `Pengeluaran` tergabung dalam `0..1` `KelompokPembelian`; satu `KelompokPembelian` menaungi `0..N` `Pengeluaran`.
9. **`LogAktivitas.userId` → `User.id`**
   - Schema: `prisma/schema.prisma:201,203` (`userId String`, `user User`).
   - Migrasi & PG: `20260729120000_sync_schema_tahap3/migration.sql:159`, constraint `log_aktivitas_userId_fkey` (`NOT NULL`, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`).
   - Kardinalitas dua sisi: Satu `LogAktivitas` **wajib** merujuk tepat 1 `User` pelaku; satu `User` dapat menghasilkan `0..N` `LogAktivitas`.
10. **`LampiranPengeluaran.pengeluaranId` → `Pengeluaran.id`**
    - Schema: `prisma/schema.prisma:224,239` (`pengeluaranId String`, `pengeluaran Pengeluaran @relation(..., onDelete: Cascade)`).
    - Migrasi & PG: `20261202073500_add_lampiran_pengeluaran/migration.sql:24`, constraint `lampiran_pengeluaran_pengeluaranId_fkey` (`NOT NULL`, `ON DELETE CASCADE`, `ON UPDATE CASCADE`).
    - Kardinalitas dua sisi: Satu `LampiranPengeluaran` **wajib** milik tepat 1 `Pengeluaran`; satu `Pengeluaran` dapat memiliki `0..N` `LampiranPengeluaran` (dibatasi maksimal 5 file di lapisan validasi aplikasi).
11. **`LampiranPengeluaran.uploadedById` → `User.id`**
    - Schema: `prisma/schema.prisma:231,240` (`uploadedById String?`, `uploadedBy User? @relation(..., onDelete: SetNull)`).
    - Migrasi & PG: `20261202073500_add_lampiran_pengeluaran/migration.sql:27`, constraint `lampiran_pengeluaran_uploadedById_fkey` (`NULLABLE`, `ON DELETE SET NULL`, `ON UPDATE CASCADE`).
    - Kardinalitas dua sisi: Satu `LampiranPengeluaran` merujuk `0..1` `User` pengunggah; satu `User` dapat mengunggah `0..N` `LampiranPengeluaran`.

### C. Field yang Menyerupai Relasi tetapi BUKAN Foreign Key (Dikonfirmasi Tanpa Constraint)

| Model & Field | Tipe | Bukti Non-FK | Penjelasan |
| --- | --- | --- | --- |
| `LampiranPengeluaran.deleteRequestedById` | `String?` | `prisma/schema.prisma:234` & `20261202090000_add_lampiran_delete_status/migration.sql:5` (tanpa `@relation` & tanpa `FOREIGN KEY`) | Menyimpan ID `ADMIN` peminta hapus secara teks untuk audit/retry; **jangan digambar sebagai FK ke `User`**. |
| `LogAktivitas.entitas` + `entitasId` | `String`, `String?` | `prisma/schema.prisma:198-199` (tanpa `@relation` & tanpa `FOREIGN KEY`) | Referensi polimorfik ke `BARANG`, `PEMINJAMAN`, `PENGELUARAN`, `RUANGAN`, `KATEGORI`; **jangan digambar sebagai FK ke tabel entitas lain**. |
| `Peminjaman.ruanganTujuan` | `String` | `prisma/schema.prisma:141` | Free-text nama ruangan tujuan penggunaan; **tidak berelasi FK ke `Ruangan`**. |
| `Pengeluaran.kodePembelian` | `String?` | `prisma/schema.prisma:173` | Kode teks denormalisasi (`MMYYYY-NNN`) yang dipakai sebagai *fallback* pencarian invoice; relasi resminya melalui `kelompokPembelianId`. |

---

## 4. Hasil Pemeriksaan Migrasi

Seluruh 10 direktori migrasi dalam `prisma/migrations/` (ditambah satu berkas kosong `prisma/migrations/sync.sql`) telah diperiksa secara berurutan:

| Urutan | Nama Migrasi | Ringkasan Perubahan Struktural |
| :-: | --- | --- |
| 1 | `20260612013707_init` | Membuat 5 tabel awal (`users`, `kategori_barang`, `ruangan`, `barang`, `transaksi`), 5 enum (`Role` dengan `'PETUGAS'`, `StatusVerifikasi`, `KondisiBarang`, `StatusBarang`, `StatusTransaksi`), 4 unique index, dan 4 FK awal. |
| 2 | `20260615021844_add_transaksi_peminjam_fields` | Menambah `namaPeminjam` dan `ruanganPinjam` (NOT NULL) pada tabel `transaksi`. |
| 3 | `20260615100319_add_has_sticker` | Menambah kolom `hasSticker BOOLEAN NOT NULL DEFAULT false` pada `barang`. |
| 4 | `20260729120000_sync_schema_tahap3` | Restrukturisasi besar: mengganti enum `Role` (`PETUGAS` → `TEKNISI`), menghapus `kategori_barang`, `transaksi`, & `StatusTransaksi`; membuat `kategori`, `peminjaman`, `pengeluaran`, `log_aktivitas`, `StatusPeminjaman`, `JenisPengeluaran`, `AksiLog`; menambah `mustChangePassword` pada `users`, 16 kolom baru pada `barang` (termasuk `deletedAt`, `pengeluaranId`, `label`), menghapus `gedung`/`kapasitas` pada `ruangan`; menambah `UNIQUE(barang.label)` dan 6 FK baru (sementara `barang_ruanganId_fkey` tetap bertahan dari migrasi #1). |
| 5 | `20260730120000_add_kelompok_pembelian` | Membuat tabel `kelompok_pembelian` (`UNIQUE(kode)`), menambah kolom nullable `kelompokPembelianId` + FK `ON DELETE SET NULL` pada `barang` dan `pengeluaran`. |
| 6 | `20260730164231_remove_label_unique` | Menghapus unique index `barang_label_key` agar label legacy non-unik tidak memblokir impor/pendataan. |
| 7 | `20261002072806_add_superadmin_role` | Menambahkan nilai enum `ALTER TYPE "Role" ADD VALUE 'SUPERADMIN';` pada PostgreSQL. |
| 8 | `20261019070000_add_session_version` | Menambah kolom `sessionVersion INTEGER NOT NULL DEFAULT 0` pada `users`. |
| 9 | `20261202073500_add_lampiran_pengeluaran` | Membuat tabel `lampiran_pengeluaran`, `UNIQUE(storageKey)`, `INDEX(pengeluaranId)`, FK `pengeluaranId` (`ON DELETE CASCADE`) dan `uploadedById` (`ON DELETE SET NULL`). |
| 10 | `20261202090000_add_lampiran_delete_status` | Migrasi aditif menambahkan `status` (`DEFAULT 'ACTIVE'`), `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts` (`DEFAULT 0`), `INDEX(pengeluaranId, status)`, dan `INDEX(status)` pada `lampiran_pengeluaran`. |

### Temuan Perbandingan Migrasi vs `prisma/schema.prisma` vs PostgreSQL Lokal

1. **Schema Drift Nyata — Nilai Enum `Role.SUPERADMIN`:**
   - Migrasi #7 (`20261002072806_add_superadmin_role/migration.sql:2`) dan katalog `pg_enum` pada PostgreSQL lokal menunjukkan `Role = {ADMIN, TEKNISI, UNIVERSITAS, SUPERADMIN}`.
   - `prisma/schema.prisma:12-16` hanya mendefinisikan `ADMIN`, `TEKNISI`, `UNIVERSITAS`.
   - Dampak: `prisma migrate dev` mendeteksi *drift* dan mencoba menurunkan tipe enum `Role`; tidak diperbaiki pada tahap audit ini sesuai batasan.
2. **File Sisa Kosong:** `prisma/migrations/sync.sql` berukuran 0 byte berada di dalam direktori migrasi (tidak diproses sebagai direktori migrasi berawalan timestamp, tetapi merupakan artefak yang tidak terpakai).
3. **Nullability Kolom Array `pengeluaran.notaUrls`:** Pada migrasi #4 (`20260729120000_sync_schema_tahap3/migration.sql:114`) dan `information_schema.columns`, `"notaUrls" TEXT[] DEFAULT ARRAY[]::TEXT[]` tercatat `is_nullable = YES` (perilaku standar DDL Prisma untuk kolom array PostgreSQL), sedangkan di sisi TypeScript Prisma diperlakukan sebagai `string[]`.
4. **Ketiadaan Indeks Sekunder pada FK Tabel Inti:** Hanya `lampiran_pengeluaran` yang memiliki indeks non-unik eksplisit pada kolom FK (`pengeluaranId`). Kolom FK lain (`barang.kategoriId`, `barang.ruanganId`, `barang.pengeluaranId`, `barang.kelompokPembelianId`, `peminjaman.barangId`, `peminjaman.userId`, `pengeluaran.userId`, `pengeluaran.kelompokPembelianId`, `log_aktivitas.userId`) belum memiliki indeks eksplisit di migrasi maupun PostgreSQL (catatan performa, bukan kesalahan relasi).
5. **Kesesuaian Seluruh 9 Tabel & 11 FK:** Di luar *drift* `Role.SUPERADMIN`, seluruh 9 tabel, 95 kolom, 11 FK (termasuk `ON DELETE` & `ON UPDATE`), 5 *unique index*, dan 3 *secondary index* pada PostgreSQL lokal **100% cocok** dengan `prisma/schema.prisma` dan akumulasi 10 migrasi.

---

## 5. Hasil Pemeriksaan Implementasi Aplikasi

Pemeriksaan query Prisma di `app/api/` dan `lib/` terhadap 7 fokus relasi utama menunjukkan hasil berikut:

1. **`Barang` ↔ `Kategori` (Sesuai, dengan 1 catatan edge-case soft-delete):**
   - `POST /api/barang` (`app/api/barang/route.ts:182-189`), `PUT /api/barang/[id]` (`app/api/barang/[id]/route.ts:44-48`), dan `POST /api/barang/import` (`app/api/barang/import/route.ts:52-66`) selalu memastikan `kategoriId` terisi (fallback `"Belum Dikategorikan"` saat impor/edit), sesuai dengan constraint `NOT NULL` (`1..1` pada sisi `Kategori`).
   - **Catatan edge-case:** `DELETE /api/kategori/[id]` (`app/api/kategori/[id]/route.ts:40-48`) hanya menghitung barang aktif (`deletedAt: null`) sebelum menjalankan `prisma.kategori.delete`, tanpa `try/catch`. Jika masih ada barang *soft-deleted* yang memakai kategori tersebut, `ON DELETE RESTRICT` di PostgreSQL akan menolak penghapusan dengan error `P2003`.
2. **`Barang` ↔ `Ruangan` (Sesuai):**
   - `POST /api/barang` (`app/api/barang/route.ts:191`), `PUT /api/barang/[id]` (`app/api/barang/[id]/route.ts:50-52`), dan `POST /api/barang/import` (`app/api/barang/import/route.ts:69-84`) mengizinkan `ruanganId = null`, membuktikan relasi bersifat **opsional (`0..1`)**.
   - `DELETE /api/ruangan/[id]` (`app/api/ruangan/[id]/route.ts:43-51`) menolak penghapusan jika masih ada aset aktif (`409`); untuk aset *soft-deleted*, PostgreSQL `ON DELETE SET NULL` mengosongkan `ruanganId` secara aman.
3. **`Peminjaman` ↔ `Barang` & `User` (Sesuai):**
   - `POST /api/peminjaman` (`app/api/peminjaman/route.ts:92-137`) mengklaim `Barang` secara atomik (`updateMany` bersyarat `status: "TERSEDIA", deletedAt: null`), membuat `Peminjaman` dengan `barangId` dan `userId: session.id` (wajib), serta menulis `LogAktivitas` dalam satu `$transaction`.
   - `POST /api/peminjaman/[id]/kembali` (`app/api/peminjaman/[id]/kembali/route.ts:19-68`) mengklaim `Peminjaman` (`status: "AKTIF"`) dan mengembalikan status `Barang` hanya bila `deletedAt === null`.
   - `DELETE /api/barang/[id]/hard-delete` (`app/api/barang/[id]/hard-delete/route.ts:22-30,44`) dan `GET /api/cron/purge-expired` (`app/api/cron/purge-expired/route.ts:32-43`) memeriksa `peminjaman.count({ where: { barangId } })` sebelum `barang.delete`, selaras dengan `ON DELETE RESTRICT` pada `peminjaman_barangId_fkey`.
4. **`Pengeluaran` ↔ `KelompokPembelian` & Dual-Path `Barang.pengeluaranId` (Sesuai secara FK, ditemukan perilaku *dual-path* yang perlu dijelaskan di laporan):**
   - Saat `POST /api/pengeluaran` (`app/api/pengeluaran/route.ts:102-119,154,178-183`) dan `PUT /api/pengeluaran/[id]` (`app/api/pengeluaran/[id]/route.ts:107-127,161-176`), ketika `barangIds` dipilih, aplikasi memperbarui **dua jalur FK sekaligus**:
     - Jalur langsung `Barang.pengeluaranId` via `barang: { connect / set }`.
     - Jalur grup `Barang.kelompokPembelianId` via `prisma.barang.updateMany(...)`.
   - Sebaliknya, pada alur baca invoice aset (`GET /api/barang/[id]/invoice`, `app/api/barang/[id]/invoice/route.ts:34-65`) dan pencarian kandidat (`GET /api/pengeluaran/candidates`, `app/api/pengeluaran/candidates/route.ts:19-36`), aplikasi menggunakan `kelompokPembelianId` (dengan fallback `kodePembelian`), dan **tidak** membaca `barang.pengeluaran` (`pengeluaranId`). Sementara `GET /api/pengeluaran/[id]` (`app/api/pengeluaran/[id]/route.ts:33-34`) menyertakan keduanya (`kelompokPembelian: true` dan `barang: true`).
   - Implikasi desain: Jika 1 aset ditautkan ke lebih dari 1 `Pengeluaran` dalam kelompok pembelian yang sama (misalnya SPB dan Kwitansi), `Barang.pengeluaranId` hanya dapat menyimpan **1** ID pengeluaran terakhir (karena 1:N, bukan tabel M:N), sedangkan keterhubungan banyak-ke-banyak yang sebenarnya ditopang oleh `KelompokPembelian`.
5. **`LampiranPengeluaran` ↔ `Pengeluaran` (Sesuai):**
   - Upload pada `POST /api/pengeluaran` (`app/api/pengeluaran/route.ts:155-170`), `PUT /api/pengeluaran/[id]` (`app/api/pengeluaran/[id]/route.ts:145-160`), dan `POST /api/pengeluaran/[id]/nota` (`app/api/pengeluaran/[id]/nota/route.ts:87-99`) selalu menautkan lampiran ke `pengeluaranId` wajib.
   - Seluruh jalur baca (`GET /api/pengeluaran`, `GET /api/pengeluaran/[id]`, `GET /api/barang/[id]/invoice`, `GET /api/lampiran/[id]`) memfilter `status = "ACTIVE"` via `lampiranActiveInclude` dan memverifikasi keberadaan relasi `pengeluaran`.
   - Penghapusan pengeluaran induk (`deletePengeluaranWithAttachments` di `lib/lampiran-service.ts:854-942`) memastikan seluruh file fisik di storage dihapus terlebih dahulu sebelum `tx.pengeluaran.delete` memicu `ON DELETE CASCADE` pada baris `lampiran_pengeluaran`.
6. **`LampiranPengeluaran` ↔ `User` (Sesuai, dengan catatan pembedaan `uploadedById` vs `deleteRequestedById`):**
   - `uploadedById` diisi `session.id` pada seluruh jalur upload (`app/api/pengeluaran/route.ts:166`, `app/api/pengeluaran/[id]/route.ts:156`, `app/api/pengeluaran/[id]/nota/route.ts:96`), bersifat opsional (`ON DELETE SET NULL`), dan tidak diekspos dalam `lampiranPublicSelect`.
   - `deleteRequestedById` ditulis di `lib/lampiran-service.ts:499,891` sebagai kolom audit teks non-FK.
   - Penghapusan user pada `DELETE /api/users/[id]` (`app/api/users/[id]/route.ts:47-55`) akan menyetel `uploadedById = NULL` bila tidak terhalang `ON DELETE RESTRICT` dari `peminjaman`, `pengeluaran`, atau `log_aktivitas` (catatan kecil: pesan error baris 52 hanya menyebut peminjaman/pengeluaran, belum menyebut `log_aktivitas`).
7. **`LogAktivitas` ↔ `User` (Sesuai):**
   - `GET /api/log` (`app/api/log/route.ts:18-31`) melakukan filter berdasarkan relasi `user.role` dan `include: { user: { select: { name, email, role } } }`, sesuai dengan FK wajib `LogAktivitas.userId → User.id`.
   - Seluruh operasi `logAktivitas.create` di aplikasi mengisi `userId: session.id`, `entitas`, dan `entitasId` (polimorfik non-FK).

---

## 6. Temuan ERD

Perbandingan dilakukan terhadap seluruh dokumen yang memuat ERD atau deskripsi struktur basis data dalam repositori:
- `docs/Alur_Sistem.md` (Bagian 10, baris 501–597 — Mermaid `erDiagram`)
- `docs/Laporan_Kerja.md` (Bagian 4, baris 102–237 — Mermaid `erDiagram`)
- `docs/Laporan_Tugas_Talenta_Unggul.md` (Bagian 3.6.2, baris 183–190; baris 129, 141, 239)
- `docs/Panduan_Penulisan_dan_Dokumentasi_TTU1.md` (baris 61, 76 — mencatat diagram ERD belum disisipkan ke naskah TTU)

### Critical

1. **Entitas `LampiranPengeluaran` dan 2 relasi FK-nya tidak tercakup sama sekali di seluruh ERD & naskah laporan.**
   - `docs/Alur_Sistem.md:504-587`, `docs/Laporan_Kerja.md:104-228`, dan `docs/Laporan_Tugas_Talenta_Unggul.md:129,185,239` masih menyatakan hanya ada **8 model** dan lampiran disimpan di `Pengeluaran.notaUrls` (Base64).
   - Hilang: entitas `LAMPIRAN_PENGELUARAN`, FK `pengeluaranId` (`ON DELETE CASCADE`), FK `uploadedById` (`ON DELETE SET NULL`), serta atribut kunci (`storageDriver`, `storageKey UK`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`).
2. **Kesalahan kardinalitas (Mandatory `||` menggantikan Optional `|o`) pada 3 relasi FK nullable di KEDUA diagram ERD.**
   - `docs/Alur_Sistem.md:582,584,585` dan `docs/Laporan_Kerja.md:125,127,128` menuliskan:
     - `RUANGAN ||--o{ BARANG` → **Salah**; `Barang.ruanganId` nullable (`ON DELETE SET NULL`), seharusnya **`RUANGAN |o--o{ BARANG`** (`0..1` ke `0..N`).
     - `KELOMPOK_PEMBELIAN ||--o{ BARANG` → **Salah**; `Barang.kelompokPembelianId` nullable (`ON DELETE SET NULL`), seharusnya **`KELOMPOK_PEMBELIAN |o--o{ BARANG`** (`0..1` ke `0..N`).
     - `KELOMPOK_PEMBELIAN ||--o{ PENGELUARAN` → **Salah**; `Pengeluaran.kelompokPembelianId` nullable (`ON DELETE SET NULL`), seharusnya **`KELOMPOK_PEMBELIAN |o--o{ PENGELUARAN`** (`0..1` ke `0..N`).
3. **Diagram ERD belum tersedia di naskah akademik TTU (`Laporan_Tugas_Talenta_Unggul.md`).**
   - `docs/Panduan_Penulisan_dan_Dokumentasi_TTU1.md:76` dan `docs/Laporan_Tugas_Talenta_Unggul.md:183-190` mengonfirmasi bahwa Bagian 3.6.2 baru berupa uraian teks (8 model) dan belum memiliki gambar diagram ERD.

### High

4. **Kesalahan nilai enum langsung pada diagram ERD `docs/Alur_Sistem.md`.**
   - Baris `562`: `JenisPengeluaran jenis "SPB atau KWITANSI atau NOTA"` → **Salah total**; nilai aktual `JenisPengeluaran` adalah `PEMBELIAN_ASET | MAINTENANCE | LAINNYA`, sedangkan `SPB/KWITANSI/NOTA` adalah nilai teks bebas pada kolom `jenisBukti` (`prisma/schema.prisma:41-45,165-167`).
   - Baris `554`: `StatusPeminjaman status "DIPINJAM atau DIKEMBALIKAN"` → **Salah**; nilai aktual adalah `AKTIF | SELESAI` (`prisma/schema.prisma:36-39`).
   - Baris `539`: `StatusBarang status "TERSEDIA atau DIPINJAM"` → **Tidak lengkap**; menghilangkan nilai `MAINTENANCE` (`prisma/schema.prisma:30-34`).
5. **Blok definisi entitas `KATEGORI` hilang pada ERD `docs/Laporan_Kerja.md`, dan jumlah enum salah.**
   - `docs/Laporan_Kerja.md:124` menuliskan relasi `KATEGORI ||--o{ BARANG`, tetapi baris `131-228` **tidak mendefinisikan blok entitas `KATEGORI { ... }`** sama sekali.
   - `docs/Laporan_Kerja.md:104` dan baris `537` menyebut `"8 model utama dan 6 enum"`, padahal `prisma/schema.prisma` memiliki **9 model dan 7 enum**.
6. **Schema drift `Role.SUPERADMIN` antara migrasi/PostgreSQL dan `prisma/schema.prisma`.**
   - Migrasi `20261002072806_add_superadmin_role` menambah `'SUPERADMIN'` di PostgreSQL, sementara `prisma/schema.prisma:12-16` dan seluruh dokumentasi hanya mendefinisikan 3 role (`ADMIN`, `TEKNISI`, `UNIVERSITAS`).

### Medium

7. **Field keamanan/operasional penting tidak tercantum di ERD lama.**
   - `User.sessionVersion` (`20261019070000_add_session_version`) hilang di `docs/Alur_Sistem.md:505-512` dan `docs/Laporan_Kerja.md:131-141`.
   - `Kategori.nama` tidak ditandai `UK` di `docs/Alur_Sistem.md:516` (padahal `@unique`).
   - `Peminjaman.ruanganTujuan` & `tanggalPinjam`, `Pengeluaran.tanggal`, `jenisBukti`, `nomorBukti`, `pembelianKe`, serta `LogAktivitas.entitasId` hilang dari ERD ringkas `docs/Alur_Sistem.md:547-576`.
8. **Narasi relasi yang menyesatkan/ambigu di dokumen pendukung.**
   - `docs/Alur_Sistem.md:593`: *"satu aset bisa punya satu bukti cashflow, satu cashflow bisa tanpa aset"* — tidak menyebutkan bahwa satu `Pengeluaran` dapat terhubung ke **banyak** `Barang` (`0..N`).
   - `walkthrough.md:24`: menyebut relasi `Barang` dan `Pengeluaran` sebagai *"tabel M:N"* padahal di PostgreSQL tidak ada tabel pivot M:N (relasi langsung adalah `Barang.pengeluaranId` 1:N, sementara pengelompokan banyak-ke-banyak melalui entitas `KelompokPembelian`).

### Low

9. **Belum ada indeks sekunder eksplisit pada 9 kolom FK di tabel non-lampiran** (`barang`, `peminjaman`, `pengeluaran`, `log_aktivitas`), meskipun tabel kecil saat ini belum terdampak performa.
10. **Artefak file kosong `prisma/migrations/sync.sql`** (0 byte) di folder migrasi.
11. **Ketidaklengkapan pesan error/guard hapus pada 2 endpoint minor:** `DELETE /api/kategori/[id]` belum memeriksa barang *soft-deleted* sebelum `delete` (`ON DELETE RESTRICT`), dan pesan error `DELETE /api/users/[id]` belum mencantumkan `log_aktivitas` di antara penyebab blokir `ON DELETE RESTRICT`.

---

## 7. Rekomendasi Diagram ERD untuk Laporan Akademik TTU

Untuk pembaruan ERD pada Bab III (Bagian 3.6.2) laporan akademik TTU — setelah audit ini disetujui — direkomendasikan struktur diagram berikut:

### A. Cakupan Entitas (9 Entitas Lengkap)
Tampilkan seluruh **9 model** yang memang ada di `prisma/schema.prisma`, karena setiap model memiliki peran fungsional nyata dalam pembahasan laporan (inventaris, lokasi, klasifikasi, peminjaman, pengeluaran, kelompok pembelian, penyimpanan lampiran eksternal, pengguna/RBAC, dan audit trail):
1. `USER`
2. `KATEGORI`
3. `RUANGAN`
4. `BARANG`
5. `PEMINJAMAN`
6. `PENGELUARAN`
7. `KELOMPOK_PEMBELIAN`
8. `LAMPIRAN_PENGELUARAN`
9. `LOG_AKTIVITAS`

*(Catatan: Untuk keterbacaan visual pada halaman A4 laporan akademik, atribut yang ditampilkan di setiap kotak entitas cukup PK, FK, UK, dan atribut domain kunci — mis. pada `LAMPIRAN_PENGELUARAN` tampilkan `id PK`, `pengeluaranId FK`, `uploadedById FK`, `storageDriver`, `storageKey UK`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `status`, `deleteAttempts`, `createdAt`, sedangkan atribut audit hapus detail seperti `deleteRequestedAt`, `deleteRequestedById`, `deleteError` dijelaskan di tabel kamus data/narasi dengan catatan eksplisit bahwa `deleteRequestedById` bukan FK.)*

### B. 11 Garis Relasi & Notasi Crow's Foot yang Benar

| No | Relasi (Notasi Crow's Foot / Mermaid) | Makna Kardinalitas | Perilaku `OnDelete` |
| :-: | --- | --- | --- |
| 1 | `KATEGORI \|\|--o{ BARANG` | 1 Kategori (wajib) ↔ 0..N Barang | `RESTRICT` |
| 2 | `RUANGAN \|o--o{ BARANG` | 0..1 Ruangan (opsional) ↔ 0..N Barang | `SET NULL` |
| 3 | `PENGELUARAN \|o--o{ BARANG` | 0..1 Pengeluaran langsung (opsional) ↔ 0..N Barang | `SET NULL` |
| 4 | `KELOMPOK_PEMBELIAN \|o--o{ BARANG` | 0..1 KelompokPembelian (opsional) ↔ 0..N Barang | `SET NULL` |
| 5 | `BARANG \|\|--o{ PEMINJAMAN` | 1 Barang (wajib) ↔ 0..N Peminjaman | `RESTRICT` |
| 6 | `USER \|\|--o{ PEMINJAMAN` | 1 User pencatat (wajib) ↔ 0..N Peminjaman | `RESTRICT` |
| 7 | `USER \|\|--o{ PENGELUARAN` | 1 User penginput (wajib) ↔ 0..N Pengeluaran | `RESTRICT` |
| 8 | `KELOMPOK_PEMBELIAN \|o--o{ PENGELUARAN` | 0..1 KelompokPembelian (opsional) ↔ 0..N Pengeluaran | `SET NULL` |
| 9 | `USER \|\|--o{ LOG_AKTIVITAS` | 1 User pelaku (wajib) ↔ 0..N LogAktivitas | `RESTRICT` |
| 10 | `PENGELUARAN \|\|--o{ LAMPIRAN_PENGELUARAN` | 1 Pengeluaran (wajib) ↔ 0..N LampiranPengeluaran | `CASCADE` |
| 11 | `USER \|o--o{ LAMPIRAN_PENGELUARAN` | 0..1 User pengunggah (opsional) ↔ 0..N LampiranPengeluaran | `SET NULL` |

### C. Catatan Wajib di Bawah Diagram ERD pada Naskah TTU
1. Jelaskan bahwa `LogAktivitas.entitas` + `entitasId` bersifat **polimorfik tanpa Foreign Key** (sehingga tidak ditarik garis relasi ke `BARANG`/`PEMINJAMAN`/`PENGELUARAN`/`RUANGAN`/`KATEGORI`).
2. Jelaskan bahwa `Peminjaman.namaPeminjam` dan `ruanganTujuan` adalah atribut teks transaksi (peminjam tidak wajib memiliki akun `User`, dan ruangan tujuan tidak mengunci relasi ke `Ruangan`).
3. Jelaskan bahwa `LampiranPengeluaran.deleteRequestedById` adalah teks audit non-FK, dan kolom `Pengeluaran.notaUrls` dipertahankan sementara selama masa transisi sebelum migrasi backfill Tahap 3.
4. Jelaskan perbedaan jalur langsung `Barang.pengeluaranId` (1:N opsional) dengan pengelompokan periode `KelompokPembelian` (yang menampung banyak `Barang` dan banyak `Pengeluaran`).

---

## 8. Kesimpulan

**Keputusan Audit: Belum sesuai.**

Alasan keputusan:
1. Diagram ERD yang ada pada dokumentasi (`docs/Alur_Sistem.md` dan `docs/Laporan_Kerja.md`) serta uraian basis data pada naskah akademik (`docs/Laporan_Tugas_Talenta_Unggul.md`) **belum mencakup** model baru `LampiranPengeluaran` dan 2 relasi FK-nya.
2. Terdapat **3 kesalahan kardinalitas** (*mandatory* `||--o{` menggantikan *optional* `|o--o{`) pada kedua diagram ERD yang ada, kesalahan nilai enum (`JenisPengeluaran`, `StatusPeminjaman`, `StatusBarang`) pada `docs/Alur_Sistem.md`, serta ketiadaan blok entitas `KATEGORI` dan kesalahan jumlah enum pada `docs/Laporan_Kerja.md`.
3. Naskah `docs/Laporan_Tugas_Talenta_Unggul.md` Bagian 3.6.2 belum memuat diagram ERD dan masih menyebut 8 model serta penyimpanan lampiran Base64.
4. Pada lapisan skema vs migrasi/database lokal, seluruh 9 tabel dan 11 FK sudah sinkron, namun masih terdapat 1 *schema drift* pada enum `Role` (`SUPERADMIN` ada di migrasi/PostgreSQL, tidak ada di `prisma/schema.prisma`) yang perlu diputuskan penanganannya secara terpisah.

---

## 9. Bukti Audit

| Kategori Temuan | Lokasi Berkas / Sumber | Model / Constraint / Baris Terkait |
| --- | --- | --- |
| Definisi 9 model, 7 enum, & 11 relasi | `prisma/schema.prisma` | Enum: L12–45, L188–193; `User` L47–65; `Kategori` L67–76; `Ruangan` L78–88; `Barang` L90–132; `Peminjaman` L134–155; `Pengeluaran` L157–186; `LogAktivitas` L195–206; `KelompokPembelian` L208–220; `LampiranPengeluaran` L222–246 |
| FK `barang_ruanganId_fkey` (`SET NULL`) | `prisma/migrations/20260612013707_init/migration.sql` | L70, L109 (`barang_ruanganId_fkey`) |
| Restrukturisasi tabel & 6 FK utama | `prisma/migrations/20260729120000_sync_schema_tahap3/migration.sql` | L11–19 (`Role`), L73–135 (create tables), L144–159 (6 `ADD CONSTRAINT ... FOREIGN KEY`), L141 (`barang_label_key`) |
| Tabel & 2 FK `KelompokPembelian` (`SET NULL`) | `prisma/migrations/20260730120000_add_kelompok_pembelian/migration.sql` | L2–14, L36 (`barang_kelompokPembelianId_fkey`), L44 (`pengeluaran_kelompokPembelianId_fkey`) |
| Penghapusan `UNIQUE(barang.label)` | `prisma/migrations/20260730164231_remove_label_unique/migration.sql` | L2 (`DROP INDEX "barang_label_key"`) |
| Schema drift `Role.SUPERADMIN` | `prisma/migrations/20261002072806_add_superadmin_role/migration.sql` vs `prisma/schema.prisma` | Migrasi L2 (`ALTER TYPE "Role" ADD VALUE 'SUPERADMIN'`); Schema L12–16 (`ADMIN`, `TEKNISI`, `UNIVERSITAS`); PG `pg_enum` (`{ADMIN,TEKNISI,UNIVERSITAS,SUPERADMIN}`) |
| Penambahan `User.sessionVersion` | `prisma/migrations/20261019070000_add_session_version/migration.sql` | L1 (`ADD COLUMN "sessionVersion"`) |
| Model & 2 FK `LampiranPengeluaran` | `prisma/migrations/20261202073500_add_lampiran_pengeluaran/migration.sql` | L2–27 (`lampiran_pengeluaran_pengeluaranId_fkey` `CASCADE`, `lampiran_pengeluaran_uploadedById_fkey` `SET NULL`, `UNIQUE(storageKey)`, `INDEX(pengeluaranId)`) |
| Field status hapus lampiran & non-FK `deleteRequestedById` | `prisma/migrations/20261202090000_add_lampiran_delete_status/migration.sql` | L2–13 (`status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`, 2 index) |
| Artefak migrasi kosong | `prisma/migrations/sync.sql` | 0 byte |
| Katalog PostgreSQL lokal (*read-only*) | `localhost:5432/fti_uksw_db` (`pg_constraint`, `pg_index`, `pg_enum`, `information_schema.columns`) | 9 tabel domain + `_prisma_migrations`, 11 FK (`contype='f'`), 7 enum, 17 index total |
| Implementasi `Barang` ↔ `Kategori` & `Ruangan` | `app/api/barang/route.ts`, `app/api/barang/[id]/route.ts`, `app/api/barang/import/route.ts`, `app/api/kategori/[id]/route.ts`, `app/api/ruangan/[id]/route.ts` | `barang/route.ts` L40–42, L186–191; `barang/[id]/route.ts` L44–52; `barang/import/route.ts` L52–84; `kategori/[id]/route.ts` L40–48; `ruangan/[id]/route.ts` L43–51 |
| Implementasi `Peminjaman` ↔ `Barang` & `User` | `app/api/peminjaman/route.ts`, `app/api/peminjaman/[id]/kembali/route.ts`, `app/api/barang/[id]/hard-delete/route.ts`, `app/api/cron/purge-expired/route.ts` | `peminjaman/route.ts` L92–137; `kembali/route.ts` L19–68; `hard-delete/route.ts` L22–30, L44; `purge-expired/route.ts` L32–43 |
| Implementasi dual-path `Pengeluaran` ↔ `Barang` & `KelompokPembelian` | `app/api/pengeluaran/route.ts`, `app/api/pengeluaran/[id]/route.ts`, `app/api/barang/[id]/invoice/route.ts`, `app/api/pengeluaran/candidates/route.ts`, `app/api/barang/route.ts` | `pengeluaran/route.ts` L102–119, L154, L178–183; `pengeluaran/[id]/route.ts` L33–34, L161–176; `invoice/route.ts` L34–65; `candidates/route.ts` L19–36; `barang/route.ts` L131 |
| Implementasi `LampiranPengeluaran` ↔ `Pengeluaran` & `User` | `lib/lampiran-service.ts`, `app/api/lampiran/[id]/route.ts`, `app/api/pengeluaran/[id]/nota/route.ts`, `app/api/users/[id]/route.ts` | `lampiran-service.ts` L64–78, L499, L854–942; `lampiran/[id]/route.ts` L30–43; `nota/route.ts` L87–99; `users/[id]/route.ts` L47–55 |
| Implementasi `LogAktivitas` ↔ `User` | `app/api/log/route.ts` | L18–31 (`where: { user: { role: "TEKNISI" } }`, `include: { user }`) |
| Temuan ERD `Alur_Sistem.md` | `docs/Alur_Sistem.md` | L501–597 (8 entitas; L539, L554, L562 enum salah; L582, L584, L585 kardinalitas salah; L516 hilang `UK`; L593 narasi kurang tepat) |
| Temuan ERD `Laporan_Kerja.md` | `docs/Laporan_Kerja.md` | L102–237 (L104 & L537 klaim 8 model & 6 enum; L125, L127, L128 kardinalitas salah; L131–228 blok `KATEGORI` hilang; L131–141 hilang `sessionVersion`) |
| Temuan naskah akademik TTU | `docs/Laporan_Tugas_Talenta_Unggul.md`, `docs/Panduan_Penulisan_dan_Dokumentasi_TTU1.md` | `Laporan_Tugas_Talenta_Unggul.md` L129, L141, L183–190, L239; `Panduan_Penulisan_dan_Dokumentasi_TTU1.md` L61, L76 |
| Narasi keliru "tabel M:N" | `walkthrough.md` | L24 |
