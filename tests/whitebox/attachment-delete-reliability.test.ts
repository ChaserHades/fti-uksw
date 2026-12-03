import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageError, StorageNotFoundError } from "@/lib/storage/types";
import {
  LAMPIRAN_STATUS_ACTIVE,
  LAMPIRAN_STATUS_PENDING_DELETE,
  retryPendingAttachmentDeletions,
} from "@/lib/lampiran-service";

interface MemLampiran {
  id: string;
  pengeluaranId: string;
  storageDriver: string;
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  deleteRequestedAt: Date | null;
  deleteRequestedById: string | null;
  deleteError: string | null;
  deleteAttempts: number;
  createdAt: Date;
}

interface MemPengeluaran {
  id: string;
  judul: string;
  notaUrls: string[];
  createdAt: Date;
}

interface MemLog {
  aksi: string;
  entitas: string;
  entitasId: string;
  detail: string;
  userId: string;
}

const { harness } = vi.hoisted(() => ({
  harness: {
    session: { id: "admin-1", role: "ADMIN" } as { id: string; role: string } | null,
    authError: null as Response | null,
    objects: new Map<string, Buffer>(),
    pengeluaran: new Map<string, MemPengeluaran>(),
    lampiran: new Map<string, MemLampiran>(),
    logs: [] as MemLog[],
    failStorageDelete: false,
    failLogCreate: false,
    failFinalizeDelete: false,
    storageDeleteDelayMs: 0,
    storageDeleteCalls: 0,
    prisma: {} as Record<string, unknown>,
    storage: {} as Record<string, unknown>,
  },
}));

function matchesWhere(row: MemLampiran, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.pengeluaranId !== undefined && row.pengeluaranId !== where.pengeluaranId) return false;
  if (where.status !== undefined && row.status !== where.status) return false;
  if (where.deleteError !== undefined) {
    const cond = where.deleteError as { not?: null } | null;
    if (cond === null && row.deleteError !== null) return false;
    if (cond && typeof cond === "object" && cond.not === null && row.deleteError === null) return false;
  }
  if (where.deleteRequestedAt !== undefined) {
    const cond = where.deleteRequestedAt as { lte?: Date } | null;
    if (cond === null && row.deleteRequestedAt !== null) return false;
    if (cond && typeof cond === "object" && cond.lte) {
      if (!row.deleteRequestedAt || row.deleteRequestedAt.getTime() > cond.lte.getTime()) return false;
    }
  }
  if (Array.isArray(where.OR)) {
    const anyMatch = (where.OR as Record<string, unknown>[]).some((sub) => matchesWhere(row, sub));
    if (!anyMatch) return false;
  }
  return true;
}

