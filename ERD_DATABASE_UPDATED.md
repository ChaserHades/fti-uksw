# ERD Database Terbaru — Sistem Manajemen Aset SARPRAS FTI UKSW

**Tanggal Pembaruan:** 2026-12-02  
**Sumber Kebenaran:**
- [ERD_DATABASE_AUDIT_REPORT.md](file:///d:/ProjectTTU/fti-uksw/ERD_DATABASE_AUDIT_REPORT.md)
- [prisma/schema.prisma](file:///d:/ProjectTTU/fti-uksw/prisma/schema.prisma)
- Seluruh 10 migrasi pada `prisma/migrations/` (`20260612013707_init` s.d. `20261202090000_add_lampiran_delete_status`)
- Verifikasi katalog PostgreSQL lokal (`localhost:5432/fti_uksw_db`, *read-only*)

> **Status Dokumen:** Versi kandidat pengganti terverifikasi untuk menggantikan ERD lama pada `docs/Alur_Sistem.md` dan `docs/Laporan_Kerja.md`, serta menjadi acuan gambar ERD Bagian 3.6.2 `docs/Laporan_Tugas_Talenta_Unggul.md`. Dokumentasi lama **belum ditimpa** pada tahap ini.  
> **Sumber Mermaid Mandiri:** Tersedia pula pada [ERD_DATABASE_UPDATED.mmd](file:///d:/ProjectTTU/fti-uksw/ERD_DATABASE_UPDATED.mmd) (konsisten dengan format `.mmd` proyek pada `tests/whitebox/basis-path/`).

---

## 1. Diagram Relasi Entitas (Mermaid ERD — 9 Model, 11 Foreign Key)

```mermaid
erDiagram
    KATEGORI ||--o{ BARANG : "mengklasifikasikan (RESTRICT)"
    RUANGAN |o--o{ BARANG : "menyimpan (SET NULL)"
    PENGELUARAN |o--o{ BARANG : "terhubung langsung (SET NULL)"
    KELOMPOK_PEMBELIAN |o--o{ BARANG : "menaungi (SET NULL)"
    BARANG ||--o{ PEMINJAMAN : "dipinjam dalam (RESTRICT)"
    USER ||--o{ PEMINJAMAN : "mencatat (RESTRICT)"
    USER ||--o{ PENGELUARAN : "menginput (RESTRICT)"
    KELOMPOK_PEMBELIAN |o--o{ PENGELUARAN : "menaungi (SET NULL)"
    USER ||--o{ LOG_AKTIVITAS : "merekam (RESTRICT)"
    PENGELUARAN ||--o{ LAMPIRAN_PENGELUARAN : "memiliki lampiran (CASCADE)"
    USER |o--o{ LAMPIRAN_PENGELUARAN : "mengunggah (SET NULL)"

    USER {
        String id PK
        String name "nullable"
        String email UK
        String password "nullable, bcrypt hash"
        String provider "default credentials"
        Role role "ADMIN, TEKNISI, UNIVERSITAS"
        StatusVerifikasi statusVerifikasi "PENDING, APPROVED, REJECTED"
        Boolean mustChangePassword "default false"
        Int sessionVersion "default 0"
        DateTime createdAt
        DateTime updatedAt
    }

    KATEGORI {
        String id PK
        String nama UK
        String keterangan "nullable"
        DateTime createdAt
        DateTime updatedAt
    }

    RUANGAN {
        String id PK
        String kode UK
        String nama
        String lantai "nullable"
        DateTime createdAt
        DateTime updatedAt
    }

    BARANG {
        String id PK
        String namaBarang "nullable"
        String progdi "nullable"
        String label "nullable, non-unique"
        String labelAset "nullable"
        String sn "nullable"
        String merek "nullable"
        String model "nullable"
        String tipe "nullable"
        String vendor "nullable"
        String keterangan "nullable"
        KondisiBarang kondisi "BAIK, RUSAK_RINGAN, RUSAK_BERAT"
        StatusBarang status "TERSEDIA, DIPINJAM, MAINTENANCE"
        Int jumlah "default 1"
        DateTime tanggalDatang "nullable"
        DateTime tanggalPindah "nullable"
        Float harga "nullable"
        String sumberTahun "nullable"
        Int pembelianKe "nullable"
        Boolean hasSticker "default false"
        String qrCode "nullable"
        String foto "nullable"
        String kategoriId FK "NOT NULL, RESTRICT"
        String ruanganId FK "nullable, SET NULL"
        String pengeluaranId FK "nullable, jalur langsung, SET NULL"
        String kelompokPembelianId FK "nullable, SET NULL"
        DateTime deletedAt "nullable, soft delete"
        DateTime createdAt
        DateTime updatedAt
    }

    PEMINJAMAN {
        String id PK
        String barangId FK "NOT NULL, RESTRICT"
        String userId FK "NOT NULL, petugas pencatat, RESTRICT"
        String namaPeminjam "peminjam aktual, non-FK"
        String ruanganTujuan "free-text, non-FK"
        DateTime tanggalPinjam
        DateTime tanggalKembali "nullable"
        DateTime deadlineKembali
        StatusPeminjaman status "AKTIF, SELESAI"
        Boolean terlambat "default false"
        String catatan "nullable"
        DateTime createdAt
        DateTime updatedAt
    }

    PENGELUARAN {
        String id PK
        String judul
        String namaBarang "nullable"
        String progdi "nullable"
        String deskripsi "nullable"
        Float nominal
        DateTime tanggal
        JenisPengeluaran jenis "PEMBELIAN_ASET, MAINTENANCE, LAINNYA"
        String jenisBukti "nullable: SPB, KWITANSI, NOTA"
        String nomorBukti "nullable"
        StringArray notaUrls "String[], transisi legacy"
        String kodePembelian "nullable, non-FK"
        Int pembelianKe "nullable"
        String userId FK "NOT NULL, RESTRICT"
        String kelompokPembelianId FK "nullable, SET NULL"
        DateTime createdAt
        DateTime updatedAt
    }

    KELOMPOK_PEMBELIAN {
        String id PK
        String kode UK "MMYYYY-NNN"
        DateTime tanggal
        Int pembelianKe
        DateTime createdAt
        DateTime updatedAt
    }

    LOG_AKTIVITAS {
        String id PK
        AksiLog aksi "CREATE, UPDATE, DELETE, IMPORT"
        String entitas "default BARANG"
        String entitasId "nullable, polimorfik non-FK"
        String detail
        String userId FK "NOT NULL, RESTRICT"
        DateTime createdAt
    }

    LAMPIRAN_PENGELUARAN {
        String id PK
        String pengeluaranId FK "NOT NULL, CASCADE"
        String uploadedById FK "nullable, SET NULL"
        String storageDriver "local atau s3"
        String storageKey UK
        String originalName
        String mimeType
        Int sizeBytes
        String sha256
        String status "ACTIVE atau PENDING_DELETE"
        DateTime deleteRequestedAt "nullable"
        String deleteRequestedById "nullable, audit non-FK"
        String deleteError "nullable"
        Int deleteAttempts "default 0"
        DateTime createdAt
    }
```

---

## 2. Matriks Relasi & Integritas Referensial (11 Foreign Key)

Seluruh 11 relasi menerapkan `ON UPDATE CASCADE`. Tidak ada relasi 1:1 (tidak ada kolom FK yang bertanda `UNIQUE`) dan tidak ada tabel pivot M:N.

| No | Model Asal (`@@map`) | Foreign Key | Model Tujuan (`@@map`) | Notasi Crow's Foot | Kardinalitas Dua Sisi | Mandatory / Optional | OnDelete | Constraint PostgreSQL |
| :-: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `Barang` (`barang`) | `kategoriId` | `Kategori` (`kategori`) | `KATEGORI \|\|--o{ BARANG` | `Kategori (1)` ↔ `Barang (0..N)` | **Mandatory** (`NOT NULL`) | `RESTRICT` | `barang_kategoriId_fkey` |
| 2 | `Barang` (`barang`) | `ruanganId` | `Ruangan` (`ruangan`) | `RUANGAN \|o--o{ BARANG` | `Ruangan (0..1)` ↔ `Barang (0..N)` | **Optional** (`NULL`) | `SET NULL` | `barang_ruanganId_fkey` |
| 3 | `Barang` (`barang`) | `pengeluaranId` | `Pengeluaran` (`pengeluaran`) | `PENGELUARAN \|o--o{ BARANG` | `Pengeluaran (0..1)` ↔ `Barang (0..N)` | **Optional** (`NULL`) | `SET NULL` | `barang_pengeluaranId_fkey` |
| 4 | `Barang` (`barang`) | `kelompokPembelianId` | `KelompokPembelian` (`kelompok_pembelian`) | `KELOMPOK_PEMBELIAN \|o--o{ BARANG` | `KelompokPembelian (0..1)` ↔ `Barang (0..N)` | **Optional** (`NULL`) | `SET NULL` | `barang_kelompokPembelianId_fkey` |
| 5 | `Peminjaman` (`peminjaman`) | `barangId` | `Barang` (`barang`) | `BARANG \|\|--o{ PEMINJAMAN` | `Barang (1)` ↔ `Peminjaman (0..N)` | **Mandatory** (`NOT NULL`) | `RESTRICT` | `peminjaman_barangId_fkey` |
| 6 | `Peminjaman` (`peminjaman`) | `userId` | `User` (`users`) | `USER \|\|--o{ PEMINJAMAN` | `User (1)` ↔ `Peminjaman (0..N)` | **Mandatory** (`NOT NULL`) | `RESTRICT` | `peminjaman_userId_fkey` |
| 7 | `Pengeluaran` (`pengeluaran`) | `userId` | `User` (`users`) | `USER \|\|--o{ PENGELUARAN` | `User (1)` ↔ `Pengeluaran (0..N)` | **Mandatory** (`NOT NULL`) | `RESTRICT` | `pengeluaran_userId_fkey` |
| 8 | `Pengeluaran` (`pengeluaran`) | `kelompokPembelianId` | `KelompokPembelian` (`kelompok_pembelian`) | `KELOMPOK_PEMBELIAN \|o--o{ PENGELUARAN` | `KelompokPembelian (0..1)` ↔ `Pengeluaran (0..N)` | **Optional** (`NULL`) | `SET NULL` | `pengeluaran_kelompokPembelianId_fkey` |
| 9 | `LogAktivitas` (`log_aktivitas`) | `userId` | `User` (`users`) | `USER \|\|--o{ LOG_AKTIVITAS` | `User (1)` ↔ `LogAktivitas (0..N)` | **Mandatory** (`NOT NULL`) | `RESTRICT` | `log_aktivitas_userId_fkey` |
| 10 | `LampiranPengeluaran` (`lampiran_pengeluaran`) | `pengeluaranId` | `Pengeluaran` (`pengeluaran`) | `PENGELUARAN \|\|--o{ LAMPIRAN_PENGELUARAN` | `Pengeluaran (1)` ↔ `LampiranPengeluaran (0..N)` | **Mandatory** (`NOT NULL`) | `CASCADE` | `lampiran_pengeluaran_pengeluaranId_fkey` |
| 11 | `LampiranPengeluaran` (`lampiran_pengeluaran`) | `uploadedById` | `User` (`users`) | `USER \|o--o{ LAMPIRAN_PENGELUARAN` | `User (0..1)` ↔ `LampiranPengeluaran (0..N)` | **Optional** (`NULL`) | `SET NULL` | `lampiran_pengeluaran_uploadedById_fkey` |

---

## 3. Penjelasan Dua Jalur Relasi antara `Pengeluaran` dan `Barang`

Pada skema basis data SARPRAS FTI UKSW terdapat **dua jalur relasi terpisah** yang menghubungkan `Pengeluaran` dan `Barang`, dan keduanya sengaja dipertahankan secara eksplisit pada ERD:

1. **Jalur Langsung (`Barang.pengeluaranId` → `Pengeluaran.id`, 1:N Opsional, `ON DELETE SET NULL`):**
   - Menyimpan referensi langsung satu catatan `Pengeluaran` pada sebuah `Barang` (diperbarui melalui `barang: { connect / set }` saat pembuatan/pembaruan pengeluaran atau input manual barang).
   - Karena berbentuk kolom FK tunggal pada `Barang`, satu `Barang` hanya dapat menunjuk maksimal satu `Pengeluaran` langsung (`0..1`), sedangkan satu `Pengeluaran` dapat direferensikan banyak `Barang` (`0..N`).
2. **Jalur Pengelompokan Periode (`Barang.kelompokPembelianId` → `KelompokPembelian.id` ← `Pengeluaran.kelompokPembelianId`, dua relasi 1:N Opsional, `ON DELETE SET NULL`):**
   - `KelompokPembelian` bertindak sebagai entitas pengelompokan periode pengadaan (berkode unik `MMYYYY-NNN`).
   - Memungkinkan banyak `Barang` dan banyak `Pengeluaran` (misalnya SPB, kwitansi, dan nota terpisah dalam satu periode pembelian yang sama) saling terhubung tanpa tabel pivot M:N.
   - Jalur inilah yang dipakai oleh endpoint penelusuran bukti pembelian aset (`GET /api/barang/[id]/invoice`) dan kandidat aset (`GET /api/pengeluaran/candidates`).

---

## 4. Field Non-Foreign Key yang Tidak Digambarkan sebagai Relasi

Sesuai hasil audit, field berikut **bukan** Foreign Key di `prisma/schema.prisma` maupun PostgreSQL sehingga **tidak ditarik garis relasi** pada ERD:

- **`LampiranPengeluaran.deleteRequestedById` (`String?`):** Kolom audit teks yang mencatat ID `ADMIN` peminta penghapusan pada mekanisme *retryable deletion* (`PENDING_DELETE`); bukan FK ke `User`.
- **`LogAktivitas.entitas` & `LogAktivitas.entitasId` (`String`, `String?`):** Referensi polimorfik ke berbagai jenis entitas (`BARANG`, `PEMINJAMAN`, `PENGELUARAN`, `RUANGAN`, `KATEGORI`) tanpa constraint FK di database.
- **`Peminjaman.ruanganTujuan` (`String`):** Teks bebas lokasi tujuan penggunaan barang pinjaman; tidak berelasi FK ke `Ruangan`.
- **`Peminjaman.namaPeminjam` (`String`):** Nama peminjam aktual (mahasiswa/dosen/staf) yang tidak harus memiliki akun `User`, berbeda dari `Peminjaman.userId` (petugas pencatat).
- **`Pengeluaran.kodePembelian` (`String?`):** Nilai kode teks denormalisasi (`MMYYYY-NNN`) yang berfungsi sebagai *fallback* pencarian invoice legacy; relasi formal ke `KelompokPembelian` melalui `kelompokPembelianId`.

---

## 5. Daftar Enum Aktif (`prisma/schema.prisma` — 7 Enum)

| No | Nama Enum | Nilai sesuai `prisma/schema.prisma` | Digunakan pada Model & Field |
| :-: | --- | --- | --- |
| 1 | `Role` | `ADMIN`, `TEKNISI`, `UNIVERSITAS` | `User.role` (default `TEKNISI`) |
| 2 | `StatusVerifikasi` | `PENDING`, `APPROVED`, `REJECTED` | `User.statusVerifikasi` (default `PENDING`) |
| 3 | `KondisiBarang` | `BAIK`, `RUSAK_RINGAN`, `RUSAK_BERAT` | `Barang.kondisi` (default `BAIK`) |
| 4 | `StatusBarang` | `TERSEDIA`, `DIPINJAM`, `MAINTENANCE` | `Barang.status` (default `TERSEDIA`) |
| 5 | `StatusPeminjaman` | `AKTIF`, `SELESAI` | `Peminjaman.status` (default `AKTIF`) |
| 6 | `JenisPengeluaran` | `PEMBELIAN_ASET`, `MAINTENANCE`, `LAINNYA` | `Pengeluaran.jenis` |
| 7 | `AksiLog` | `CREATE`, `UPDATE`, `DELETE`, `IMPORT` | `LogAktivitas.aksi` |

> **Catatan Teknis Terpisah — Schema Drift `Role.SUPERADMIN`:**  
> Migrasi historis `prisma/migrations/20261002072806_add_superadmin_role/migration.sql` menambahkan nilai `'SUPERADMIN'` pada tipe enum PostgreSQL `"Role"`, sehingga pada katalog `pg_enum` database lokal terbaca `{ADMIN, TEKNISI, UNIVERSITAS, SUPERADMIN}`. Namun, `prisma/schema.prisma` (baris 12–16) dan seluruh kontrol akses aplikasi (RBAC) hanya mendefinisikan serta mengizinkan 3 peran aktif (`ADMIN`, `TEKNISI`, `UNIVERSITAS`). Sesuai batasan audit dan perbaikan ERD, `SUPERADMIN` **tidak** disajikan sebagai peran aktif aplikasi pada diagram dan tidak diubah dalam schema maupun migrasi pada tahap ini.

---

## 6. Checklist Verifikasi Akhir

- [x] **Seluruh 9 entitas tercakup:** `USER`, `KATEGORI`, `RUANGAN`, `BARANG`, `PEMINJAMAN`, `PENGELUARAN`, `KELOMPOK_PEMBELIAN`, `LOG_AKTIVITAS`, `LAMPIRAN_PENGELUARAN`.
- [x] **Seluruh 15 atribut `LampiranPengeluaran` ditampilkan:** `id`, `pengeluaranId`, `uploadedById`, `storageDriver`, `storageKey`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`, `createdAt`.
- [x] **Seluruh 11 Foreign Key cocok 100% dengan `schema.prisma`, migrasi, dan `pg_constraint` PostgreSQL lokal.**
- [x] **Mandatory vs Optional benar pada seluruh 11 relasi:** 6 FK wajib (`||--o{`: `Barang.kategoriId`, `Peminjaman.barangId`, `Peminjaman.userId`, `Pengeluaran.userId`, `LogAktivitas.userId`, `LampiranPengeluaran.pengeluaranId`) dan 5 FK opsional (`|o--o{`: `Barang.ruanganId`, `Barang.pengeluaranId`, `Barang.kelompokPembelianId`, `Pengeluaran.kelompokPembelianId`, `LampiranPengeluaran.uploadedById`).
- [x] **Seluruh perilaku `ON DELETE` benar:** 5 `RESTRICT`, 5 `SET NULL`, dan 1 `CASCADE` (`LampiranPengeluaran.pengeluaranId`).
- [x] **Tidak ada Foreign Key fiktif:** `LampiranPengeluaran.deleteRequestedById`, `LogAktivitas.entitasId`, `Peminjaman.ruanganTujuan`, dan `Pengeluaran.kodePembelian` tidak diberi label `FK` dan tidak memiliki garis relasi.
- [x] **Dua jalur relasi `Pengeluaran` ↔ `Barang` dipertahankan terpisah** (`Barang.pengeluaranId` langsung dan `KelompokPembelian` perantara) beserta penjelasan dokumentasinya.
- [x] **Tidak ada atribut atau enum yang tertukar:** `JenisPengeluaran` (`PEMBELIAN_ASET`, `MAINTENANCE`, `LAINNYA`) dipisahkan dari `jenisBukti` (`SPB`, `KWITANSI`, `NOTA`); `StatusPeminjaman` memakai `AKTIF`/`SELESAI`; `StatusBarang` mencakup `TERSEDIA`/`DIPINJAM`/`MAINTENANCE`.
- [x] **Seluruh 7 enum sesuai `prisma/schema.prisma`** dan *schema drift* `Role.SUPERADMIN` dicatat terpisah tanpa disajikan sebagai peran aktif.
- [x] **Dokumentasi lama, schema, migrasi, kode aplikasi, dan database tidak diubah.**
