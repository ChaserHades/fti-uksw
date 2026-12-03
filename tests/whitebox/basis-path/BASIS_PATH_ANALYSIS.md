# Basis Path Analysis - API Peminjaman

Unit yang dianalisis: `app/api/peminjaman/route.ts` (handler `GET` baris 9-71, `POST` baris 73-143).
Diagram: [CFG_GET.mmd](CFG_GET.mmd), [CFG_POST.mmd](CFG_POST.mmd). Pencocokan dengan test: [BASIS_PATH_TEST_MATRIX.md](BASIS_PATH_TEST_MATRIX.md).

> **Status:** analisis struktural selesai dan perlu diperiksa. Basis Path Testing **belum dinyatakan selesai**: satu jalur POST tidak layak (infeasible) dan beberapa jalur exception belum punya test (lihat bagian 5 dan matriks).

## 1. Konvensi pemodelan

| Aspek | Keputusan |
|---|---|
| Node | Satu basic block (urutan statement tanpa percabangan) atau satu node predikat (`if`, `try`). |
| Kondisi majemuk | `a && b` atau `a \|\| b` diperlakukan sebagai **satu** node predikat (V(G) tingkat blok). Rincian per kondisi atomik ada di bagian 4 sebagai V(G) tingkat kondisi. |
| Early return | Setiap `return` mengarah ke satu node `EXIT` (agar P = 1 dan V(G) = E - N + 2). |
| Exception | `try/catch` pada `req.json()` dimodelkan eksplisit (edge `exception` dari N7 ke N8). Exception **tanpa handler** (mis. `prisma` melempar error) tidak dimodelkan sebagai edge; dicatat sebagai risiko pada bagian 5. |
| Callback `$transaction` | Digabung ke graf POST karena dieksekusi dalam alur POST. `return` di dalam callback menjadi edge menuju `N21`. |
| `list.map(...)` | Callback `map` bukan keputusan pada handler; `map` dihitung satu statement (N20). Perulangan diuji dengan 0, 1, dan banyak elemen (lihat matriks). |
| Black box | `peminjamanQuery` / `peminjamanInput` (Zod), `isLoanLate`, `lateLoanFilter`, `checkApiAuth`, dan Prisma diperlakukan sebagai pemanggilan; percabangan internalnya bukan bagian graf ini. |

Verifikasi mesin: `N`, `E`, `P`, `V(G)`, keabsahan jalur, dan rank independensi dihitung ulang dari file `.mmd` (script verifikasi sementara, bukan bagian repo).

## 2. Handler GET

### 2.1 Node

| Node | Baris | Isi | Jenis |
|---|---|---|---|
| N1 | 9 | START `GET(req)` | entry |
| N2 | 10 | `checkApiAuth()` | proses |
| N3 | 11 | `if (error)` | **keputusan D1** |
| N4 | 11 | `return error` (401/403) | early return |
| N5 | 13-17 | baca URL, `peminjamanQuery.safeParse` | proses |
| N6 | 18 | `if (!query.success)` | **keputusan D2** |
| N7 | 19 | `return 400` | early return |
| N8 | 21-30 | destructure `status, limit`; baca `userId, cursor, search`; `now`; `where = {}` | proses |
| N9 | 31 | `if (userId)` | **keputusan D3** |
| N10 | 31 | `where.userId = userId` | proses |
| N11 | 33 | `status === "TERLAMBAT"` | **keputusan D4** |
| N12 | 35 | `where.AND = [lateLoanFilter(now)]` | proses |
| N13 | 36 | `status === "AKTIF" \|\| status === "SELESAI"` | **keputusan D5** |
| N14 | 37 | `where.status = status` | proses |
| N15 | 40 | `if (search)` | **keputusan D6** |
| N16 | 41-45 | `where.OR = [3 kondisi]` | proses |
| N17 | 48-63 | `Promise.all([findMany, count])`, `nextCursor = null` | proses |
| N18 | 64 | `list.length > limit` | **keputusan D7** |
| N19 | 65-66 | `list.pop()`, `nextCursor = id terakhir` | proses |
| N20 | 69-70 | `list.map(isLoanLate)`, `return 200` | return |
| N21 | - | EXIT | exit |

