import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_SIZE_BYTES } from "@/lib/attachment-validation";
import { StorageError, StorageNotFoundError } from "@/lib/storage/types";

const { state } = vi.hoisted(() => ({
  state: {
    session: { id: "admin-1", role: "ADMIN" } as { id: string; role: string } | null,
    authError: null as Response | null,
    storage: {
      driver: "local" as const,
      putObject: vi.fn(),
      getObjectStream: vi.fn(),
      deleteObject: vi.fn(),
    },
    prisma: {
      pengeluaran: {
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      lampiranPengeluaran: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        updateMany: vi.fn(),
        delete: vi.fn(),
      },
      barang: {
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
      kelompokPembelian: {
        findUnique: vi.fn(),
        create: vi.fn(),
      },
      logAktivitas: {
        create: vi.fn(),
      },
      $transaction: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: state.prisma }));
vi.mock("@/lib/auth", () => ({
  checkApiAuth: vi.fn(async () => ({
    session: state.session,
    error: state.authError,
  })),
}));
vi.mock("@/lib/public-user", () => ({
  publicUserSelect: { id: true, name: true, email: true, role: true },
}));
vi.mock("@/lib/storage/index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage/index")>();
  return {
    ...actual,
    getAttachmentStorage: () => state.storage,
  };
});

import * as pengeluaranRoute from "@/app/api/pengeluaran/route";
import * as pengeluaranIdRoute from "@/app/api/pengeluaran/[id]/route";
import * as pengeluaranNotaRoute from "@/app/api/pengeluaran/[id]/nota/route";
import * as legacyNotaRoute from "@/app/api/pengeluaran/[id]/nota/[index]/route";
import * as pengeluaranExportRoute from "@/app/api/pengeluaran/export/route";
import * as lampiranRoute from "@/app/api/lampiran/[id]/route";
import * as barangInvoiceRoute from "@/app/api/barang/[id]/invoice/route";

const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8");
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const DOCX_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
const LEGACY_PDF_DATA_URL = `data:application/pdf;base64,${PDF_BYTES.toString("base64")}`;

function buildExpenseForm(files: File[] = [], overrides: Record<string, string> = {}) {
  const fd = new FormData();
  const base: Record<string, string> = {
    judul: "Pembelian Switch Lab",
    nominal: "2500000",
    tanggal: "2026-12-02",
    jenis: "PEMBELIAN_ASET",
    ...overrides,
  };
  for (const [k, v] of Object.entries(base)) fd.set(k, v);
  for (const f of files) fd.append("nota", f);
  return fd;
}

describe("Stage 2: Upload, Kompensasi, & Update Pengeluaran", () => {
  beforeEach(() => {
    state.session = { id: "admin-1", role: "ADMIN" };
    state.authError = null;
    vi.clearAllMocks();
    state.storage.putObject.mockImplementation(async (input) => ({
      driver: "local",
      key: input.key,
      sizeBytes: input.body.length,
    }));
    state.storage.deleteObject.mockResolvedValue(undefined);
    state.prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof state.prisma) => Promise<unknown>) => fn(state.prisma),
    );
    state.prisma.logAktivitas.create.mockResolvedValue({ id: "log-1" });
  });

  it("POST /api/pengeluaran mengunggah file valid ke storage dan menyimpan metadata tanpa Base64", async () => {
    interface SavedPengeluaranCreateData {
      id: string;
      judul: string;
      nominal: number;
      tanggal: Date;
      jenis: string;
      notaUrls: string[];
      lampiran: { create: Array<Record<string, unknown>> };
    }
    let savedData: SavedPengeluaranCreateData | null = null;
    state.prisma.pengeluaran.create.mockImplementation(async (q: { data: SavedPengeluaranCreateData }) => {
      savedData = q.data;
      return {
        id: q.data.id,
        judul: q.data.judul,
        nominal: q.data.nominal,
        tanggal: q.data.tanggal,
        jenis: q.data.jenis,
        notaUrls: q.data.notaUrls,
        createdAt: new Date("2026-12-02T00:00:00Z"),
        user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
        lampiran: q.data.lampiran.create.map((l: Record<string, unknown>) => ({
          ...l,
          createdAt: new Date("2026-12-02T00:00:00Z"),
        })),
      };
    });

    const file = new File([DOCX_BYTES], "nota-pembelian.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const res = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", {
        method: "POST",
        body: buildExpenseForm([file]),
      }),
    );

    expect(res.status).toBe(201);
    expect(state.storage.putObject).toHaveBeenCalledOnce();
    const captured = savedData as SavedPengeluaranCreateData | null;
    expect(captured?.notaUrls).toEqual([]);
    expect(captured?.lampiran.create).toHaveLength(1);
    expect(captured?.lampiran.create[0].mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(captured?.lampiran.create[0].sha256).toHaveLength(64);
    expect(state.prisma.logAktivitas.create).toHaveBeenCalledOnce();

    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("data:");
    expect(JSON.stringify(body)).not.toContain("storageKey");
    expect(JSON.stringify(body)).not.toContain("sha256");
    expect(body.lampiran).toHaveLength(1);
    expect(body.lampiran[0].url).toMatch(/^\/api\/lampiran\//);
    expect(body.lampiran[0].originalName).toBe("nota-pembelian.docx");
  });

  it("menolak file > 5 MB, > 5 file, MIME tidak cocok, dan magic bytes tidak cocok sebelum menyentuh storage/DB", async () => {
    const oversized = new File(
      [Buffer.concat([PDF_BYTES, Buffer.alloc(MAX_ATTACHMENT_SIZE_BYTES + 1 - PDF_BYTES.length)])],
      "besar.pdf",
      { type: "application/pdf" },
    );
    const rBig = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm([oversized]) }),
    );
    expect(rBig.status).toBe(400);

    const sixFiles = Array.from({ length: 6 }, (_, i) => new File([PDF_BYTES], `n${i}.pdf`, { type: "application/pdf" }));
    const rMany = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm(sixFiles) }),
    );
    expect(rMany.status).toBe(400);

    const badMime = new File([PDF_BYTES], "nota.pdf", { type: "image/png" });
    const rMime = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm([badMime]) }),
    );
    expect(rMime.status).toBe(400);

    const spoofed = new File([PDF_BYTES], "palsu.png", { type: "image/png" });
    const rSpoof = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm([spoofed]) }),
    );
    expect(rSpoof.status).toBe(400);

    expect(state.storage.putObject).not.toHaveBeenCalled();
    expect(state.prisma.pengeluaran.create).not.toHaveBeenCalled();
  });

  it("mengembalikan 500 dan membersihkan objek yang sudah diunggah jika upload storage gagal di tengah batch", async () => {
    state.storage.putObject
      .mockResolvedValueOnce({ driver: "local", key: "k1", sizeBytes: PDF_BYTES.length })
      .mockRejectedValueOnce(new StorageError("S3_PUT_FAILED", "disk full"));

    const files = [
      new File([PDF_BYTES], "a.pdf", { type: "application/pdf" }),
      new File([PNG_BYTES], "b.png", { type: "image/png" }),
    ];
    const res = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm(files) }),
    );

    expect(res.status).toBe(500);
    expect(state.storage.deleteObject).toHaveBeenCalledOnce();
    expect(state.prisma.pengeluaran.create).not.toHaveBeenCalled();
  });

  it("melakukan kompensasi deleteObject ketika storage sukses tetapi insert database gagal", async () => {
    state.prisma.pengeluaran.create.mockRejectedValueOnce(new Error("DB write error"));

    const file = new File([PDF_BYTES], "nota.pdf", { type: "application/pdf" });
    const res = await pengeluaranRoute.POST(
      new Request("http://localhost/api/pengeluaran", { method: "POST", body: buildExpenseForm([file]) }),
    );

    expect(res.status).toBe(500);
    expect(state.storage.putObject).toHaveBeenCalledOnce();
    expect(state.storage.deleteObject).toHaveBeenCalledOnce();
    expect(state.storage.deleteObject.mock.calls[0][0]).toBe(state.storage.putObject.mock.calls[0][0].key);
  });

  it("PUT /api/pengeluaran/[id] menghitung lampiran existing terhadap batas 5 file dan tidak merusak lampiran lama", async () => {
    state.prisma.pengeluaran.findUnique.mockResolvedValueOnce({
      id: "exp-1",
      notaUrls: [LEGACY_PDF_DATA_URL],
      lampiran: [{ id: "l1" }, { id: "l2" }, { id: "l3" }], // total existing = 4
    });

    const twoFiles = [
      new File([PDF_BYTES], "a.pdf", { type: "application/pdf" }),
      new File([PNG_BYTES], "b.png", { type: "image/png" }),
    ];
    const resOver = await pengeluaranIdRoute.PUT(
      new Request("http://localhost/api/pengeluaran/exp-1", {
        method: "PUT",
        body: buildExpenseForm(twoFiles),
      }),
      { params: Promise.resolve({ id: "exp-1" }) },
    );
    expect(resOver.status).toBe(400);
    expect(state.storage.putObject).not.toHaveBeenCalled();

    // Update tanpa file baru tidak mengubah lampiran/notaUrls
    let updatePayload: Record<string, unknown> | null = null;
    state.prisma.pengeluaran.update.mockImplementationOnce(
      async (q: { data: Record<string, unknown> }) => {
        updatePayload = q.data;
        return {
          id: "exp-1",
          ...q.data,
          notaUrls: [LEGACY_PDF_DATA_URL],
          lampiran: [],
          user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
        };
      },
    );
    const resKeep = await pengeluaranIdRoute.PUT(
      new Request("http://localhost/api/pengeluaran/exp-1", {
        method: "PUT",
        body: buildExpenseForm([]),
      }),
      { params: Promise.resolve({ id: "exp-1" }) },
    );
    expect(resKeep.status).toBe(200);
    const capturedUpdate = updatePayload as Record<string, unknown> | null;
    expect(capturedUpdate?.notaUrls).toBeUndefined();
    expect(capturedUpdate?.lampiran).toBeUndefined();
  });
});

