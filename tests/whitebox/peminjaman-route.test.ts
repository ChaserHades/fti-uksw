import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
  state: {
    session: { id: "operator", role: "ADMIN" },
    error: null as Response | null,
    prisma: {
      peminjaman: {
        findMany: vi.fn(),
        count: vi.fn(),
      },
      $transaction: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: state.prisma,
}));

vi.mock("@/lib/auth", () => ({
  checkApiAuth: vi.fn(async () => ({
    session: state.session,
    error: state.error,
  })),
}));

vi.mock("@/lib/public-user", () => ({
  publicUserSelect: { id: true, name: true },
}));

vi.mock("@/helpers/peminjaman", () => ({
  isLoanLate: vi.fn(() => false),
  lateLoanFilter: vi.fn(() => ({ status: "AKTIF" })),
}));

import { GET, POST } from "@/app/api/peminjaman/route";
import { isLoanLate, lateLoanFilter } from "@/helpers/peminjaman";

const getRequest = (query = "") =>
  new Request(`http://localhost/api/peminjaman${query}`);

const postRequest = (body: string) =>
  new Request("http://localhost/api/peminjaman", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

// Argumen findMany pemanggilan pertama pada test yang sedang berjalan.
const findManyArgs = () => state.prisma.peminjaman.findMany.mock.calls[0][0];

// Tiga kondisi pencarian persis seperti yang dibangun route untuk satu kata kunci.
const searchFilter = (term: string) => [
  { namaPeminjam: { contains: term, mode: "insensitive" } },
  { barang: { kategori: { nama: { contains: term, mode: "insensitive" } } } },
  { barang: { label: { contains: term, mode: "insensitive" } } },
];

describe("White-Box Testing - API Peminjaman", () => {
  beforeEach(() => {
    state.session = { id: "operator", role: "ADMIN" };
    state.error = null;

    vi.clearAllMocks();

    state.prisma.peminjaman.findMany.mockResolvedValue([]);
    state.prisma.peminjaman.count.mockResolvedValue(0);
  });

  describe("GET - Authentication and validation", () => {
    it("GET-01: mengembalikan error ketika autentikasi gagal", async () => {
      state.error = Response.json(
        { error: "Unauthorized" },
        { status: 401 },
      );

      const response = await GET(getRequest());

      // Response dari checkApiAuth diteruskan apa adanya (early return).
      expect(response).toBe(state.error);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expect(state.prisma.peminjaman.findMany).not.toHaveBeenCalled();
      expect(state.prisma.peminjaman.count).not.toHaveBeenCalled();
    });

    it("GET-02: menolak status query yang tidak valid", async () => {
      const response = await GET(getRequest("?status=INVALID"));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Status harus AKTIF, SELESAI, atau TERLAMBAT",
      });
      expect(state.prisma.peminjaman.findMany).not.toHaveBeenCalled();
      expect(state.prisma.peminjaman.count).not.toHaveBeenCalled();
    });

    it("GET-03: menerima query default dan mengembalikan data kosong", async () => {
      const response = await GET(getRequest());

      expect(response.status).toBe(200);
      expect(state.prisma.peminjaman.findMany).toHaveBeenCalledOnce();
      expect(state.prisma.peminjaman.count).toHaveBeenCalledOnce();

      // Default: limit 50 (take 51), tanpa cursor (skip 0), tanpa filter.
      expect(findManyArgs()).toEqual({
        take: 51,
        skip: 0,
        cursor: undefined,
        where: {},
        include: {
          barang: { include: { kategori: true, ruangan: true } },
          user: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
      });
      expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({ where: {} });

      expect(await response.json()).toEqual({
        data: [],
        nextCursor: null,
        totalCount: 0,
      });
    });
  });

  describe("POST - Authentication and validation", () => {
    it("POST-01: mengembalikan error ketika autentikasi gagal", async () => {
      state.error = Response.json(
        { error: "Unauthorized" },
        { status: 401 },
      );

      const response = await POST(postRequest("{"));

      expect(response).toBe(state.error);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expect(state.prisma.$transaction).not.toHaveBeenCalled();
    });

    it("POST-02: menolak role UNIVERSITAS", async () => {
      state.session = { id: "univ", role: "UNIVERSITAS" };

      const response = await POST(postRequest("{"));

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: "Forbidden: Hanya teknisi atau admin yang dapat memproses peminjaman",
      });
      expect(state.prisma.$transaction).not.toHaveBeenCalled();
    });

    it("POST-03: menolak JSON yang tidak valid", async () => {
      const response = await POST(postRequest("{"));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Body permintaan harus berupa JSON yang valid",
      });
      expect(state.prisma.$transaction).not.toHaveBeenCalled();
    });

    it("POST-04: menolak input yang tidak memenuhi schema", async () => {
      const response = await POST(postRequest("{}"));

      expect(response.status).toBe(400);
      // Pesan issue pertama dari schema nyata (barangId wajib dipilih).
      expect(await response.json()).toEqual({ error: "Barang wajib dipilih" });
      expect(state.prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});

describe("POST - Transaction branches", () => {
  beforeEach(() => {
    state.session = { id: "operator", role: "ADMIN" };
    state.error = null;
    vi.clearAllMocks();
    state.prisma.peminjaman.findMany.mockResolvedValue([]);
    state.prisma.peminjaman.count.mockResolvedValue(0);
    state.prisma.$transaction.mockReset();
  });
  const validPayload = {
    barangId: "asset-1",
    namaPeminjam: "Pengguna Uji",
    ruanganTujuan: "Lab 1",
    deadlineKembali: "2026-12-31",
    catatan: "Pengujian White-Box",
  };

  const createTransactionMock = (claimedCount: number, barang: Record<string, unknown> | null = null) => {
    const tx = {
      barang: {
        updateMany: vi.fn().mockResolvedValue({ count: claimedCount }),
        findUnique: vi.fn().mockResolvedValue(barang),
      },
      peminjaman: {
        create: vi.fn().mockResolvedValue({
          id: "loan-1",
          ...validPayload,
          userId: "operator",
          status: "AKTIF",
          terlambat: false,
          deadlineKembali: new Date(validPayload.deadlineKembali),
          barang: {
            label: "LAB-001",
            labelAset: null,
            merek: null,
          },
          namaPeminjam: "Pengguna Uji",
        }),
      },
      logAktivitas: {
        create: vi.fn().mockResolvedValue({ id: "log-1" }),
      },
    };

    state.prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );

    return tx;
  };

  // Mengambil `data.detail` log aktivitas dari pemanggilan pertama.
  const logDetail = (tx: ReturnType<typeof createTransactionMock>) =>
    tx.logAktivitas.create.mock.calls[0][0].data.detail;

  it("POST-05: berhasil membuat peminjaman ketika barang berhasil diklaim", async () => {
    const tx = createTransactionMock(1);

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(201);
    expect(state.prisma.$transaction).toHaveBeenCalledOnce();

    // Klaim bersyarat: hanya barang TERSEDIA dan belum dihapus yang diubah ke DIPINJAM.
    expect(tx.barang.updateMany).toHaveBeenCalledOnce();
    expect(tx.barang.updateMany).toHaveBeenCalledWith({
      where: { id: "asset-1", status: "TERSEDIA", deletedAt: null },
      data: { status: "DIPINJAM" },
    });
    expect(tx.barang.findUnique).not.toHaveBeenCalled();

    // Data peminjaman yang disimpan berasal dari input dan sesi.
    expect(tx.peminjaman.create).toHaveBeenCalledOnce();
    expect(tx.peminjaman.create.mock.calls[0][0].data).toEqual({
      barangId: "asset-1",
      userId: "operator",
      namaPeminjam: "Pengguna Uji",
      ruanganTujuan: "Lab 1",
      deadlineKembali: new Date("2026-12-31"),
      catatan: "Pengujian White-Box",
      status: "AKTIF",
      terlambat: false,
    });

    // Log aktivitas dibuat dengan data yang sesuai dengan peminjaman yang dibuat.
    expect(tx.logAktivitas.create).toHaveBeenCalledOnce();
    expect(tx.logAktivitas.create).toHaveBeenCalledWith({
      data: {
        aksi: "CREATE",
        entitas: "PEMINJAMAN",
        entitasId: "loan-1",
        detail: "Meminjamkan LAB-001 kepada Pengguna Uji",
        userId: "operator",
      },
    });

    // Urutan: klaim barang, buat peminjaman, lalu catat log.
    expect(tx.barang.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.peminjaman.create.mock.invocationCallOrder[0],
    );
    expect(tx.peminjaman.create.mock.invocationCallOrder[0]).toBeLessThan(
      tx.logAktivitas.create.mock.invocationCallOrder[0],
    );

    const body = await response.json();
    expect(body.id).toBe("loan-1");
    expect(body.status).toBe("AKTIF");
    expect(body.userId).toBe("operator");
  });

  it("POST-06: mengembalikan 400 ketika barang tidak ditemukan", async () => {
    const tx = createTransactionMock(0, null);

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Barang tidak ditemukan atau sudah dihapus",
    });
    expect(tx.barang.updateMany).toHaveBeenCalledOnce();
    expect(tx.barang.findUnique).toHaveBeenCalledOnce();
    expect(tx.barang.findUnique).toHaveBeenCalledWith({ where: { id: "asset-1" } });
    expect(tx.peminjaman.create).not.toHaveBeenCalled();
    expect(tx.logAktivitas.create).not.toHaveBeenCalled();
  });

  it("POST-07: mengembalikan 400 ketika barang sudah dihapus", async () => {
    const tx = createTransactionMock(0, {
      id: "asset-1",
      deletedAt: new Date(),
    });

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Barang tidak ditemukan atau sudah dihapus",
    });
    expect(tx.barang.findUnique).toHaveBeenCalledOnce();
    expect(tx.barang.findUnique).toHaveBeenCalledWith({ where: { id: "asset-1" } });
    expect(tx.peminjaman.create).not.toHaveBeenCalled();
    expect(tx.logAktivitas.create).not.toHaveBeenCalled();
  });

  it("POST-08: mengembalikan 409 ketika barang tidak lagi tersedia", async () => {
    const tx = createTransactionMock(0, {
      id: "asset-1",
      deletedAt: null,
    });

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Barang sudah dipinjam atau tidak lagi tersedia. Muat ulang data sebelum mencoba lagi.",
    });
    expect(tx.barang.findUnique).toHaveBeenCalledOnce();
    expect(tx.peminjaman.create).not.toHaveBeenCalled();
    expect(tx.logAktivitas.create).not.toHaveBeenCalled();
  });


  it("POST-09: menggunakan null ketika catatan tidak dikirim", async () => {
    const tx = createTransactionMock(1);

    const payload = {
      ...validPayload,
      catatan: undefined,
    };

    const response = await POST(
      postRequest(JSON.stringify(payload)),
    );

    expect(response.status).toBe(201);
    expect(tx.peminjaman.create).toHaveBeenCalledOnce();

    const createData = tx.peminjaman.create.mock.calls[0][0].data;
    expect(createData.catatan).toBeNull();
    // Field lain tidak terpengaruh.
    expect(createData.barangId).toBe("asset-1");
    expect(createData.namaPeminjam).toBe("Pengguna Uji");
  });

  it("POST-10: menggunakan labelAset ketika label kosong", async () => {
    const tx = createTransactionMock(1);

    tx.peminjaman.create.mockResolvedValue({
      id: "loan-1",
      namaPeminjam: "Pengguna Uji",
      barang: {
        label: null,
        labelAset: "ASET-001",
        merek: "Lenovo",
      },
    });

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(201);
    // labelAset dipilih, bukan merek.
    expect(logDetail(tx)).toBe("Meminjamkan ASET-001 kepada Pengguna Uji");
  });

  it("POST-11: menggunakan merek ketika label dan labelAset kosong", async () => {
    const tx = createTransactionMock(1);

    tx.peminjaman.create.mockResolvedValue({
      id: "loan-1",
      namaPeminjam: "Pengguna Uji",
      barang: {
        label: null,
        labelAset: null,
        merek: "Lenovo",
      },
    });

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(201);
    expect(logDetail(tx)).toBe("Meminjamkan Lenovo kepada Pengguna Uji");
  });

  it("POST-12: menggunakan barang sebagai label default", async () => {
    const tx = createTransactionMock(1);

    tx.peminjaman.create.mockResolvedValue({
      id: "loan-1",
      namaPeminjam: "Pengguna Uji",
      barang: {
        label: null,
        labelAset: null,
        merek: null,
      },
    });

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(201);
    expect(logDetail(tx)).toBe("Meminjamkan barang kepada Pengguna Uji");
  });


  it("POST-13: mengizinkan role TEKNISI memproses peminjaman", async () => {
    state.session = { id: "teknisi-1", role: "TEKNISI" };

    const tx = createTransactionMock(1);

    const response = await POST(
      postRequest(JSON.stringify(validPayload)),
    );

    expect(response.status).toBe(201);
    expect(tx.peminjaman.create).toHaveBeenCalledOnce();

    // Pelaku tercatat sebagai TEKNISI pada peminjaman dan log aktivitas.
    const createData = tx.peminjaman.create.mock.calls[0][0].data;
    expect(createData.userId).toBe("teknisi-1");
    expect(tx.logAktivitas.create.mock.calls[0][0].data.userId).toBe("teknisi-1");
  });


});