### 2.2 Edge

| Edge | Dari -> Ke | Kondisi |
|---|---|---|
| E1 | N1 -> N2 | - |
| E2 | N2 -> N3 | - |
| E3 | N3 -> N4 | `error` ada |
| E4 | N3 -> N5 | `error` null |
| E5 | N4 -> N21 | return |
| E6 | N5 -> N6 | - |
| E7 | N6 -> N7 | query tidak valid |
| E8 | N6 -> N8 | query valid |
| E9 | N7 -> N21 | return |
| E10 | N8 -> N9 | - |
| E11 | N9 -> N10 | `userId` truthy |
| E12 | N9 -> N11 | `userId` falsy |
| E13 | N10 -> N11 | - |
| E14 | N11 -> N12 | status TERLAMBAT |
| E15 | N11 -> N13 | bukan TERLAMBAT |
| E16 | N12 -> N15 | - |
| E17 | N13 -> N14 | AKTIF atau SELESAI |
| E18 | N13 -> N15 | status lain/kosong |
| E19 | N14 -> N15 | - |
| E20 | N15 -> N16 | `search` truthy |
| E21 | N15 -> N17 | `search` falsy |
| E22 | N16 -> N17 | - |
| E23 | N17 -> N18 | - |
| E24 | N18 -> N19 | data lebih dari `limit` |
| E25 | N18 -> N20 | data tidak melebihi `limit` |
| E26 | N19 -> N20 | - |
| E27 | N20 -> N21 | return |

### 2.3 Perhitungan

| Besaran | Nilai |
|---|---|
| N (node) | 21 |
| E (edge) | 27 |
| P (komponen terhubung) | 1 |
| **V(G) = E - N + 2P** | 27 - 21 + 2 = **8** |
| Keputusan pada kode (D1-D7) | 7 |
| Verifikasi V(G) = keputusan + 1 | 7 + 1 = **8 (cocok)** |

Early return (N4, N7) dan percabangan `if ... else if` D4/D5 sudah dihitung: D4 dan D5 masing-masing satu keputusan biner.

### 2.4 Jalur independen GET (basis set, 8 jalur)

Baseline G-P1 = semua kondisi "tidak". Setiap jalur berikutnya membalik tepat satu keputusan dari baseline sehingga memuat satu edge baru.

| Jalur | Urutan node | Edge pembeda | Skenario |
|---|---|---|---|
| G-P1 | N1-N2-N3-N5-N6-N8-N9-N11-N13-N15-N17-N18-N20-N21 | (baseline) | Request default, tanpa filter, data tidak melebihi limit, 200 |
| G-P2 | N1-N2-N3-N4-N21 | E3 | Autentikasi gagal |
| G-P3 | N1-N2-N3-N5-N6-N7-N21 | E7 | Query `status`/`limit` tidak valid, 400 |
| G-P4 | G-P1 dengan N10 disisipkan setelah N9 | E11 | Filter `userId` |
| G-P5 | G-P1 dengan N12 menggantikan N13 | E14 | Status `TERLAMBAT` |
| G-P6 | G-P1 dengan N14 setelah N13 | E17 | Status `AKTIF`/`SELESAI` |
| G-P7 | G-P1 dengan N16 setelah N15 | E20 | Pencarian `search` |
| G-P8 | G-P1 dengan N19 setelah N18 | E24 | Data melebihi `limit`, `pop` dan `nextCursor` |

Hasil verifikasi mesin: seluruh jalur valid pada graf, rank vektor edge = **8 dari 8**, jadi independen linear. Seluruh 8 jalur **layak** (feasible).

## 3. Handler POST

### 3.1 Node

