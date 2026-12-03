# Basis Path Test Matrix - API Peminjaman

Test sumber: `tests/whitebox/peminjaman-route.test.ts` (27 test: GET-01..14, POST-01..13).
Jalur dan edge: lihat [BASIS_PATH_ANALYSIS.md](BASIS_PATH_ANALYSIS.md).

**Dasar bukti:** pemetaan jalur ke test dibuat dengan membaca kode test dan kode route (pemetaan statis). Bukti eksekusi: `bunx vitest run --reporter=verbose` pada 2026-11-25 10:01 menghasilkan **27 lulus dari 27**; eksekusi `--coverage` sebelumnya melaporkan 100% statement, branch, function, dan line untuk `route.ts`. Belum ada jejak (trace) per jalur dari eksekusi; pemetaan di bawah belum dibuktikan per test dengan instrumentasi.

Legenda status: **Teruji** = ada test yang menempuh jalur dan memeriksa hasilnya. **Tidak layak** = jalur mustahil secara logika kode. **Risiko** = di luar graf, belum ada test.

## 1. GET: jalur independen vs test

| Jalur | Skenario | Test pemeriksa | Bukti pada test | Status |
|---|---|---|---|---|
| G-P1 | Default, tanpa filter, 200 | GET-03 (utama); juga GET-10, GET-11, GET-12 | GET-03: status 200, `data=[]`, `nextCursor=null`, `totalCount=0`, `findMany` dan `count` dipanggil sekali | Teruji |
| G-P2 | Autentikasi gagal | GET-01 | status 401, `findMany` tidak dipanggil | Teruji |
| G-P3 | Query tidak valid | GET-02 (`status=INVALID`), GET-14 (`limit=abc`) | status 400, `findMany` (dan `count` pada GET-14) tidak dipanggil | Teruji |
| G-P4 | Filter `userId` | GET-04 | `where.userId === "user-1"` | Teruji |
| G-P5 | `status=TERLAMBAT` | GET-06; juga GET-13 | `lateLoanFilter` dipanggil sekali, `where.AND` terdefinisi; GET-13 menegaskan `AND` dan `OR` hidup bersama | Teruji |
| G-P6 | `status=AKTIF` / `SELESAI` | GET-05 | `where.status` sama dengan status untuk kedua nilai | Teruji |
| G-P7 | `search` | GET-07; juga GET-13 | `where.OR` berisi 3 kondisi dengan nilai `laptop` | Teruji |
| G-P8 | Data melebihi `limit` | GET-09 | 2 baris dengan `limit=1`: `data` panjang 1, `nextCursor = "loan-1"` | Teruji |

**GET: 8 dari 8 jalur independen memiliki test dan lulus.**

### Pemeriksaan batas dan perulangan (GET)

| Aspek | Test | Catatan |
|---|---|---|
| `>` pada D7 (batas) | GET-12 (jumlah sama dengan limit, `nextCursor=null`) dan GET-09 (lebih satu) | Pasangan batas lengkap |
| `map` 0 elemen | GET-03 | - |
| `map` 1 elemen | GET-09 (setelah `pop`), GET-10 | - |
| `map` banyak elemen | GET-11 (3 elemen) | - |
| `cursor` dan `skip` | GET-08 (`cursor={id}`, `skip=1`) | Cabang tanpa cursor lewat GET-03, tetapi `skip=0` tidak ditegaskan |

## 2. POST: jalur independen vs test

| Jalur | Skenario | Test pemeriksa | Bukti pada test | Status |
|---|---|---|---|---|
| P-P1 | Berhasil, 201 | POST-05 (utama); juga POST-09, 10, 11, 12, 13 | POST-05: 201, `updateMany`, `create`, `logAktivitas.create` masing-masing sekali, `body.id = "loan-1"` | Teruji |
| P-P2 | Autentikasi gagal | POST-01 | 401, `$transaction` tidak dipanggil | Teruji |
| P-P3 | Role UNIVERSITAS | POST-02 | 403, `$transaction` tidak dipanggil | Teruji |
| P-P4 | Body bukan JSON | POST-03 | 400, `$transaction` tidak dipanggil | Teruji |
| P-P5 | Schema tidak valid | POST-04 | 400 (body `{}`), `$transaction` tidak dipanggil | Teruji |
| P-P6 | Klaim gagal, barang tidak ada/dihapus | POST-06 (`null`), POST-07 (`deletedAt` terisi) | 400, `findUnique` sekali, `create` tidak dipanggil | Teruji |
| P-P7 | Klaim gagal, barang tidak tersedia | POST-08 | 409, `findUnique` sekali, `create` tidak dipanggil | Teruji |
| P-P8 | Sukses lalu `"error" in result` true | - | - | **Tidak layak** |

**POST: 7 dari 7 jalur layak memiliki test dan lulus. Jalur ke-8 (P-P8) tidak layak sehingga tidak diuji; V(G) = 8 tetapi jalur layak = 7.**

## 3. Pemeriksaan kondisi majemuk dan ekspresi pendek

