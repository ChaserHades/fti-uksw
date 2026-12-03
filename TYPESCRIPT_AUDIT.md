# Audit TypeScript — Sistem Manajemen Aset SARPRAS FTI UKSW

Tanggal audit: 2026-12-01  
Sifat pekerjaan: **Audit saja (read-only)**. Tidak ada perubahan pada kode sumber, konfigurasi, basis data, maupun dependensi.

---

## 1. Kondisi Git, Perubahan Lokal, dan Versi Aplikasi

| Aspek | Kondisi Aktual |
|---|---|
| Branch aktif | `staging` |
| Commit terakhir (`HEAD`) | `17117ae` (2026-11-10) — `chore: remove outdated documentation` |
| 2 commit sebelumnya | `7bfbb30` (2026-11-08) — `Remove stale Claude skill submodule reference`<br>`a4c46dd` (2026-11-04) — `fix: validate cashflow input before business writes` |
| Versi aplikasi (`package.json`) | `fti-uksw` v`0.1.0` |
| Next.js | `16.2.6` |
| React | `19.2.4` |
| TypeScript | `5.9.3` (`"typescript": "^5"`) |
| Prisma | `7.9.0` |
| Vitest | `5.1.1` (`@vitest/coverage-v8`: `^5.1.1`) |

### Perubahan lokal yang belum di-commit (`git status --short`)

- **Dimodifikasi (5 berkas):**
  - `next.config.ts` — blok `typescript: { ignoreBuildErrors: true }` sudah dihapus secara lokal (belum di-commit).
  - `app/api/peminjaman/route.ts` — 1 baris komentar `eslint-disable` dihapus.
  - `components/features/RiwayatManager.tsx` — 8 baris perubahan (`+8/-8`).
  - `package.json` & `bun.lock` — penambahan `vitest` dan `@vitest/coverage-v8`.
- **Untracked (5 item):**
  - `.vscode/`, `Dokumentasi_TTU3/`, `scripts/`, `tests/whitebox/`, `vitest.config.ts`.

---

## 2. Kondisi Konfigurasi Next.js dan TypeScript

### 2.1 `next.config.ts`

- **Pada `HEAD` (`17117ae`):** `ignoreBuildErrors: true` **masih aktif** dengan catatan bahwa Next.js 16.2.6 sebelumnya menghasilkan `routes.d.ts` yang ditolak TypeScript:
  ```ts
  typescript: {
    ignoreBuildErrors: true,
  },
  ```
- **Pada working tree lokal saat ini:** blok `typescript: { ignoreBuildErrors: true }` **sudah dihapus** (tidak ada lagi opsi `typescript` di `next.config.ts`, sehingga Next.js menggunakan default `ignoreBuildErrors: false`). Perubahan ini **belum di-commit** dan **belum diverifikasi dengan `next build`** dalam audit ini.

### 2.2 `tsconfig.json`

- `strict: true`, `noEmit: true`, `skipLibCheck: true`, `allowJs: true`, `isolatedModules: true`, `incremental: true`.
- `target: "ES2017"`, `module: "esnext"`, `moduleResolution: "bundler"`, `jsx: "react-jsx"`.
- `include`: `next-env.d.ts`, `**/*.ts`, `**/*.tsx`, `.next/types/**/*.ts`, `.next/dev/types/**/*.ts`, `**/*.mts`.
- `exclude`: `["node_modules"]`.

---

## 3. Hasil Pemeriksaan TypeScript

Pemeriksaan dilakukan tanpa mengubah kode sumber dengan TypeScript `5.9.3`:

### 3.1 Pemeriksaan standar proyek (`npx tsc --noEmit --incremental false --pretty false`)

| Metrik | Hasil |
|---|---|
| Exit code | **`0` (Lulus)** |
| Jumlah type diagnostic error | **`0`** |
| Total berkas tercakup (di luar `node_modules`) | **152 berkas** |
| — Berkas sumber & konfigurasi proyek (non-generated) | **130 berkas** (`app`: 70, `components`: 34, `lib`: 10, `types`: 3, `helpers`: 3, `actions`: 2, `constants`: 1, `hooks`: 1, `prisma`: 1, `tests`: 1, root configs & `next-env.d.ts`: 4) — cocok 100% dengan seluruh `.ts`/`.tsx`/`.mts` proyek (tidak ada berkas yang terlewat). |
| — Berkas generated Prisma aktif (`generated/prisma/`) | **16 berkas** |
| — Berkas generated Next.js (`.next/types` & `.next/dev/types`) | **6 berkas** |