| Node | Baris | Isi | Jenis |
|---|---|---|---|
| N1 | 73 | START `POST(req)` | entry |
| N2 | 74 | `checkApiAuth()` | proses |
| N3 | 75 | `if (error)` | **keputusan D1** |
| N4 | 75 | `return error` (401/403) | early return |
| N5 | 76 | `role !== "ADMIN" && role !== "TEKNISI"` | **keputusan D2** |
| N6 | 77 | `return 403` | early return |
| N7 | 80-82 | `try { body = await req.json() }` | **keputusan D3 (exception)** |
| N8 | 83-84 | `catch`, `return 400` JSON tidak valid | early return |
| N9 | 86 | `peminjamanInput.safeParse(body)` | proses |
| N10 | 87 | `if (!input.success)` | **keputusan D4** |
| N11 | 88 | `return 400` schema | early return |
| N12 | 90-97 | destructure `input.data`, mulai `$transaction`, `tx.barang.updateMany` (klaim `TERSEDIA`) | proses |
| N13 | 98 | `claimed.count === 0` | **keputusan D5** |
| N14 | 99 | `tx.barang.findUnique` | proses |
| N15 | 100 | `!barang \|\| barang.deletedAt !== null` | **keputusan D6** |
| N16 | 101 | callback return `{error, status: 400}` | return callback |
| N17 | 103-106 | callback return `{error, status: 409}` | return callback |
| N18 | 109-124 | `tx.peminjaman.create` (`catatan ?? null`) | proses |
| N19 | 126-134 | `tx.logAktivitas.create` (detail dengan rantai `\|\|`) | proses |
| N20 | 136 | callback return `{peminjaman: p}` | return callback |
| N21 | 139 | `"error" in result` (juga titik temu N16, N17, N20) | **keputusan D7** |
| N22 | 140 | `return` error dengan `result.status` | return |
| N23 | 142 | `return 201` | return |
| N24 | - | EXIT | exit |

### 3.2 Edge

| Edge | Dari -> Ke | Kondisi |
|---|---|---|
| E1 | N1 -> N2 | - |
| E2 | N2 -> N3 | - |
| E3 | N3 -> N4 | `error` ada |
| E4 | N3 -> N5 | `error` null |
| E5 | N4 -> N24 | return |
| E6 | N5 -> N6 | role bukan ADMIN dan bukan TEKNISI |
| E7 | N5 -> N7 | role ADMIN atau TEKNISI |
| E8 | N6 -> N24 | return |
| E9 | N7 -> N8 | `req.json()` melempar exception |
| E10 | N7 -> N9 | `req.json()` berhasil |
| E11 | N8 -> N24 | return |
| E12 | N9 -> N10 | - |
| E13 | N10 -> N11 | input tidak valid |
| E14 | N10 -> N12 | input valid |
| E15 | N11 -> N24 | return |
| E16 | N12 -> N13 | - |
| E17 | N13 -> N14 | klaim gagal (`count === 0`) |
| E18 | N13 -> N18 | klaim berhasil |
| E19 | N14 -> N15 | - |
| E20 | N15 -> N16 | barang tidak ada atau sudah dihapus |
| E21 | N15 -> N17 | barang ada dan belum dihapus |
| E22 | N16 -> N21 | callback return |
| E23 | N17 -> N21 | callback return |
| E24 | N18 -> N19 | - |
| E25 | N19 -> N20 | - |
| E26 | N20 -> N21 | callback return |
| E27 | N21 -> N22 | `"error" in result` true |
| E28 | N21 -> N23 | `"error" in result` false |
| E29 | N22 -> N24 | return |
| E30 | N23 -> N24 | return |

### 3.3 Perhitungan

| Besaran | Nilai |
|---|---|
| N | 24 |
| E | 30 |
| P | 1 |
| **V(G) = E - N + 2P** | 30 - 24 + 2 = **8** |
| Keputusan pada kode (D1-D7, termasuk catch) | 7 |
| Verifikasi V(G) = keputusan + 1 | 7 + 1 = **8 (cocok)** |

### 3.4 Jalur independen POST (basis set, 8 jalur)