describe("GET - Filter, search, and pagination branches", () => {
  beforeEach(() => {
    state.session = { id: "operator", role: "ADMIN" };
    state.error = null;
    vi.clearAllMocks();
    state.prisma.peminjaman.findMany.mockResolvedValue([]);
    state.prisma.peminjaman.count.mockResolvedValue(0);
    state.prisma.$transaction.mockReset();
  });

  it("GET-04: menerapkan filter userId ketika parameter tersedia", async () => {
    const response = await GET(getRequest("?userId=user-1"));

    expect(response.status).toBe(200);
    // Hanya userId yang masuk ke where; tidak ada filter lain.
    expect(findManyArgs().where).toEqual({ userId: "user-1" });
    expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });

  it("GET-05: menerapkan filter status AKTIF dan SELESAI", async () => {
    for (const status of ["AKTIF", "SELESAI"]) {
      state.prisma.peminjaman.findMany.mockClear();
      state.prisma.peminjaman.count.mockClear();

      const response = await GET(getRequest(`?status=${status}`));

      expect(response.status).toBe(200);
      // where hanya berisi status; lateLoanFilter (jalur TERLAMBAT) tidak dipakai.
      expect(findManyArgs().where).toEqual({ status });
      expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({ where: { status } });
    }
    expect(lateLoanFilter).not.toHaveBeenCalled();
  });

  it("GET-06: menerapkan lateLoanFilter ketika status TERLAMBAT", async () => {
    const response = await GET(getRequest("?status=TERLAMBAT"));

    expect(response.status).toBe(200);
    expect(lateLoanFilter).toHaveBeenCalledOnce();
    expect(lateLoanFilter).toHaveBeenCalledWith(expect.any(Date));

    // Hasil lateLoanFilter dibungkus dalam AND; where.status tidak diset.
    expect(findManyArgs().where).toEqual({ AND: [{ status: "AKTIF" }] });
    expect(findManyArgs().where.status).toBeUndefined();
    expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({
      where: { AND: [{ status: "AKTIF" }] },
    });
  });

  it("GET-07: menerapkan pencarian ketika parameter search tersedia", async () => {
    const response = await GET(getRequest("?search=laptop"));

    expect(response.status).toBe(200);
    expect(findManyArgs().where).toEqual({ OR: searchFilter("laptop") });
    expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({
      where: { OR: searchFilter("laptop") },
    });
  });

  it("GET-08: menggunakan cursor ketika parameter cursor tersedia", async () => {
    // limit=2 dengan 3 baris: halaman berikutnya dimulai setelah cursor.
    state.prisma.peminjaman.findMany.mockResolvedValue([
      { id: "loan-a" },
      { id: "loan-b" },
      { id: "loan-c" },
    ]);
    state.prisma.peminjaman.count.mockResolvedValue(10);

    const response = await GET(getRequest("?cursor=loan-previous&limit=2"));

    const query = findManyArgs();
    expect(query.cursor).toEqual({ id: "loan-previous" });
    expect(query.skip).toBe(1);
    expect(query.take).toBe(3);

    // Hasil pagination: baris tambahan dibuang, nextCursor = id baris terakhir halaman.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        { id: "loan-a", terlambat: false },
        { id: "loan-b", terlambat: false },
      ],
      nextCursor: "loan-b",
      totalCount: 10,
    });
  });

  it("GET-09: menghapus data tambahan dan menentukan nextCursor", async () => {
    state.prisma.peminjaman.findMany.mockResolvedValue([
      { id: "loan-1" },
      { id: "loan-2" },
    ]);
    state.prisma.peminjaman.count.mockResolvedValue(5);

    const response = await GET(getRequest("?limit=1"));

    expect(findManyArgs().take).toBe(2);
    expect(response.status).toBe(200);
    // Baris tambahan (loan-2) tidak boleh muncul pada data.
    expect(await response.json()).toEqual({
      data: [{ id: "loan-1", terlambat: false }],
      nextCursor: "loan-1",
      totalCount: 5,
    });
  });

  it("GET-10: mempertahankan nextCursor null ketika data tidak melebihi limit", async () => {
    state.prisma.peminjaman.findMany.mockResolvedValue([
      { id: "loan-1" },
    ]);
    state.prisma.peminjaman.count.mockResolvedValue(1);

    const response = await GET(getRequest("?limit=2"));

    expect(findManyArgs().take).toBe(3);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ id: "loan-1", terlambat: false }],
      nextCursor: null,
      totalCount: 1,
    });
  });


  it("GET-11: memproses beberapa data dalam iterasi map", async () => {
    state.prisma.peminjaman.findMany.mockResolvedValue([
      { id: "loan-1" },
      { id: "loan-2" },
      { id: "loan-3" },
    ]);
    // Nilai terlambat tiap baris harus berasal dari isLoanLate untuk baris itu.
    vi.mocked(isLoanLate)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    const response = await GET(getRequest("?limit=5"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([
      { id: "loan-1", terlambat: false },
      { id: "loan-2", terlambat: true },
      { id: "loan-3", terlambat: false },
    ]);
    expect(body.nextCursor).toBeNull();

    // map memanggil isLoanLate untuk setiap baris dengan waktu `now` yang sama.
    expect(isLoanLate).toHaveBeenCalledTimes(3);
    const calls = vi.mocked(isLoanLate).mock.calls;
    expect(calls[0][0]).toEqual({ id: "loan-1" });
    expect(calls[1][0]).toEqual({ id: "loan-2" });
    expect(calls[2][0]).toEqual({ id: "loan-3" });
    expect(calls[0][1]).toBeInstanceOf(Date);
    expect(calls[1][1]).toBe(calls[0][1]);
    expect(calls[2][1]).toBe(calls[0][1]);
  });

  it("GET-12: mempertahankan seluruh data ketika jumlahnya sama dengan limit", async () => {
    state.prisma.peminjaman.findMany.mockResolvedValue([
      { id: "loan-1" },
      { id: "loan-2" },
    ]);
    state.prisma.peminjaman.count.mockResolvedValue(2);

    const response = await GET(getRequest("?limit=2"));

    expect(findManyArgs().take).toBe(3);
    expect(response.status).toBe(200);
    // Batas: jumlah baris sama dengan limit tidak memicu pop dan nextCursor.
    expect(await response.json()).toEqual({
      data: [
        { id: "loan-1", terlambat: false },
        { id: "loan-2", terlambat: false },
      ],
      nextCursor: null,
      totalCount: 2,
    });
  });


  it("GET-13: mempertahankan filter keterlambatan saat pencarian digunakan", async () => {
    const response = await GET(getRequest("?status=TERLAMBAT&search=laptop"));

    expect(response.status).toBe(200);
    // AND (keterlambatan) dan OR (pencarian) hidup berdampingan, tidak saling menimpa.
    expect(findManyArgs().where).toEqual({
      AND: [{ status: "AKTIF" }],
      OR: searchFilter("laptop"),
    });
    expect(state.prisma.peminjaman.count).toHaveBeenCalledWith({
      where: {
        AND: [{ status: "AKTIF" }],
        OR: searchFilter("laptop"),
      },
    });
  });


  it("GET-14: menolak limit query yang tidak valid", async () => {
    const response = await GET(getRequest("?limit=abc"));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Limit harus berupa bilangan bulat antara 1 dan 500",
    });
    expect(state.prisma.peminjaman.findMany).not.toHaveBeenCalled();
    expect(state.prisma.peminjaman.count).not.toHaveBeenCalled();
  });

});