describe("Stage 2: Download Streaming & Security (/api/lampiran/[id])", () => {
  beforeEach(() => {
    state.session = { id: "univ-1", role: "UNIVERSITAS" };
    state.authError = null;
    vi.clearAllMocks();
  });

  it("mengalirkan file (stream) untuk pengguna terautentikasi berhak dengan header keamanan & anti-injection", async () => {
    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce({
      id: "att-1",
      pengeluaranId: "exp-1",
      storageDriver: "local",
      storageKey: "pengeluaran/2026/12/exp-1/att-1.pdf",
      originalName: 'nota\r\n"evil".pdf',
      mimeType: "application/pdf",
      sizeBytes: PDF_BYTES.length,
      sha256: "abc",
      pengeluaran: { id: "exp-1" },
    });
    state.storage.getObjectStream.mockResolvedValueOnce({
      stream: Readable.from(PDF_BYTES),
      contentLength: PDF_BYTES.length,
    });

    const res = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-1"),
      { params: Promise.resolve({ id: "att-1" }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const cd = res.headers.get("Content-Disposition") ?? "";
    expect(cd).toContain("inline;");
    expect(cd).not.toMatch(/[\r\n]/);

    const downloaded = Buffer.from(await res.arrayBuffer());
    expect(downloaded.equals(PDF_BYTES)).toBe(true);
  });

  it("menolak pengguna belum login (401) dan role tidak berhak (403) sebelum menyentuh DB/storage", async () => {
    state.authError = Response.json({ error: "Unauthorized" }, { status: 401 });
    state.session = null;
    const r401 = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-1"),
      { params: Promise.resolve({ id: "att-1" }) },
    );
    expect(r401.status).toBe(401);

    state.authError = null;
    state.session = { id: "guest", role: "UNKNOWN" };
    const r403 = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-1"),
      { params: Promise.resolve({ id: "att-1" }) },
    );
    expect(r403.status).toBe(403);
    expect(state.prisma.lampiranPengeluaran.findUnique).not.toHaveBeenCalled();
    expect(state.storage.getObjectStream).not.toHaveBeenCalled();
  });

  it("mengembalikan 404 saat ID tidak ditemukan, relasi pengeluaran hilang, atau file fisik hilang di storage", async () => {
    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce(null);
    const rMissing = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/missing"),
      { params: Promise.resolve({ id: "missing" }) },
    );
    expect(rMissing.status).toBe(404);

    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce({
      id: "att-2",
      pengeluaranId: "exp-1",
      storageKey: "pengeluaran/2026/12/exp-1/att-2.pdf",
      originalName: "nota.pdf",
      mimeType: "application/pdf",
      sizeBytes: 10,
      pengeluaran: { id: "exp-1" },
    });
    state.storage.getObjectStream.mockRejectedValueOnce(new StorageNotFoundError("att-2"));
    const rNoFile = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-2"),
      { params: Promise.resolve({ id: "att-2" }) },
    );
    expect(rNoFile.status).toBe(404);
  });
});