| Ekspresi | Kombinasi | Test | Status |
|---|---|---|---|
| D2 POST `role !== ADMIN && role !== TEKNISI` | ADMIN (kondisi 1 salah) | POST-05 dst. | Teruji |
| | TEKNISI (1 benar, 2 salah) | POST-13 | Teruji |
| | UNIVERSITAS (keduanya benar) | POST-02 | Teruji |
| D6 POST `!barang \|\| barang.deletedAt !== null` | `!barang` benar | POST-06 | Teruji |
| | `!barang` salah, `deletedAt` terisi | POST-07 | Teruji |
| | keduanya salah | POST-08 | Teruji |
| `catatan ?? null` | `catatan` ada | POST-05 | Teruji |
| | `catatan` tidak ada | POST-09 (`createData.catatan` null) | Teruji |
| `label \|\| labelAset \|\| merek \|\| "barang"` | label | POST-05 (log tidak ditegaskan) | Dieksekusi, tanpa assertion |
| | labelAset | POST-10 | Teruji |
| | merek | POST-11 | Teruji |
| | `"barang"` | POST-12 | Teruji |
| D5 GET `AKTIF \|\| SELESAI` | AKTIF | GET-05 | Teruji |
| | SELESAI | GET-05 | Teruji |
| | kosong (keduanya salah) | GET-03 | Dieksekusi, tanpa assertion pada `where.status` |
| `status \|\| ""`, `limit \|\| "50"` | nilai ada / tidak ada | GET-05, GET-09 / GET-03 | Teruji |
| `cursor ? 1 : 0` dan `cursor ? {...} : undefined` | cursor ada | GET-08 | Teruji |
| | cursor tidak ada | GET-03 | Dieksekusi, tanpa assertion pada `skip` atau `cursor` |

## 4. Peta balik: 27 test ke jalur

| Test | Jalur | Test | Jalur |
|---|---|---|---|
| GET-01 | G-P2 | POST-01 | P-P2 |
| GET-02 | G-P3 | POST-02 | P-P3 |
| GET-03 | G-P1 | POST-03 | P-P4 |
| GET-04 | G-P4 | POST-04 | P-P5 |
| GET-05 | G-P6 | POST-05 | P-P1 |
| GET-06 | G-P5 | POST-06 | P-P6 |
| GET-07 | G-P7 | POST-07 | P-P6 |
| GET-08 | G-P1 + cabang cursor | POST-08 | P-P7 |
| GET-09 | G-P8 | POST-09 | P-P1 + `??` |
| GET-10 | G-P1 | POST-10 | P-P1 + `\|\|` labelAset |
| GET-11 | G-P1 (map banyak elemen) | POST-11 | P-P1 + `\|\|` merek |
| GET-12 | G-P1 (batas limit) | POST-12 | P-P1 + `\|\|` "barang" |
| GET-13 | G-P5 dan G-P7 gabungan | POST-13 | P-P1 + role TEKNISI |
| GET-14 | G-P3 | | |

Seluruh 27 test terpetakan ke minimal satu jalur; tidak ada test yatim.

## 5. Jalur dan skenario tanpa test

| Item | Jenis | Dampak | Usulan (menunggu persetujuan) |
|---|---|---|---|
| P-P8 | Jalur tidak layak | Tidak ada | Catat sebagai infeasible; tidak perlu test |
| Exception `prisma.$transaction` (POST) | Risiko, di luar graf | Tanpa handler: tidak ada respons JSON terstruktur | Putuskan: dicatat sebagai temuan, atau tambah test (dan mungkin handler, di luar tahap analisis) |
| Exception `Promise.all` / `checkApiAuth` (GET) | Risiko, di luar graf | Sama seperti di atas | Sama |
| Nilai `terlambat` dari `isLoanLate` asli | Di luar unit (di-mock) | Respons GET belum diverifikasi dengan helper nyata | Analisis `helpers/peminjaman.ts` sebagai unit terpisah |
| ~~Assertion lemah (label di POST-05, `skip`/`cursor` di GET-03, `where.status` kosong)~~ | Kualitas assertion | **Diperbaiki 2026-11-25**: GET-03, GET-08 sampai GET-13, dan POST-05 kini memeriksa argumen `findMany`/`count`, `skip`, `cursor`, isi respons, serta data `logAktivitas.create`. Kolom "Bukti pada test" di bagian 1-3 sebelum tanggal ini dapat lebih lemah daripada kondisi sekarang. | - |

## 6. Kesimpulan sementara

| Handler | Jalur basis | Layak | Teruji | Tidak layak | Belum ada test |
|---|---|---|---|---|---|
| GET | 8 | 8 | 8 | 0 | 0 |
| POST | 8 | 7 | 7 | 1 (P-P8) | 0 |

Seluruh jalur independen **yang layak** memiliki test yang lulus pada eksekusi terbaru. Basis Path Testing belum dinyatakan selesai sampai hasil analisis ini diperiksa dan keputusan atas poin pada bagian 5 diambil (khususnya exception tanpa handler dan perlakuan P-P8).