function createTransactionalDb(
  lampiranMap: Map<string, MemLampiran>,
  pengeluaranMap: Map<string, MemPengeluaran>,
  logsArr: MemLog[],
) {
  return {
    lampiranPengeluaran: {
      findUnique: async (q: { where: { id: string }; include?: { pengeluaran?: unknown } }) => {
        const row = lampiranMap.get(q.where.id);
        if (!row) return null;
        const parent = pengeluaranMap.get(row.pengeluaranId) ?? null;
        return {
          ...row,
          ...(q.include?.pengeluaran ? { pengeluaran: parent ? { id: parent.id, judul: parent.judul } : null } : {}),
        };
      },
      findMany: async (q: { where?: Record<string, unknown>; take?: number }) => {
        const rows = [...lampiranMap.values()].filter((r) => matchesWhere(r, q.where));
        return typeof q.take === "number" ? rows.slice(0, q.take) : rows;
      },
      updateMany: async (q: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const [id, row] of lampiranMap.entries()) {
          if (matchesWhere(row, q.where)) {
            const next = { ...row };
            for (const [k, v] of Object.entries(q.data)) {
              if (k === "deleteAttempts" && v && typeof v === "object" && "increment" in v) {
                next.deleteAttempts += (v as { increment: number }).increment;
              } else {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (next as any)[k] = v;
              }
            }
            lampiranMap.set(id, next);
            count++;
          }
        }
        return { count };
      },
      delete: async (q: { where: { id: string } }) => {
        if (harness.failFinalizeDelete) {
          const err = new Error("Simulated DB finalize failure") as Error & { code?: string };
          err.code = "P1001";
          throw err;
        }
        const row = lampiranMap.get(q.where.id);
        if (!row) {
          const err = new Error("Record not found") as Error & { code?: string };
          err.code = "P2025";
          throw err;
        }
        lampiranMap.delete(q.where.id);
        return row;
      },
    },
    pengeluaran: {
      findUnique: async (q: { where: { id: string }; include?: { lampiran?: { where?: Record<string, unknown> } } }) => {
        const p = pengeluaranMap.get(q.where.id);
        if (!p) return null;
        const atts = [...lampiranMap.values()]
          .filter((a) => a.pengeluaranId === p.id)
          .filter((a) => matchesWhere(a, q.include?.lampiran?.where));
        return {
          ...p,
          user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
          lampiran: atts,
        };
      },
      findUniqueOrThrow: async (q: { where: { id: string }; include?: { lampiran?: { where?: Record<string, unknown> } } }) => {
        const p = pengeluaranMap.get(q.where.id);
        if (!p) throw new Error("Not found");
        const atts = [...lampiranMap.values()]
          .filter((a) => a.pengeluaranId === p.id)
          .filter((a) => matchesWhere(a, q.include?.lampiran?.where));
        return {
          ...p,
          user: { id: "admin-1", name: "Admin", email: "admin@fti.local", role: "ADMIN" },
          lampiran: atts,
        };
      },
      delete: async (q: { where: { id: string } }) => {
        const p = pengeluaranMap.get(q.where.id);
        if (!p) {
          const err = new Error("Not found") as Error & { code?: string };
          err.code = "P2025";
          throw err;
        }
        pengeluaranMap.delete(q.where.id);
        for (const [id, row] of lampiranMap.entries()) {
          if (row.pengeluaranId === q.where.id) lampiranMap.delete(id);
        }
        return p;
      },
    },
    logAktivitas: {
      create: async (q: { data: MemLog }) => {
        if (harness.failLogCreate) {
          throw new Error("Simulated LogAktivitas insert failure");
        }
        logsArr.push(q.data);
        return { id: `log-${logsArr.length}`, ...q.data };
      },
    },
  };
}

// Atomic in-memory transaction with rollback & row-lock serialization matching PostgreSQL
let txQueue: Promise<unknown> = Promise.resolve();
Object.assign(harness.prisma, {
  ...createTransactionalDb(harness.lampiran, harness.pengeluaran, harness.logs),
  $transaction: async <T>(fn: (tx: ReturnType<typeof createTransactionalDb>) => Promise<T>): Promise<T> => {
    const run = async (): Promise<T> => {
      const snapLampiran = new Map<string, MemLampiran>();
      for (const [k, v] of harness.lampiran.entries()) snapLampiran.set(k, { ...v });
      const snapPengeluaran = new Map<string, MemPengeluaran>();
      for (const [k, v] of harness.pengeluaran.entries()) snapPengeluaran.set(k, { ...v });
      const snapLogs = [...harness.logs];

      const tx = createTransactionalDb(snapLampiran, snapPengeluaran, snapLogs);
      const result = await fn(tx);

      // Commit snapshot back to live maps
      harness.lampiran.clear();
      for (const [k, v] of snapLampiran.entries()) harness.lampiran.set(k, v);
      harness.pengeluaran.clear();
      for (const [k, v] of snapPengeluaran.entries()) harness.pengeluaran.set(k, v);
      harness.logs.splice(0, harness.logs.length, ...snapLogs);
      return result;
    };
    const next = txQueue.then(run, run);
    txQueue = next.catch(() => {});
    return next;
  },
});

Object.assign(harness.storage, {
  driver: "local",
  putObject: async (input: { key: string; body: Buffer }) => {
    harness.objects.set(input.key, input.body);
    return { driver: "local", key: input.key, sizeBytes: input.body.length };
  },
  getObjectStream: async (key: string) => {
    const buf = harness.objects.get(key);
    if (!buf) throw new StorageNotFoundError(key);
    return { stream: Readable.from(buf), contentLength: buf.length };
  },
  deleteObject: async (key: string) => {
    harness.storageDeleteCalls++;
    if (harness.storageDeleteDelayMs > 0) {
      await new Promise((r) => setTimeout(r, harness.storageDeleteDelayMs));
    }
    if (harness.failStorageDelete) {
      throw new StorageError("S3_DELETE_FAILED", "Simulated storage outage");
    }
    // Idempotent: succeeds even when key is already absent
    harness.objects.delete(key);
  },
});