describe("Stage 2: Delete Lampiran & Konsistensi (/api/lampiran/[id])", () => {
  beforeEach(() => {
    state.session = { id: "admin-1", role: "ADMIN" };
    state.authError = null;
    vi.clearAllMocks();
    state.storage.deleteObject.mockResolvedValue(undefined);
    state.prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof state.prisma) => Promise<unknown>) => fn(state.prisma),
    );
    state.prisma.lampiranPengeluaran.updateMany.mockResolvedValue({ count: 1 });
    state.prisma.lampiranPengeluaran.delete.mockResolvedValue({ id: "att-1" });
    state.prisma.logAktivitas.create.mockResolvedValue({ id: "log-del" });
  });

  it("ADMIN dapat menghapus lampiran, mencatat LogAktivitas, tanpa menghapus pengeluaran induk", async () => {
    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce({
      id: "att-1",
      pengeluaranId: "exp-1",
      storageKey: "pengeluaran/2026/12/exp-1/att-1.pdf",
      originalName: "nota.pdf",
      status: "PENDING_DELETE",
      deleteError: null,
      deleteRequestedAt: new Date(),
      pengeluaran: { id: "exp-1", judul: "Beli Kabel" },
    });

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-1", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-1" }) },
    );

    expect(res.status).toBe(200);
    expect(state.prisma.lampiranPengeluaran.updateMany).toHaveBeenCalledOnce();
    expect(state.storage.deleteObject).toHaveBeenCalledWith("pengeluaran/2026/12/exp-1/att-1.pdf");
    expect(state.prisma.lampiranPengeluaran.delete).toHaveBeenCalledWith({ where: { id: "att-1" } });
    expect(state.prisma.pengeluaran.delete).not.toHaveBeenCalled();
    expect(state.prisma.logAktivitas.create).toHaveBeenCalledOnce();
    expect(state.prisma.logAktivitas.create.mock.calls[0][0].data.detail).toContain("att-1");
  });

  it("menolak role non-ADMIN (403) dan mengembalikan 404 jika lampiran tidak ditemukan", async () => {
    for (const role of ["TEKNISI", "UNIVERSITAS"]) {
      state.session = { id: "u-1", role };
      const r = await lampiranRoute.DELETE(
        new Request("http://localhost/api/lampiran/att-1", { method: "DELETE" }),
        { params: Promise.resolve({ id: "att-1" }) },
      );
      expect(r.status).toBe(403);
    }
    expect(state.storage.deleteObject).not.toHaveBeenCalled();

    state.session = { id: "admin-1", role: "ADMIN" };
    state.prisma.lampiranPengeluaran.updateMany.mockResolvedValueOnce({ count: 0 });
    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce(null);
    const r404 = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/nope", { method: "DELETE" }),
      { params: Promise.resolve({ id: "nope" }) },
    );
    expect(r404.status).toBe(404);
  });

  it("menandai PENDING_DELETE dan tidak menghapus metadata DB apabila penghapusan di storage gagal", async () => {
    state.prisma.lampiranPengeluaran.findUnique.mockResolvedValueOnce({
      id: "att-1",
      pengeluaranId: "exp-1",
      storageKey: "pengeluaran/2026/12/exp-1/att-1.pdf",
      originalName: "nota.pdf",
      status: "PENDING_DELETE",
      deleteError: null,
      deleteRequestedAt: new Date(),
      pengeluaran: { id: "exp-1", judul: "Beli Kabel" },
    });
    state.storage.deleteObject.mockRejectedValue(new StorageError("S3_DELETE_FAILED", "timeout"));

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-1", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-1" }) },
    );

    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.retryable).toBe(true);
    expect(body.status).toBe("PENDING_DELETE");
    expect(JSON.stringify(body)).not.toContain("storageKey");
    expect(state.storage.deleteObject).toHaveBeenCalledTimes(2); // 1 + 1 retry
    expect(state.prisma.lampiranPengeluaran.delete).not.toHaveBeenCalled();
  });
});