> **Catatan:** Berbeda dari kondisi pada laporan TTU revisi 20 Oktober 2026 (saat pemeriksaan TypeScript hanya dilakukan pada tiga berkas autentikasi), pada kondisi kode saat ini seluruh 130 berkas proyek lolos `tsc --noEmit` dengan `strict: true` dan **0 error**.

### 3.2 Pemeriksaan tambahan tanpa `skipLibCheck` (`--skipLibCheck false`)

Dijalankan untuk memeriksa konflik pada berkas deklarasi `.d.ts` (termasuk berkas generated Next.js):
- Exit code: **`2`**
- Total error: **5** (0 di kode sumber aplikasi; 4 di `.next/` generated types; 1 di `node_modules/goober/goober.d.ts`).

---

## 4. Daftar Error Berdasarkan File dan Baris

### 4.1 Type diagnostic error pada kode sumber proyek (konfigurasi standar `tsconfig.json`)

**Tidak ditemukan error (0 error)** pada seluruh berkas `.ts` dan `.tsx` proyek.

### 4.2 Type diagnostic error saat `--skipLibCheck false` (hanya berkas `.d.ts` generated & dependensi)

| No | File | Baris:Kolom | Kode | Pesan & Penyebab | Prioritas |
|---|---|---|---|---|---|
| 1 | `.next/dev/types/cache-life.d.ts` | `3:1` | `TS6200` | Konflik deklarasi `unstable_cache`, `updateTag`, `revalidateTag`, dll. karena `tsconfig.json` menyertakan `.next/types/**/*.ts` dan `.next/dev/types/**/*.ts` secara bersamaan. | Rendah |
| 2 | `.next/types/cache-life.d.ts` | `3:1` | `TS6200` | Pasangan konflik dari error #1. | Rendah |
| 3 | `.next/dev/types/routes.d.ts` | `106:8` | `TS2300` | `Duplicate identifier 'LayoutProps'` — penyebab sama (duplikasi `.next/types` dan `.next/dev/types`). | Rendah |
| 4 | `.next/types/routes.d.ts` | `106:8` | `TS2300` | Pasangan konflik dari error #3. | Rendah |
| 5 | `node_modules/goober/goober.d.ts` | `3:1` | `TS1203` | `Export assignment cannot be used when targeting ECMAScript modules` (dependensi pihak ketiga `react-hot-toast` -> `goober`). Tertangani oleh `skipLibCheck: true`. | Rendah (pihak ketiga) |

### 4.3 Temuan kualitas tipe non-error (bukan error `tsc`, perlu dicatat untuk koreksi reviewer)

| No | Temuan | Lokasi / Jumlah | Penyebab & Dampak | Prioritas |
|---|---|---|---|---|
| A | `ignoreBuildErrors: true` masih tercatat di commit `HEAD` (`17117ae`) | `next.config.ts` (sudah dihapus di working tree lokal, belum di-commit & belum diverifikasi `next build`) | Selama belum diverifikasi lewat `next build` dan di-commit, bukti bahwa build produksi lolos tanpa `ignoreBuildErrors` belum lengkap. | **Tinggi** |
| B | Folder generated Prisma usang dengan `// @ts-nocheck` | `app/generated/prisma/**` (13 berkas, ter-track di Git, **0 import** di seluruh kode) | Berisi model skema lama (`KategoriBarang`, `Transaksi`), sedangkan `prisma/schema.prisma` mengarah ke `generated/prisma/`. Semua berkas memakai `@ts-nocheck` sehingga dilewati pengecekan tipe. | **Sedang** |
| C | Penggunaan eksplisit `: any` dan `as any` pada kode sumber | 117 berkas sumber (di luar `app/generated/prisma/`): **63** kemunculan `: any` (33 berkas) dan **7** `as any` (4 berkas). Terbanyak: `LaporanManager.tsx` (8), `DaftarBarangTab.tsx` (6), `app/api/barang/import/route.ts` (6), `app/admin/tim/page.tsx` (5), `app/api/barang/route.ts` (4). | Tidak memicu error `tsc` karena bersifat eksplisit, namun mengurangi ketegasan `strict: true`. Tidak ada `@ts-ignore` atau `@ts-expect-error` di seluruh proyek. | **Rendah** (opsional; di luar perbaikan error kompilasi) |

