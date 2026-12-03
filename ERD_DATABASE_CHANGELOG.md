# Changelog Perbaikan ERD Database — SARPRAS FTI UKSW

**Tanggal:** 2026-12-02  
**Acuan Audit:** [ERD_DATABASE_AUDIT_REPORT.md](file:///d:/ProjectTTU/fti-uksw/ERD_DATABASE_AUDIT_REPORT.md)  
**Dokumen Baru:** [ERD_DATABASE_UPDATED.md](file:///d:/ProjectTTU/fti-uksw/ERD_DATABASE_UPDATED.md) & [ERD_DATABASE_UPDATED.mmd](file:///d:/ProjectTTU/fti-uksw/ERD_DATABASE_UPDATED.mmd)  
**Dokumen Lama yang Dibandingkan (Tidak Ditimpa):**
- `docs/Alur_Sistem.md` (Bagian 10, baris 501–597)
- `docs/Laporan_Kerja.md` (Bagian 4, baris 102–237)
- `docs/Laporan_Tugas_Talenta_Unggul.md` (Bagian 3.6.2, baris 183–190; baris 129, 141, 239)

---

## 1. Penambahan Entitas & Relasi Baru

| Item | Kondisi ERD Lama | Kondisi ERD Baru (`ERD_DATABASE_UPDATED.md`) | Sumber Bukti |
| --- | --- | --- | --- |
| Entitas `LAMPIRAN_PENGELUARAN` | Tidak ada (seluruh dokumentasi masih 8 entitas) | Ditambahkan sebagai entitas ke-9 dengan 15 atribut lengkap: `id PK`, `pengeluaranId FK`, `uploadedById FK`, `storageDriver`, `storageKey UK`, `originalName`, `mimeType`, `sizeBytes`, `sha256`, `status`, `deleteRequestedAt`, `deleteRequestedById`, `deleteError`, `deleteAttempts`, `createdAt` | `prisma/schema.prisma:222-246`, migrasi `20261202073500` & `20261202090000` |
| Relasi `PENGELUARAN` → `LAMPIRAN_PENGELUARAN` | Tidak ada | Ditambahkan: `PENGELUARAN \|\|--o{ LAMPIRAN_PENGELUARAN` (FK wajib `pengeluaranId`, `ON DELETE CASCADE`) | `lampiran_pengeluaran_pengeluaranId_fkey` |
| Relasi `USER` → `LAMPIRAN_PENGELUARAN` | Tidak ada | Ditambahkan: `USER \|o--o{ LAMPIRAN_PENGELUARAN` (FK opsional `uploadedById`, `ON DELETE SET NULL`) | `lampiran_pengeluaran_uploadedById_fkey` |

---

## 2. Perbaikan Kardinalitas & Perilaku `ON DELETE`

| Relasi | ERD Lama (`Alur_Sistem.md` & `Laporan_Kerja.md`) | ERD Baru (`ERD_DATABASE_UPDATED.md`) | Alasan Perbaikan |
| --- | --- | --- | --- |
| `RUANGAN` ↔ `BARANG` (`ruanganId`) | `RUANGAN \|\|--o{ BARANG` (**Mandatory** — salah) | `RUANGAN \|o--o{ BARANG` (**Optional `0..1`**, `SET NULL`) | `Barang.ruanganId` bertipe `String?` (nullable) dengan `ON DELETE SET NULL`. |
| `KELOMPOK_PEMBELIAN` ↔ `BARANG` (`kelompokPembelianId`) | `KELOMPOK_PEMBELIAN \|\|--o{ BARANG` (**Mandatory** — salah) | `KELOMPOK_PEMBELIAN \|o--o{ BARANG` (**Optional `0..1`**, `SET NULL`) | `Barang.kelompokPembelianId` bertipe `String?` (nullable) dengan `ON DELETE SET NULL`. |
| `KELOMPOK_PEMBELIAN` ↔ `PENGELUARAN` (`kelompokPembelianId`) | `KELOMPOK_PEMBELIAN \|\|--o{ PENGELUARAN` (**Mandatory** — salah) | `KELOMPOK_PEMBELIAN \|o--o{ PENGELUARAN` (**Optional `0..1`**, `SET NULL`) | `Pengeluaran.kelompokPembelianId` bertipe `String?` (nullable) dengan `ON DELETE SET NULL`. |
| Seluruh 11 relasi | Tidak menampilkan perilaku `ON DELETE` pada label relasi/matriks | Seluruh 11 relasi menampilkan `ON DELETE` eksplisit (`RESTRICT`, `SET NULL`, `CASCADE`) sesuai `pg_constraint` | Meningkatkan akurasi integritas referensial untuk laporan akademik. |

---

## 3. Perbaikan Definisi Entitas, Atribut, & Unique Key

| Entitas | Masalah pada ERD Lama | Perbaikan pada ERD Baru |
| --- | --- | --- |
| `KATEGORI` | Blok entitas `KATEGORI { ... }` **hilang total** di `docs/Laporan_Kerja.md:131-228`; `nama` tidak diberi penanda `UK` di `docs/Alur_Sistem.md:516`. | Blok `KATEGORI` lengkap (`id PK`, `nama UK`, `keterangan`, `createdAt`, `updatedAt`). |
| `USER` | Field keamanan `sessionVersion` (`20261019070000_add_session_version`) hilang di kedua ERD lama. | Ditambahkan `Int sessionVersion "default 0"` beserta atribut inti lengkap (`password`, `provider`, `createdAt`, `updatedAt`). |
| `BARANG` | `docs/Alur_Sistem.md:533-545` menyingkat banyak atribut penting dan hanya mencantumkan 2 dari 3 nilai `StatusBarang`. | Seluruh atribut utama, 4 FK dengan keterangan nullability/`ON DELETE`, `deletedAt`, dan 3 nilai `StatusBarang` ditampilkan lengkap. |
| `PEMINJAMAN` | `docs/Alur_Sistem.md:547-556` menghilangkan `ruanganTujuan` & `tanggalPinjam`. | Ditambahkan `ruanganTujuan` (ditandai `non-FK`), `tanggalPinjam`, `catatan`, serta penegasan `userId` (petugas) vs `namaPeminjam` (non-FK). |
| `PENGELUARAN` | `docs/Alur_Sistem.md:558-567` menghilangkan `tanggal`, `jenisBukti`, `nomorBukti`, `pembelianKe`, serta memakai sintaks `String[]` langsung di tipe Mermaid. | Seluruh atribut penting ditampilkan; `notaUrls` menggunakan tipe aman parser Mermaid `StringArray` dengan keterangan `"String[], transisi legacy"`. |
| `LOG_AKTIVITAS` | `docs/Alur_Sistem.md:569-576` menghilangkan `entitasId`. | Ditambahkan `String entitasId "nullable, polimorfik non-FK"` tanpa garis relasi FK ke tabel lain. |

---

## 4. Perbaikan Nilai Enum & Jumlah Enum

| Item | Kondisi ERD Lama | Kondisi ERD Baru |
| --- | --- | --- |
| Jumlah enum | `docs/Laporan_Kerja.md:104,537` menyebut **6 enum** | Diperbaiki menjadi **7 enum** sesuai `prisma/schema.prisma` |
| `JenisPengeluaran` | `docs/Alur_Sistem.md:562` salah menuliskan `"SPB atau KWITANSI atau NOTA"` | Diperbaiki menjadi `PEMBELIAN_ASET`, `MAINTENANCE`, `LAINNYA` (sementara `SPB/KWITANSI/NOTA` ditempatkan pada atribut `jenisBukti`) |
| `StatusPeminjaman` | `docs/Alur_Sistem.md:554` salah menuliskan `"DIPINJAM atau DIKEMBALIKAN"` | Diperbaiki menjadi `AKTIF`, `SELESAI` |
| `StatusBarang` | `docs/Alur_Sistem.md:539` hanya menulis `"TERSEDIA atau DIPINJAM"` | Diperbaiki menjadi `TERSEDIA`, `DIPINJAM`, `MAINTENANCE` |
| Schema drift `Role.SUPERADMIN` | Tidak dicatat | Dicatat sebagai catatan teknis terpisah; tidak disajikan sebagai role aktif aplikasi dan tidak diubah di schema/migrasi |

---

## 5. Klarifikasi Arsitektur Relasi yang Ditambahkan

1. **Pemisahan dua jalur `Pengeluaran` ↔ `Barang`:** Menjelaskan secara eksplisit perbedaan antara jalur langsung `Barang.pengeluaranId` (1:N opsional) dan jalur pengelompokan periode `KelompokPembelian` (dua 1:N opsional), meluruskan narasi lama (`docs/Alur_Sistem.md:593` & `walkthrough.md:24`).
2. **Pencegahan FK fiktif:** Menegaskan secara eksplisit bahwa `LampiranPengeluaran.deleteRequestedById`, `LogAktivitas.entitasId`, `Peminjaman.ruanganTujuan`, dan `Pengeluaran.kodePembelian` tidak memiliki FK constraint di database.

---

## 6. Status Berkas Lama & Checklist Verifikasi

### Berkas yang Sengaja Tidak Diubah pada Tahap Ini
- `docs/Alur_Sistem.md` (tetap utuh sampai ERD baru disetujui)
- `docs/Laporan_Kerja.md` (tetap utuh sampai ERD baru disetujui)
- `docs/Laporan_Tugas_Talenta_Unggul.md` & dokumen Word TTU (tidak diubah pada tahap ini)
- `prisma/schema.prisma`, `prisma/migrations/*`, database lokal/produksi, dan kode aplikasi (tidak diubah)

### Checklist Verifikasi Perubahan
- [x] 9 entitas lengkap cocok dengan `prisma/schema.prisma` dan PostgreSQL lokal.
- [x] 11 relasi FK cocok 100% (6 mandatory `\|\|--o{`, 5 optional `\|o--o{`).
- [x] 15 atribut `LampiranPengeluaran` lengkap; `deleteRequestedById` tidak dijadikan FK.
- [x] `LogAktivitas.entitasId` tidak dijadikan FK.
- [x] Seluruh `ON DELETE` (5 `RESTRICT`, 5 `SET NULL`, 1 `CASCADE`) terverifikasi.
- [x] 2 jalur relasi `Pengeluaran` ↔ `Barang` dipertahankan dan dijelaskan.
- [x] Seluruh 7 enum sesuai `prisma/schema.prisma`; *schema drift* `Role.SUPERADMIN` dicatat terpisah.
- [x] Tidak ada perubahan pada dokumen lama, schema, migrasi, kode, atau database.