describe("Stage 2: Read API, Invoice, Export & Legacy Base64 Compatibility", () => {
  beforeEach(() => {
    state.session = { id: "admin-1", role: "ADMIN" };
    state.authError = null;
    vi.clearAllMocks();
  });

  it("GET /api/pengeluaran, GET /api/pengeluaran/[id], dan GET /api/barang/[id]/invoice tidak membocorkan Base64 atau storageKey", async () => {
    const row = {
      id: "exp-1",
      judul: "Pengadaan Switch",
      nominal: 500000,
      tanggal: new Date("2026-12-02T00:00:00Z"),
      jenis: "PEMBELIAN_ASET",
      notaUrls: [LEGACY_PDF_DATA_URL],
      createdAt: new Date("2026-12-02T00:00:00Z"),
      user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
      lampiran: [
        {
          id: "att-1",
          pengeluaranId: "exp-1",
          storageKey: "pengeluaran/2026/12/exp-1/att-1.png",
          originalName: "struk.png",
          mimeType: "image/png",
          sizeBytes: 1234,
          sha256: "secret-hash",
          createdAt: new Date("2026-12-02T00:00:00Z"),
        },
      ],
    };

    state.prisma.pengeluaran.findMany.mockResolvedValueOnce([row]);
    state.prisma.pengeluaran.count.mockResolvedValueOnce(1);
    const listRes = await pengeluaranRoute.GET(new Request("http://localhost/api/pengeluaran"));
    const listJson = await listRes.json();
    expect(JSON.stringify(listJson)).not.toContain("data:application/pdf");
    expect(JSON.stringify(listJson)).not.toContain("storageKey");
    expect(listJson.data[0].lampiran).toHaveLength(2);
    expect(listJson.data[0].lampiran[0].url).toBe("/api/lampiran/att-1");
    expect(listJson.data[0].lampiran[1].url).toBe("/api/pengeluaran/exp-1/nota/0");
    expect(listJson.data[0].lampiran[1].isLegacy).toBe(true);

    state.prisma.pengeluaran.findUnique.mockResolvedValueOnce(row);
    const detailRes = await pengeluaranIdRoute.GET(
      new Request("http://localhost/api/pengeluaran/exp-1"),
      { params: Promise.resolve({ id: "exp-1" }) },
    );
    const detailJson = await detailRes.json();
    expect(JSON.stringify(detailJson)).not.toContain("data:application/pdf");
    expect(detailJson.lampiran).toHaveLength(2);

    state.prisma.barang.findUnique.mockResolvedValueOnce({
      id: "asset-1",
      label: "LAP-001",
      kategori: { nama: "Laptop" },
      ruangan: null,
      kelompokPembelian: { id: "kp-1", pengeluaran: [row] },
    });
    const invRes = await barangInvoiceRoute.GET(
      new Request("http://localhost/api/barang/asset-1/invoice"),
      { params: Promise.resolve({ id: "asset-1" }) },
    );
    const invJson = await invRes.json();
    expect(JSON.stringify(invJson)).not.toContain("data:application/pdf");
    expect(invJson.pengeluaran.lampiran).toHaveLength(2);
  });

  it("GET /api/pengeluaran/export menggunakan explicit select tanpa notaUrls dan menghasilkan CSV valid", async () => {
    state.prisma.pengeluaran.findMany.mockResolvedValueOnce([
      {
        id: "abcdef123456",
        tanggal: new Date("2026-12-02T00:00:00Z"),
        judul: "Beli Kabel",
        pembelianKe: 1,
        jenis: "MAINTENANCE",
        nominal: 150000,
        deskripsi: "Kabel LAN",
      },
    ]);

    const res = await pengeluaranExportRoute.GET(
      new Request("http://localhost/api/pengeluaran/export?format=csv"),
    );

    expect(res.status).toBe(200);
    const findArgs = state.prisma.pengeluaran.findMany.mock.calls[0][0];
    expect(findArgs.select).toBeDefined();
    expect(findArgs.select.notaUrls).toBeUndefined();
    expect(findArgs.select.lampiran).toBeUndefined();
    const csvText = await res.text();
    expect(csvText).toContain("Beli Kabel");
    expect(csvText).toContain("150000");
  });

  it("GET /api/pengeluaran/[id]/nota/[index] mengalirkan lampiran Base64 legacy secara terautentikasi tanpa mengubah DB", async () => {
    state.prisma.pengeluaran.findUnique.mockResolvedValueOnce({
      id: "exp-1",
      notaUrls: [LEGACY_PDF_DATA_URL],
    });
    const res = await legacyNotaRoute.GET(
      new Request("http://localhost/api/pengeluaran/exp-1/nota/0"),
      { params: Promise.resolve({ id: "exp-1", index: "0" }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.equals(PDF_BYTES)).toBe(true);
    expect(state.prisma.pengeluaran.update).not.toHaveBeenCalled();

    // Index di luar jangkauan -> 404
    state.prisma.pengeluaran.findUnique.mockResolvedValueOnce({
      id: "exp-1",
      notaUrls: [LEGACY_PDF_DATA_URL],
    });
    const r404 = await legacyNotaRoute.GET(
      new Request("http://localhost/api/pengeluaran/exp-1/nota/5"),
      { params: Promise.resolve({ id: "exp-1", index: "5" }) },
    );
    expect(r404.status).toBe(404);
  });

  it("POST /api/pengeluaran/[id]/nota menyimpan lampiran baru ke storage & mencatat LogAktivitas", async () => {
    state.prisma.pengeluaran.findUnique.mockResolvedValueOnce({
      id: "exp-1",
      judul: "Beli Kabel",
      notaUrls: [],
      lampiran: [],
    });
    state.prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof state.prisma) => Promise<unknown>) => fn(state.prisma),
    );
    state.prisma.pengeluaran.update.mockImplementationOnce(
      async (q: { data: { lampiran: { create: Array<Record<string, unknown>> } } }) => ({
        id: "exp-1",
        judul: "Beli Kabel",
        notaUrls: [],
        createdAt: new Date("2026-12-02T00:00:00Z"),
        user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
        lampiran: q.data.lampiran.create.map((l: Record<string, unknown>) => ({
          ...l,
          createdAt: new Date("2026-12-02T00:00:00Z"),
        })),
      }),
    );
    state.prisma.logAktivitas.create.mockResolvedValueOnce({ id: "log-upload" });

    const fd = new FormData();
    fd.append("nota", new File([PNG_BYTES], "nota-baru.png", { type: "image/png" }));
    const res = await pengeluaranNotaRoute.POST(
      new Request("http://localhost/api/pengeluaran/exp-1/nota", { method: "POST", body: fd }),
      { params: Promise.resolve({ id: "exp-1" }) },
    );

    expect(res.status).toBe(200);
    expect(state.storage.putObject).toHaveBeenCalledOnce();
    expect(state.prisma.logAktivitas.create).toHaveBeenCalledOnce();
    const json = await res.json();
    expect(json.lampiran).toHaveLength(1);
    expect(json.lampiran[0].url).toMatch(/^\/api\/lampiran\//);
  });
});