---

## 5. Tingkat Prioritas

1. **Prioritas Tinggi — Verifikasi `next build` tanpa `ignoreBuildErrors` & simpan perubahan `next.config.ts`**
   - Menghilangkan `ignoreBuildErrors: true` adalah inti koreksi mayor reviewer. Penghapusan lokal sudah ada, tetapi harus dibuktikan lulus pada `next build` (yang menjalankan type-checking penuh Next.js terhadap `routes.d.ts` hasil generasi build terbaru).
2. **Prioritas Sedang — Bersihkan folder usang `app/generated/prisma/`**
   - 13 berkas ini tidak diimpor di mana pun, berasal dari skema lama, dan menempelkan `@ts-nocheck` di dalam `app/`. Menghapusnya memastikan tidak ada berkas `.ts` di `app/` yang memakai `@ts-nocheck`.
3. **Prioritas Rendah — Konflik `.next/types` vs `.next/dev/types` & pemakaian `: any`**
   - Konflik `.next/` hanya muncul bila `--skipLibCheck false` dipakai saat kedua folder hasil `next dev` dan `next build` ada bersamaan; teratasi otomatis dengan `skipLibCheck: true` (default Next.js) atau pembersihan `.next/` sebelum build.
   - Pengurangan `: any` bukan error TypeScript dan sebaiknya tidak dicampur dengan perbaikan wajib agar tidak memicu refactoring di luar cakupan.

---

## 6. Rekomendasi Perbaikan

Sesuai batasan (hanya perbaikan yang diperlukan untuk TypeScript, tanpa refactoring di luar cakupan):

1. **Pertahankan penghapusan `typescript.ignoreBuildErrors`** pada `next.config.ts`.
2. **Jalankan `next build` (setelah persetujuan)** untuk memverifikasi apakah bug `routes.d.ts` pada Next.js 16.2.6 yang disebut di komentar lama masih muncul saat build produksi:
   - Jika `next build` **lulus**, tidak diperlukan perubahan kode sumber apa pun untuk TypeScript.
   - Jika `next build` **gagal** karena `routes.d.ts` atau error tipe lain yang baru muncul saat build, perbaiki error spesifik tersebut secara terarah (tanpa mengaktifkan kembali `ignoreBuildErrors`).
3. **(Opsional, dengan persetujuan)** Hapus folder usang `app/generated/prisma/` (13 berkas tidak terpakai) agar tidak ada `@ts-nocheck` tersisa di dalam direktori `app/`.
4. **Jangan mengubah `: any`** pada tahap ini kecuali diminta secara eksplisit, agar perubahan tetap minimal dan tidak mengubah perilaku aplikasi.

---

## 7. Kriteria Verifikasi Setelah Perbaikan

Perbaikan TypeScript dinyatakan selesai hanya jika seluruh kriteria berikut terpenuhi:

1. `next.config.ts` tidak lagi mengandung `ignoreBuildErrors: true`.
2. `npx tsc --noEmit --incremental false` selesai dengan exit code `0` dan `0` error untuk seluruh proyek.
3. `next build` (atau `bun run build` tanpa mengubah database) selesai dengan exit code `0` tanpa `ignoreBuildErrors` dan tanpa error pada tahap *"Running TypeScript"*.
4. Seluruh test yang sudah ada tetap lulus:
   - `bunx vitest run` (27/27 lulus).
   - `node --test tests/api-user-privacy.test.mjs tests/session-access.test.mjs` (lulus).
5. Perubahan pada `next.config.ts` (dan pembersihan yang disetujui) tercatat rapi pada `git diff` dan siap di-commit sebagai bukti revisi laporan TTU.