vi.mock("@/lib/prisma", () => ({ prisma: harness.prisma }));
vi.mock("@/lib/auth", () => ({
  checkApiAuth: vi.fn(async () => ({
    session: harness.session,
    error: harness.authError,
  })),
}));
vi.mock("@/lib/public-user", () => ({
  publicUserSelect: { id: true, name: true, email: true, role: true },
}));
vi.mock("@/lib/storage/index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage/index")>();
  return {
    ...actual,
    getAttachmentStorage: () => harness.storage,
  };
});

import * as lampiranRoute from "@/app/api/lampiran/[id]/route";
import * as cleanupRoute from "@/app/api/lampiran/cleanup/route";
import * as pengeluaranIdRoute from "@/app/api/pengeluaran/[id]/route";
import * as pengeluaranNotaRoute from "@/app/api/pengeluaran/[id]/nota/route";

const PDF_BYTES = Buffer.from("%PDF-1.7\nreliable-delete-test\n", "utf8");

function seedAttachment(id = "att-1", pengeluaranId = "exp-1", judul = "Pembelian Switch") {
  if (!harness.pengeluaran.has(pengeluaranId)) {
    harness.pengeluaran.set(pengeluaranId, {
      id: pengeluaranId,
      judul,
      notaUrls: [],
      createdAt: new Date("2026-12-02T00:00:00Z"),
    });
  }
  const storageKey = `pengeluaran/2026/12/${pengeluaranId}/${id}.pdf`;
  harness.objects.set(storageKey, PDF_BYTES);
  harness.lampiran.set(id, {
    id,
    pengeluaranId,
    storageDriver: "local",
    storageKey,
    originalName: `${id}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: PDF_BYTES.length,
    sha256: "a".repeat(64),
    status: LAMPIRAN_STATUS_ACTIVE,
    deleteRequestedAt: null,
    deleteRequestedById: null,
    deleteError: null,
    deleteAttempts: 0,
    createdAt: new Date("2026-12-02T00:00:00Z"),
  });
  return storageKey;
}

describe("Attachment Delete Reliability — 10 Skenario Wajib", () => {
  beforeEach(() => {
    harness.session = { id: "admin-1", role: "ADMIN" };
    harness.authError = null;
    harness.objects.clear();
    harness.pengeluaran.clear();
    harness.lampiran.clear();
    harness.logs.splice(0, harness.logs.length);
    harness.failStorageDelete = false;
    harness.failLogCreate = false;
    harness.failFinalizeDelete = false;
    harness.storageDeleteDelayMs = 0;
    harness.storageDeleteCalls = 0;
    // Re-bind top-level prisma methods onto live maps
    Object.assign(harness.prisma, createTransactionalDb(harness.lampiran, harness.pengeluaran, harness.logs));
  });

  it("Skenario 1: Penghapusan object dan metadata berhasil penuh", async () => {
    const key = seedAttachment("att-1", "exp-1");

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-1", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ deleted: true, id: "att-1", pengeluaranId: "exp-1", retried: false });
    expect(JSON.stringify(body)).not.toContain(key);
    expect(harness.objects.has(key)).toBe(false);
    expect(harness.lampiran.has("att-1")).toBe(false);
    expect(harness.pengeluaran.has("exp-1")).toBe(true);
    expect(harness.logs).toHaveLength(1);
    expect(harness.logs[0].aksi).toBe("DELETE");
  });

  it("Skenario 2: Storage gagal menghapus object -> ditandai PENDING_DELETE, disembunyikan dari baca, & dapat di-retry", async () => {
    const key = seedAttachment("att-2", "exp-1");
    harness.failStorageDelete = true;

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-2", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-2" }) },
    );

    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.retryable).toBe(true);
    expect(body.code).toBe("STORAGE_DELETE_FAILED");
    expect(body.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);
    expect(JSON.stringify(body)).not.toContain(key);

    // Metadata tetap ada dengan status PENDING_DELETE agar storageKey tidak hilang
    const row = harness.lampiran.get("att-2");
    expect(row?.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);
    expect(row?.deleteError).toBe("STORAGE_DELETE_FAILED:S3_DELETE_FAILED");
    expect(row?.deleteAttempts).toBe(1);
    expect(harness.objects.has(key)).toBe(true);

    // Pengguna tidak lagi melihat lampiran PENDING_DELETE
    const getFileRes = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-2"),
      { params: Promise.resolve({ id: "att-2" }) },
    );
    expect(getFileRes.status).toBe(404);

    const getExpRes = await pengeluaranIdRoute.GET(
      new Request("http://localhost/api/pengeluaran/exp-1"),
      { params: Promise.resolve({ id: "exp-1" }) },
    );
    expect((await getExpRes.json()).lampiran).toHaveLength(0);
  });

  it("Skenario 3: Storage berhasil menghapus object, tetapi finalisasi DB gagal -> tetap PENDING_DELETE (bukan broken ACTIVE)", async () => {
    const key = seedAttachment("att-3", "exp-1");
    harness.failFinalizeDelete = true;

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-3", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-3" }) },
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.retryable).toBe(true);
    expect(body.code).toBe("DB_FINALIZE_FAILED");
    expect(body.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);

    // Object fisik sudah hilang, metadata masih PENDING_DELETE dengan deleteError
    expect(harness.objects.has(key)).toBe(false);
    const row = harness.lampiran.get("att-3");
    expect(row?.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);
    expect(row?.deleteError).toBe("DB_FINALIZE_FAILED:P1001");
    expect(harness.logs).toHaveLength(1);

    // GET tidak pernah menganggap lampiran aktif
    const getFileRes = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-3"),
      { params: Promise.resolve({ id: "att-3" }) },
    );
    expect(getFileRes.status).toBe(404);
  });

  it("Skenario 4: Pencatatan LogAktivitas gagal -> seluruh Fase 1 rollback, status tetap ACTIVE, file fisik utuh", async () => {
    const key = seedAttachment("att-4", "exp-1");
    harness.failLogCreate = true;

    const res = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-4", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-4" }) },
    );

    expect(res.status).toBe(500);
    // Storage TIDAK pernah disentuh
    expect(harness.storageDeleteCalls).toBe(0);
    expect(harness.objects.has(key)).toBe(true);
    // Metadata kembali ACTIVE & 0 log tercipta
    const row = harness.lampiran.get("att-4");
    expect(row?.status).toBe(LAMPIRAN_STATUS_ACTIVE);
    expect(row?.deleteAttempts).toBe(0);
    expect(row?.deleteRequestedAt).toBeNull();
    expect(harness.logs).toHaveLength(0);

    // File masih bisa diakses normal (200)
    const getRes = await lampiranRoute.GET(
      new Request("http://localhost/api/lampiran/att-4"),
      { params: Promise.resolve({ id: "att-4" }) },
    );
    expect(getRes.status).toBe(200);
  });

  it("Skenario 5: Proses retry dijalankan setelah kegagalan sebelumnya (storage pulih) -> bersih tuntas tanpa log ganda", async () => {
    const key = seedAttachment("att-5", "exp-1");
    harness.failStorageDelete = true;

    const first = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-5", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-5" }) },
    );
    expect(first.status).toBe(502);
    expect(harness.logs).toHaveLength(1);
    expect(harness.objects.has(key)).toBe(true);

    // Storage pulih -> jalankan cleanup endpoint (ADMIN)
    harness.failStorageDelete = false;
    const cleanupRes = await cleanupRoute.POST(
      new Request("http://localhost/api/lampiran/cleanup", { method: "POST" }),
    );
    expect(cleanupRes.status).toBe(200);
    const summary = await cleanupRes.json();
    expect(summary).toMatchObject({ scanned: 1, deleted: 1, failed: 0, skipped: 0 });
    expect(JSON.stringify(summary)).not.toContain(key);

    // File & metadata benar-benar bersih, LogAktivitas tetap 1 (tidak ganda)
    expect(harness.objects.has(key)).toBe(false);
    expect(harness.lampiran.has("att-5")).toBe(false);
    expect(harness.logs).toHaveLength(1);
  });

  it("Skenario 6: Object sudah tidak ada ketika retry dilakukan (idempotent) -> finalisasi DB selesai bersih", async () => {
    const key = seedAttachment("att-6", "exp-1");
    harness.failFinalizeDelete = true;

    // Fase 2 hapus file fisik, Fase 3 gagal
    const first = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-6", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-6" }) },
    );
    expect(first.status).toBe(500);
    expect(harness.objects.has(key)).toBe(false);
    expect(harness.lampiran.get("att-6")?.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);

    // DB pulih, file sudah tidak ada -> retry via DELETE /api/lampiran/[id] maupun helper
    harness.failFinalizeDelete = false;
    const retryRes = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-6", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-6" }) },
    );
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ deleted: true, id: "att-6", retried: true });
    expect(harness.lampiran.has("att-6")).toBe(false);
    expect(harness.logs).toHaveLength(1); // tidak ada log duplikat

    // Retry batch lanjutan setelah bersih -> 0 scanned (idempotent)
    const batch = await retryPendingAttachmentDeletions({
      prismaClient: harness.prisma,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      storage: harness.storage as any,
    });
    expect(batch).toMatchObject({ scanned: 0, deleted: 0, failed: 0 });
  });

  it("Skenario 7: Dua request hapus bersamaan (concurrent delete) -> hanya 1 sukses, 1 ditolak (409), 1 log", async () => {
    const key = seedAttachment("att-7", "exp-1");
    harness.storageDeleteDelayMs = 40;

    const [r1, r2] = await Promise.all([
      lampiranRoute.DELETE(
        new Request("http://localhost/api/lampiran/att-7", { method: "DELETE" }),
        { params: Promise.resolve({ id: "att-7" }) },
      ),
      lampiranRoute.DELETE(
        new Request("http://localhost/api/lampiran/att-7", { method: "DELETE" }),
        { params: Promise.resolve({ id: "att-7" }) },
      ),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    expect(harness.objects.has(key)).toBe(false);
    expect(harness.lampiran.has("att-7")).toBe(false);
    expect(harness.logs).toHaveLength(1);
    expect(harness.storageDeleteCalls).toBe(1);
  });

  it("Skenario 8: Pengguna belum login (unauthenticated) ditolak 401 tanpa menyentuh DB/storage", async () => {
    const key = seedAttachment("att-8", "exp-1");
    harness.session = null;
    harness.authError = Response.json({ error: "Unauthorized" }, { status: 401 });

    const r1 = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/att-8", { method: "DELETE" }),
      { params: Promise.resolve({ id: "att-8" }) },
    );
    const r2 = await pengeluaranNotaRoute.DELETE(
      new Request("http://localhost/api/pengeluaran/exp-1/nota", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: "att-8" }),
      }),
      { params: Promise.resolve({ id: "exp-1" }) },
    );
    const r3 = await cleanupRoute.POST(
      new Request("http://localhost/api/lampiran/cleanup", { method: "POST" }),
    );

    expect([r1.status, r2.status, r3.status]).toEqual([401, 401, 401]);
    expect(harness.storageDeleteCalls).toBe(0);
    expect(harness.objects.has(key)).toBe(true);
    expect(harness.lampiran.get("att-8")?.status).toBe(LAMPIRAN_STATUS_ACTIVE);
  });

  it("Skenario 9: Role selain ADMIN (TEKNISI, UNIVERSITAS) ditolak 403 tanpa menyentuh DB/storage", async () => {
    const key = seedAttachment("att-9", "exp-1");

    for (const role of ["TEKNISI", "UNIVERSITAS"]) {
      harness.session = { id: `user-${role}`, role };

      const r1 = await lampiranRoute.DELETE(
        new Request("http://localhost/api/lampiran/att-9", { method: "DELETE" }),
        { params: Promise.resolve({ id: "att-9" }) },
      );
      const r2 = await pengeluaranNotaRoute.DELETE(
        new Request("http://localhost/api/pengeluaran/exp-1/nota", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attachmentId: "att-9" }),
        }),
        { params: Promise.resolve({ id: "exp-1" }) },
      );
      const r3 = await cleanupRoute.POST(
        new Request("http://localhost/api/lampiran/cleanup", { method: "POST" }),
      );

      expect([r1.status, r2.status, r3.status]).toEqual([403, 403, 403]);
    }

    expect(harness.storageDeleteCalls).toBe(0);
    expect(harness.objects.has(key)).toBe(true);
    expect(harness.lampiran.get("att-9")?.status).toBe(LAMPIRAN_STATUS_ACTIVE);
  });

  it("Skenario 10: ADMIN menghapus lampiran milik resource tidak sesuai / tidak ditemukan -> 404 tanpa efek samping", async () => {
    seedAttachment("att-A", "exp-A", "Pengeluaran A");
    const keyB = seedAttachment("att-B", "exp-B", "Pengeluaran B");

    // ADMIN mencoba menghapus att-B lewat endpoint /api/pengeluaran/exp-A/nota
    const rMismatch = await pengeluaranNotaRoute.DELETE(
      new Request("http://localhost/api/pengeluaran/exp-A/nota", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: "att-B" }),
      }),
      { params: Promise.resolve({ id: "exp-A" }) },
    );
    expect(rMismatch.status).toBe(404);

    // ADMIN mencoba menghapus via URL /api/lampiran/att-B melalui exp-A
    const rMismatchUrl = await pengeluaranNotaRoute.DELETE(
      new Request("http://localhost/api/pengeluaran/exp-A/nota", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/api/lampiran/att-B" }),
      }),
      { params: Promise.resolve({ id: "exp-A" }) },
    );
    expect(rMismatchUrl.status).toBe(404);

    // ADMIN mencoba menghapus ID lampiran yang tidak ada
    const rMissing = await lampiranRoute.DELETE(
      new Request("http://localhost/api/lampiran/does-not-exist", { method: "DELETE" }),
      { params: Promise.resolve({ id: "does-not-exist" }) },
    );
    expect(rMissing.status).toBe(404);

    // att-B dan file fisiknya 100% utuh
    expect(harness.storageDeleteCalls).toBe(0);
    expect(harness.objects.has(keyB)).toBe(true);
    expect(harness.lampiran.get("att-B")?.status).toBe(LAMPIRAN_STATUS_ACTIVE);
    expect(harness.logs).toHaveLength(0);
  });

  it("Bonus: DELETE /api/pengeluaran/[id] menahan penghapusan Pengeluaran jika storage gagal agar metadata tidak ter-cascade", async () => {
    const key1 = seedAttachment("att-p1", "exp-del", "Pengeluaran Multi");
    const key2 = seedAttachment("att-p2", "exp-del", "Pengeluaran Multi");
    harness.failStorageDelete = true;

    const rFail = await pengeluaranIdRoute.DELETE(
      new Request("http://localhost/api/pengeluaran/exp-del", { method: "DELETE" }),
      { params: Promise.resolve({ id: "exp-del" }) },
    );
    expect(rFail.status).toBe(502);
    // Pengeluaran masih ada, kedua lampiran ditandai PENDING_DELETE agar dapat di-retry
    expect(harness.pengeluaran.has("exp-del")).toBe(true);
    expect(harness.lampiran.get("att-p1")?.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);
    expect(harness.lampiran.get("att-p2")?.status).toBe(LAMPIRAN_STATUS_PENDING_DELETE);
    expect(harness.objects.has(key1)).toBe(true);
    expect(harness.objects.has(key2)).toBe(true);

    // Setelah storage pulih, retry DELETE /api/pengeluaran/exp-del menyelesaikan semuanya secara bersih
    harness.failStorageDelete = false;
    const rOk = await pengeluaranIdRoute.DELETE(
      new Request("http://localhost/api/pengeluaran/exp-del", { method: "DELETE" }),
      { params: Promise.resolve({ id: "exp-del" }) },
    );
    expect(rOk.status).toBe(200);
    expect(harness.pengeluaran.has("exp-del")).toBe(false);
    expect(harness.lampiran.size).toBe(0);
    expect(harness.objects.has(key1)).toBe(false);
    expect(harness.objects.has(key2)).toBe(false);
    expect(harness.logs).toHaveLength(1);
  });
});