| Jalur | Urutan node | Edge pembeda | Skenario | Layak? |
|---|---|---|---|---|
| P-P1 | N1-N2-N3-N5-N7-N9-N10-N12-N13-N18-N19-N20-N21-N23-N24 | (baseline) | Peminjaman berhasil, 201 | Ya |
| P-P2 | N1-N2-N3-N4-N24 | E3 | Autentikasi gagal | Ya |
| P-P3 | N1-N2-N3-N5-N6-N24 | E6 | Role UNIVERSITAS, 403 | Ya |
| P-P4 | N1-N2-N3-N5-N7-N8-N24 | E9 | Body bukan JSON, 400 | Ya |
| P-P5 | N1-N2-N3-N5-N7-N9-N10-N11-N24 | E13 | Input tidak lolos schema, 400 | Ya |
| P-P6 | N1-N2-N3-N5-N7-N9-N10-N12-N13-N14-N15-N16-N21-N22-N24 | E17 | Klaim gagal, barang tidak ada/dihapus, 400 | Ya |
| P-P7 | ...-N15-N17-N21-N22-N24 | E21 | Klaim gagal, barang ada tetapi tidak tersedia, 409 | Ya |
| P-P8 | N1-N2-N3-N5-N7-N9-N10-N12-N13-N18-N19-N20-N21-N22-N24 | E27 | Sukses di transaksi tetapi `"error" in result` true | **Tidak** |

Hasil verifikasi mesin: seluruh 8 jalur valid pada graf dan **independen linear (rank 8 dari 8)**.

## 4. Kompleksitas tingkat kondisi (rincian tambahan)

Ekspresi pendek (short-circuit, ternary, `??`) menambah keputusan di dalam satu node. Angka ini bukan nilai utama, melainkan batas atas untuk kasus uji kondisi.

| Handler | Tambahan di luar D1-D7 | V(G) tingkat kondisi |
|---|---|---|
| GET | `status \|\| ""` (L15), `limit \|\| "50"` (L16), `cursor ? 1 : 0` (L51), `cursor ? {...} : undefined` (L52), operan kedua `\|\|` di D5 (L36) = **5** | 8 + 5 = **13** |
| POST | operan kedua `&&` di D2 (L76), operan kedua `\|\|` di D6 (L100), `catatan ?? null` (L116), tiga `\|\|` pada `label \|\| labelAset \|\| merek \|\| "barang"` (L131) = **6** | 8 + 6 = **14** |

## 5. Temuan analisis

1. **Jalur POST P-P8 tidak layak.** `"error" in result` (D7) berkorelasi dengan D5: objek hasil transaksi berisi `error` hanya jika `claimed.count === 0`. Sesudah N20 hasilnya selalu `{peminjaman}`, sehingga edge E27 tidak mungkin ditempuh dari N20, dan E28 tidak mungkin ditempuh dari N16/N17. Basis set struktural tetap 8 (V(G) = 8), tetapi jumlah jalur lengkap yang layak hanya **7** (401, 403, JSON salah, schema salah, 400 barang, 409, 201). Jalur ini tidak perlu test; cukup dicatat sebagai infeasible, dan tidak dapat diuji tanpa mengubah kode.
2. **Exception tanpa handler.** Tidak ada `try/catch` di sekitar `Promise.all` (GET) dan `prisma.$transaction` (POST), serta `checkApiAuth()`. Jika database melempar error, handler tidak mengembalikan JSON terstruktur, dan error diteruskan ke Next.js. Tidak ada test untuk skenario ini. Ini temuan ketahanan (robustness), bukan edge pada graf di atas.
3. **Helper dan schema.** `isLoanLate`, `lateLoanFilter`, serta schema Zod punya percabangan sendiri dan sebaiknya dianalisis sebagai unit terpisah. Pada test saat ini `isLoanLate` dan `lateLoanFilter` di-mock, sehingga nilai `terlambat` pada respons GET belum diverifikasi.
4. **Nilai V(G) sebelumnya.** Nilai 8 untuk GET dan POST pada pembahasan awal ternyata konsisten dengan kode saat ini.

## 6. Ringkasan

| Handler | N | E | P | V(G) | Keputusan + 1 | Jalur basis | Jalur layak |
|---|---|---|---|---|---|---|---|
| GET | 21 | 27 | 1 | 8 | 8 | 8 | 8 |
| POST | 24 | 30 | 1 | 8 | 8 | 8 | 7 |

Lanjutan yang disarankan, menunggu persetujuan: (a) keputusan apakah P-P8 dicatat infeasible dan temuan exception tanpa handler masuk laporan atau perlu test baru, (b) analisis helper `isLoanLate`/`lateLoanFilter` sebagai unit terpisah.
