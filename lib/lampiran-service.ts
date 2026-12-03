import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ValidatedAttachment } from "@/lib/attachment-validation";
import {
  buildAttachmentStorageKey,
  getAttachmentStorage,
  StorageError,
  type AttachmentStorage,
} from "@/lib/storage/index";

export const LAMPIRAN_STATUS_ACTIVE = "ACTIVE" as const;
export const LAMPIRAN_STATUS_PENDING_DELETE = "PENDING_DELETE" as const;
export type LampiranStatus =
  | typeof LAMPIRAN_STATUS_ACTIVE
  | typeof LAMPIRAN_STATUS_PENDING_DELETE;

const DEFAULT_PENDING_DELETE_STALE_MS = 60_000;

const READ_ROLES = new Set(["ADMIN", "TEKNISI", "UNIVERSITAS"]);
const MUTATE_ROLES = new Set(["ADMIN"]);

const INLINE_SAFE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export interface LampiranRecord {
  id: string;
  pengeluaranId: string;
  storageDriver?: string;
  storageKey?: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  uploadedById?: string | null;
  status?: string;
  createdAt: Date | string;
}

export interface PublicLampiran {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
  isLegacy: boolean;
  legacyIndex?: number;
}

export const lampiranPublicSelect = {
  id: true,
  pengeluaranId: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  createdAt: true,
} as const;

export const lampiranActiveInclude = {
  where: { status: LAMPIRAN_STATUS_ACTIVE },
  select: lampiranPublicSelect,
  orderBy: { createdAt: "asc" as const },
} as const;

export const lampiranActiveIdInclude = {
  where: { status: LAMPIRAN_STATUS_ACTIVE },
  select: { id: true },
} as const;

export function canReadPengeluaran(role: string | null | undefined): boolean {
  return Boolean(role && READ_ROLES.has(role));
}

export function canMutatePengeluaran(role: string | null | undefined): boolean {
  return Boolean(role && MUTATE_ROLES.has(role));
}

/**
 * Sanitasi nama file agar aman dari Content-Disposition header injection (CRLF, kutip, path).
 */
export function buildSafeContentDisposition(
  originalName: string,
  mimeType: string,
  forceDownload = false,
): string {
  const cleaned = originalName
    .replace(/[\r\n\x00-\x1f\x7f]/g, "")
    .replace(/[\\/]/g, "_")
    .replace(/[";]/g, "_")
    .trim()
    .slice(0, 200) || "lampiran";

  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_") || "lampiran";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const disposition = !forceDownload && INLINE_SAFE_MIMES.has(mimeType) ? "inline" : "attachment";
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function buildStreamingFileResponse(
  stream: Readable,
  opts: {
    mimeType: string;
    originalName: string;
    contentLength?: number;
    forceDownload?: boolean;
  },
): Response {
  const headers = new Headers({
    "Content-Type": opts.mimeType || "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Content-Disposition": buildSafeContentDisposition(
      opts.originalName,
      opts.mimeType,
      opts.forceDownload ?? false,
    ),
  });
  if (typeof opts.contentLength === "number" && opts.contentLength >= 0) {
    headers.set("Content-Length", String(opts.contentLength));
  }

  const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
  return new Response(webStream, { status: 200, headers });
}

export interface DecodedLegacyNota {
  buffer: Buffer;
  mimeType: string;
  extension: string;
}

/**
 * Mendekode entri Base64 Data URL legacy secara aman untuk streaming terautentikasi.
 * Menolak format selain data:<allowed-mime>;base64,...
 */
export function decodeLegacyNotaDataUrl(rawUrl: string): DecodedLegacyNota | null {
  if (typeof rawUrl !== "string") return null;
  const match = rawUrl.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  const mimeType = match[1].trim().toLowerCase();
  const ext = MIME_TO_EXT[mimeType];
  if (!ext) return null;
  const b64 = match[2].replace(/\s+/g, "");
  const buffer = Buffer.from(b64, "base64");
  if (buffer.length === 0) return null;
  return { buffer, mimeType, extension: ext };
}

function summarizeLegacyNota(
  pengeluaranId: string,
  rawUrl: string,
  index: number,
  createdAtIso: string,
): PublicLampiran | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;

  let mimeType = "application/octet-stream";
  let ext = "bin";
  let sizeBytes = 0;

  if (rawUrl.startsWith("data:")) {
    const m = rawUrl.match(/^data:([^;]+);base64,/);
    if (m) {
      mimeType = m[1].trim().toLowerCase();
      ext = MIME_TO_EXT[mimeType] ?? "bin";
      const payloadLen = rawUrl.length - m[0].length;
      const padding = rawUrl.endsWith("==") ? 2 : rawUrl.endsWith("=") ? 1 : 0;
      sizeBytes = Math.max(0, Math.floor((payloadLen * 3) / 4) - padding);
    }
  } else {
    const parsedExt = rawUrl.split(".").pop()?.toLowerCase() ?? "";
    if (parsedExt === "pdf") {
      mimeType = "application/pdf";
      ext = "pdf";
    } else if (["jpg", "jpeg"].includes(parsedExt)) {
      mimeType = "image/jpeg";
      ext = "jpg";
    } else if (parsedExt === "png") {
      mimeType = "image/png";
      ext = "png";
    } else if (parsedExt === "gif") {
      mimeType = "image/gif";
      ext = "gif";
    } else if (parsedExt === "webp") {
      mimeType = "image/webp";
      ext = "webp";
    } else if (parsedExt === "doc") {
      mimeType = "application/msword";
      ext = "doc";
    } else if (parsedExt === "docx") {
      mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      ext = "docx";
    }
  }

  return {
    id: `legacy-${index}`,
    originalName: `Nota Lama #${index + 1}.${ext}`,
    mimeType,
    sizeBytes,
    createdAt: createdAtIso,
    url: `/api/pengeluaran/${pengeluaranId}/nota/${index}`,
    isLegacy: true,
    legacyIndex: index,
  };
}

/**
 * Mengubah record Pengeluaran dari Prisma menjadi bentuk respons API yang aman:
 * - Menghilangkan seluruh string Base64 dari `notaUrls`
 * - Menghilangkan field internal `storageKey` dan `sha256`
 * - Menggabungkan lampiran baru (`LampiranPengeluaran`) dan lampiran legacy via endpoint terautentikasi
 */
export function serializePengeluaranResponse<
  T extends {
    id: string;
    createdAt?: Date | string;
    notaUrls?: string[];
    lampiran?: LampiranRecord[];
  },
>(record: T): Omit<T, "lampiran" | "notaUrls"> & { lampiran: PublicLampiran[]; notaUrls: string[] } {
  const createdAtIso =
    record.createdAt instanceof Date
      ? record.createdAt.toISOString()
      : typeof record.createdAt === "string"
        ? record.createdAt
        : new Date().toISOString();

  const modernItems: PublicLampiran[] = (record.lampiran ?? [])
    .filter((item) => !item.status || item.status === LAMPIRAN_STATUS_ACTIVE)
    .map((item) => ({
      id: item.id,
      originalName: item.originalName,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      createdAt:
        item.createdAt instanceof Date ? item.createdAt.toISOString() : String(item.createdAt),
      url: `/api/lampiran/${item.id}`,
      isLegacy: false,
    }));

  const legacyItems: PublicLampiran[] = [];
  if (Array.isArray(record.notaUrls)) {
    record.notaUrls.forEach((rawUrl, idx) => {
      const summary = summarizeLegacyNota(record.id, rawUrl, idx, createdAtIso);
      if (summary) legacyItems.push(summary);
    });
  }

  const lampiran = [...modernItems, ...legacyItems];
  const { lampiran: _dropLampiran, notaUrls: _dropNotaUrls, ...rest } = record;
  return {
    ...rest,
    lampiran,
    // Tetap menyediakan array URL aman (tanpa Base64) demi kompatibilitas consumer lama
    notaUrls: lampiran.map((item) => item.url),
  };
}

export async function deleteStorageObjectWithRetry(
  storage: AttachmentStorage,
  key: string,
  maxAttempts = 2,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await storage.deleteObject(key);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export interface StagedUpload {
  id: string;
  storageDriver: string;
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * Mengunggah kumpulan file tervalidasi ke Storage Adapter dengan pembersihan otomatis
 * (kompensasi) apabila salah satu unggahan di tengah batch gagal.
 */
export async function stageAttachmentsToStorage(
  pengeluaranId: string,
  files: readonly ValidatedAttachment[],
  storage: AttachmentStorage = getAttachmentStorage(),
): Promise<StagedUpload[]> {
  const staged: StagedUpload[] = [];
  try {
    for (const file of files) {
      const id = randomUUID();
      const storageKey = buildAttachmentStorageKey({
        pengeluaranId,
        attachmentId: id,
        extension: file.extension,
      });
      await storage.putObject({
        key: storageKey,
        body: file.buffer,
        contentType: file.mimeType,
        metadata: {
          pengeluaranId,
          attachmentId: id,
          sha256: file.sha256,
        },
      });
      staged.push({
        id,
        storageDriver: storage.driver,
        storageKey,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      });
    }
    return staged;
  } catch (err) {
    await compensateUploadedObjects(
      staged.map((s) => s.storageKey),
      storage,
    );
    throw err;
  }
}

/**
 * Menghapus objek yang sudah telanjur diunggah ke storage jika operasi database gagal.
 * Kegagalan kompensasi dicatat secara aman tanpa membocorkan credential atau isi file.
 */
export async function compensateUploadedObjects(
  keys: readonly string[],
  storage: AttachmentStorage = getAttachmentStorage(),
): Promise<void> {
  for (const key of keys) {
    try {
      await deleteStorageObjectWithRetry(storage, key, 2);
    } catch (cleanupErr) {
      console.error(
        `[storage-compensation] Gagal membersihkan objek yatim (${storage.driver}) untuk key=${key}:`,
        cleanupErr instanceof Error ? cleanupErr.message : "Unknown error",
      );
    }
  }
}

function isPrismaNotFoundError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "P2025",
  );
}

/**
 * Menghasilkan kode error sanitasi untuk disimpan pada kolom `deleteError`.
 * Tidak pernah menyertakan credential, storageKey, path filesystem, atau stack trace.
 */
export function sanitizeDeleteErrorCode(err: unknown, prefix: string): string {
  if (err instanceof StorageError && typeof err.code === "string") {
    const clean = err.code.replace(/[^A-Z0-9_]/gi, "_").slice(0, 48);
    return `${prefix}:${clean || "STORAGE_ERROR"}`;
  }
  if (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string") {
    const clean = String((err as { code: string }).code).replace(/[^A-Z0-9_]/gi, "_").slice(0, 48);
    if (clean) return `${prefix}:${clean}`;
  }
  return prefix;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PrismaLike = Record<string, any>;

async function recordPendingDeleteErrorBestEffort(
  prismaClient: PrismaLike,
  attachmentId: string,
  errorCode: string,
): Promise<void> {
  try {
    await prismaClient.lampiranPengeluaran.updateMany({
      where: {
        id: attachmentId,
        status: LAMPIRAN_STATUS_PENDING_DELETE,
      },
      data: {
        deleteError: errorCode,
      },
    });
  } catch {
    // Jika database tidak dapat dijangkau sementara, status tetap PENDING_DELETE
    // dan akan diambil ulang oleh retry worker setelah ambang stale tercapai.
  }
}

async function finalizePendingAttachmentDeletion(
  prismaClient: PrismaLike,
  attachmentId: string,
): Promise<void> {
  try {
    await prismaClient.$transaction(async (tx: PrismaLike) => {
      await tx.lampiranPengeluaran.delete({ where: { id: attachmentId } });
    });
  } catch (err) {
    if (isPrismaNotFoundError(err)) {
      return;
    }
    throw err;
  }
}

export type DeleteAttachmentOutcome =
  | {
      outcome: "deleted";
      id: string;
      pengeluaranId: string;
      originalName: string;
      retried: boolean;
    }
  | {
      outcome: "not_found";
    }
  | {
      outcome: "in_progress";
      id: string;
      pengeluaranId: string;
      error: string;
    }
  | {
      outcome: "log_failed";
      error: string;
    }
  | {
      outcome: "pending_retry";
      httpStatus: 500 | 502;
      code: "STORAGE_DELETE_FAILED" | "DB_FINALIZE_FAILED";
      id: string;
      pengeluaranId: string;
      error: string;
    };

/**
 * Menghapus lampiran secara konsisten & retryable menggunakan alur 3 fase:
 *
 * Fase 1 (Atomic DB $transaction):
 *   - Klaim baris `ACTIVE` -> `PENDING_DELETE` secara atomic (row-lock via conditional `updateMany`).
 *   - Catat `LogAktivitas` dalam transaksi yang SAMA. Jika pencatatan log gagal, seluruh Fase 1
 *     di-rollback, status tetap `ACTIVE`, dan object di storage TIDAK tersentuh sama sekali.
 *   - Jika dua request datang bersamaan, hanya satu pemenang; request kedua ditolak dengan 409
 *     (atau 404 jika sudah selesai) tanpa menulis log ganda.
 *   - Jika baris sudah `PENDING_DELETE` dengan kegagalan sebelumnya (`deleteError != null` atau stale),
 *     ADMIN dapat mengklaim ulang secara atomic untuk melanjutkan Fase 2->3 tanpa menggandakan log.
 *
 * Fase 2 (Storage Delete - di luar transaksi DB):
 *   - Hapus objek fisik via Storage Adapter (idempotent jika file sudah hilang) dengan retry singkat.
 *   - Jika gagal: catat kode error tersanitasi pada `deleteError`, baris tetap `PENDING_DELETE`
 *     (tersembunyi dari seluruh endpoint baca) agar pembersihan ulang dapat menyelesaikannya.
 *
 * Fase 3 (Finalize DB Delete - $transaction):
 *   - Hapus baris metadata `LampiranPengeluaran` setelah objek fisik dipastikan tidak ada.
 *   - Jika transaksi DB gagal di fase ini: baris tetap `PENDING_DELETE` (tidak pernah kembali
 *     menjadi `ACTIVE` / broken 404 bagi pengguna) dan akan diselesaikan secara idempotent oleh retry.
 */
export async function deleteAttachmentReliably(options: {
  prismaClient: PrismaLike;
  attachmentId: string;
  actorId: string;
  expectedPengeluaranId?: string;
  storage?: AttachmentStorage;
  staleAfterMs?: number;
  maxStorageAttempts?: number;
}): Promise<DeleteAttachmentOutcome> {
  const {
    prismaClient,
    attachmentId,
    actorId,
    expectedPengeluaranId,
    storage = getAttachmentStorage(),
    staleAfterMs = DEFAULT_PENDING_DELETE_STALE_MS,
    maxStorageAttempts = 2,
  } = options;

  const now = new Date();
  const staleCutoff = new Date(now.getTime() - staleAfterMs);

  interface ClaimedRecord {
    id: string;
    pengeluaranId: string;
    storageKey: string;
    originalName: string;
    status: string;
    deleteError: string | null;
    deleteRequestedAt: Date | null;
    pengeluaran: { id: string; judul: string } | null;
  }

  type Phase1Result =
    | { mode: "claimed"; record: ClaimedRecord; retried: boolean }
    | { mode: "not_found" }
    | { mode: "in_progress"; id: string; pengeluaranId: string };

  let phase1: Phase1Result;
  try {
    phase1 = await prismaClient.$transaction(async (tx: PrismaLike): Promise<Phase1Result> => {
      const activeWhere: Record<string, unknown> = {
        id: attachmentId,
        status: LAMPIRAN_STATUS_ACTIVE,
      };
      if (expectedPengeluaranId) {
        activeWhere.pengeluaranId = expectedPengeluaranId;
      }

      const claimed = await tx.lampiranPengeluaran.updateMany({
        where: activeWhere,
        data: {
          status: LAMPIRAN_STATUS_PENDING_DELETE,
          deleteRequestedAt: now,
          deleteRequestedById: actorId,
          deleteError: null,
          deleteAttempts: { increment: 1 },
        },
      });

      if (claimed.count === 1) {
        const record: ClaimedRecord | null = await tx.lampiranPengeluaran.findUnique({
          where: { id: attachmentId },
          include: {
            pengeluaran: { select: { id: true, judul: true } },
          },
        });

        if (!record || !record.pengeluaran) {
          throw new Error("LAMPIRAN_PARENT_MISSING");
        }

        await tx.logAktivitas.create({
          data: {
            aksi: "DELETE",
            entitas: "PENGELUARAN",
            entitasId: record.pengeluaranId,
            detail: `Menghapus lampiran ${record.originalName} (ID: ${record.id}) pada pengeluaran ${record.pengeluaran.judul}`,
            userId: actorId,
          },
        });

        return { mode: "claimed", record, retried: false };
      }

      const existing: ClaimedRecord | null = await tx.lampiranPengeluaran.findUnique({
        where: { id: attachmentId },
        include: {
          pengeluaran: { select: { id: true, judul: true } },
        },
      });

      if (
        !existing ||
        !existing.pengeluaran ||
        (expectedPengeluaranId && existing.pengeluaranId !== expectedPengeluaranId)
      ) {
        return { mode: "not_found" };
      }

      if (existing.status === LAMPIRAN_STATUS_PENDING_DELETE) {
        const isStale =
          !existing.deleteRequestedAt ||
          new Date(existing.deleteRequestedAt).getTime() <= staleCutoff.getTime();
        const isRetryable = existing.deleteError !== null || isStale;

        if (!isRetryable) {
          return {
            mode: "in_progress",
            id: existing.id,
            pengeluaranId: existing.pengeluaranId,
          };
        }

        const retryWhere: Record<string, unknown> = {
          id: attachmentId,
          status: LAMPIRAN_STATUS_PENDING_DELETE,
          OR: [
            { deleteError: { not: null } },
            { deleteRequestedAt: { lte: staleCutoff } },
            { deleteRequestedAt: null },
          ],
        };
        if (expectedPengeluaranId) {
          retryWhere.pengeluaranId = expectedPengeluaranId;
        }

        const retryClaim = await tx.lampiranPengeluaran.updateMany({
          where: retryWhere,
          data: {
            deleteRequestedAt: now,
            deleteError: null,
            deleteAttempts: { increment: 1 },
          },
        });

        if (retryClaim.count === 0) {
          return {
            mode: "in_progress",
            id: existing.id,
            pengeluaranId: existing.pengeluaranId,
          };
        }

        return { mode: "claimed", record: existing, retried: true };
      }

      return { mode: "not_found" };
    });
  } catch (err) {
    if (err instanceof Error && err.message === "LAMPIRAN_PARENT_MISSING") {
      return { outcome: "not_found" };
    }
    return {
      outcome: "log_failed",
      error: "Gagal mencatat aktivitas penghapusan lampiran. Penghapusan dibatalkan secara aman.",
    };
  }

  if (phase1.mode === "not_found") {
    return { outcome: "not_found" };
  }
  if (phase1.mode === "in_progress") {
    return {
      outcome: "in_progress",
      id: phase1.id,
      pengeluaranId: phase1.pengeluaranId,
      error: "Penghapusan lampiran sedang diproses oleh permintaan lain.",
    };
  }

  const { record, retried } = phase1;

  // Fase 2: Hapus objek fisik dari storage (idempotent bila file sudah tidak ada)
  try {
    await deleteStorageObjectWithRetry(storage, record.storageKey, maxStorageAttempts);
  } catch (storageErr) {
    const safeCode = sanitizeDeleteErrorCode(storageErr, "STORAGE_DELETE_FAILED");
    await recordPendingDeleteErrorBestEffort(prismaClient, record.id, safeCode);
    return {
      outcome: "pending_retry",
      httpStatus: 502,
      code: "STORAGE_DELETE_FAILED",
      id: record.id,
      pengeluaranId: record.pengeluaranId,
      error:
        "Gagal menghapus file lampiran dari penyimpanan. Lampiran telah ditandai untuk pembersihan ulang.",
    };
  }

  // Fase 3: Finalisasi penghapusan metadata dari PostgreSQL
  try {
    await finalizePendingAttachmentDeletion(prismaClient, record.id);
  } catch (dbErr) {
    const safeCode = sanitizeDeleteErrorCode(dbErr, "DB_FINALIZE_FAILED");
    await recordPendingDeleteErrorBestEffort(prismaClient, record.id, safeCode);
    return {
      outcome: "pending_retry",
      httpStatus: 500,
      code: "DB_FINALIZE_FAILED",
      id: record.id,
      pengeluaranId: record.pengeluaranId,
      error:
        "File telah dihapus dari penyimpanan, tetapi finalisasi metadata gagal. Proses pembersihan ulang dapat dijalankan untuk menyelesaikannya.",
    };
  }

  return {
    outcome: "deleted",
    id: record.id,
    pengeluaranId: record.pengeluaranId,
    originalName: record.originalName,
    retried,
  };
}

export interface PendingDeletionRetrySummary {
  scanned: number;
  deleted: number;
  failed: number;
  skipped: number;
  results: Array<{
    id: string;
    pengeluaranId: string;
    status: "deleted" | "failed" | "skipped";
    code?: string;
  }>;
}

/**
 * Menjalankan pembersihan ulang (retry) untuk seluruh metadata lampiran berstatus
 * `PENDING_DELETE` yang sebelumnya gagal pada Fase 2 (storage) maupun Fase 3 (finalisasi DB).
 * Aman dijalankan berulang kali (idempotent), bahkan jika object fisik sudah tidak ada.
 */
export async function retryPendingAttachmentDeletions(options: {
  prismaClient: PrismaLike;
  storage?: AttachmentStorage;
  limit?: number;
  staleAfterMs?: number;
  maxStorageAttempts?: number;
}): Promise<PendingDeletionRetrySummary> {
  const {
    prismaClient,
    storage = getAttachmentStorage(),
    limit = 50,
    staleAfterMs = DEFAULT_PENDING_DELETE_STALE_MS,
    maxStorageAttempts = 2,
  } = options;

  const now = new Date();
  const staleCutoff = new Date(now.getTime() - staleAfterMs);

  const candidates: Array<{
    id: string;
    pengeluaranId: string;
    storageKey: string;
  }> = await prismaClient.lampiranPengeluaran.findMany({
    where: {
      status: LAMPIRAN_STATUS_PENDING_DELETE,
      OR: [
        { deleteError: { not: null } },
        { deleteRequestedAt: { lte: staleCutoff } },
        { deleteRequestedAt: null },
      ],
    },
    select: {
      id: true,
      pengeluaranId: true,
      storageKey: true,
    },
    orderBy: { deleteRequestedAt: "asc" },
    take: limit,
  });

  const summary: PendingDeletionRetrySummary = {
    scanned: candidates.length,
    deleted: 0,
    failed: 0,
    skipped: 0,
    results: [],
  };

  for (const row of candidates) {
    const claimed = await prismaClient.lampiranPengeluaran.updateMany({
      where: {
        id: row.id,
        status: LAMPIRAN_STATUS_PENDING_DELETE,
        OR: [
          { deleteError: { not: null } },
          { deleteRequestedAt: { lte: staleCutoff } },
          { deleteRequestedAt: null },
        ],
      },
      data: {
        deleteRequestedAt: new Date(),
        deleteError: null,
        deleteAttempts: { increment: 1 },
      },
    });

    if (claimed.count === 0) {
      summary.skipped++;
      summary.results.push({
        id: row.id,
        pengeluaranId: row.pengeluaranId,
        status: "skipped",
      });
      continue;
    }

    try {
      await deleteStorageObjectWithRetry(storage, row.storageKey, maxStorageAttempts);
    } catch (storageErr) {
      const safeCode = sanitizeDeleteErrorCode(storageErr, "STORAGE_DELETE_FAILED");
      await recordPendingDeleteErrorBestEffort(prismaClient, row.id, safeCode);
      summary.failed++;
      summary.results.push({
        id: row.id,
        pengeluaranId: row.pengeluaranId,
        status: "failed",
        code: "STORAGE_DELETE_FAILED",
      });
      continue;
    }

    try {
      await finalizePendingAttachmentDeletion(prismaClient, row.id);
      summary.deleted++;
      summary.results.push({
        id: row.id,
        pengeluaranId: row.pengeluaranId,
        status: "deleted",
      });
    } catch (dbErr) {
      const safeCode = sanitizeDeleteErrorCode(dbErr, "DB_FINALIZE_FAILED");
      await recordPendingDeleteErrorBestEffort(prismaClient, row.id, safeCode);
      summary.failed++;
      summary.results.push({
        id: row.id,
        pengeluaranId: row.pengeluaranId,
        status: "failed",
        code: "DB_FINALIZE_FAILED",
      });
    }
  }

  return summary;
}

export type DeletePengeluaranOutcome =
  | { outcome: "deleted" }
  | { outcome: "not_found" }
  | { outcome: "pending_retry"; httpStatus: 502; error: string }
  | { outcome: "db_failed"; error: string };

/**
 * Menghapus transaksi Pengeluaran beserta seluruh lampiran terkait secara aman:
 * 1. Tandai seluruh lampiran `ACTIVE` milik pengeluaran menjadi `PENDING_DELETE` terlebih dahulu.
 * 2. Hapus seluruh objek fisik di storage. Lampiran yang berhasil dihapus fisiknya segera
 *    difinalisasi; bila ada yang gagal, catat `deleteError` (tetap `PENDING_DELETE`) dan
 *    BATALKAN penghapusan `Pengeluaran` agar metadata tidak ikut ter-cascade sebelum file hilang.
 * 3. Setelah seluruh objek fisik dipastikan terhapus, hapus `Pengeluaran` dan catat `LogAktivitas`
 *    dalam satu transaksi DB atomik.
 */
export async function deletePengeluaranWithAttachments(options: {
  prismaClient: PrismaLike;
  pengeluaranId: string;
  actorId: string;
  storage?: AttachmentStorage;
}): Promise<DeletePengeluaranOutcome> {
  const {
    prismaClient,
    pengeluaranId,
    actorId,
    storage = getAttachmentStorage(),
  } = options;

  const pengeluaran = await prismaClient.pengeluaran.findUnique({
    where: { id: pengeluaranId },
    include: {
      lampiran: { select: { id: true, storageKey: true, status: true } },
    },
  });

  if (!pengeluaran) {
    return { outcome: "not_found" };
  }

  const attachments: Array<{ id: string; storageKey: string; status?: string }> =
    pengeluaran.lampiran ?? [];

  if (attachments.length > 0) {
    const now = new Date();
    await prismaClient.lampiranPengeluaran.updateMany({
      where: {
        pengeluaranId,
        status: LAMPIRAN_STATUS_ACTIVE,
      },
      data: {
        status: LAMPIRAN_STATUS_PENDING_DELETE,
        deleteRequestedAt: now,
        deleteRequestedById: actorId,
        deleteError: null,
        deleteAttempts: { increment: 1 },
      },
    });

    let hasStorageFailure = false;
    for (const att of attachments) {
      try {
        await deleteStorageObjectWithRetry(storage, att.storageKey, 2);
        try {
          await finalizePendingAttachmentDeletion(prismaClient, att.id);
        } catch (dbErr) {
          const safeCode = sanitizeDeleteErrorCode(dbErr, "DB_FINALIZE_FAILED");
          await recordPendingDeleteErrorBestEffort(prismaClient, att.id, safeCode);
        }
      } catch (storageErr) {
        hasStorageFailure = true;
        const safeCode = sanitizeDeleteErrorCode(storageErr, "STORAGE_DELETE_FAILED");
        await recordPendingDeleteErrorBestEffort(prismaClient, att.id, safeCode);
      }
    }

    if (hasStorageFailure) {
      return {
        outcome: "pending_retry",
        httpStatus: 502,
        error:
          "Gagal menghapus sebagian atau seluruh file lampiran dari penyimpanan. Lampiran terkait telah ditandai untuk pembersihan ulang; silakan coba lagi.",
      };
    }
  }

  try {
    await prismaClient.$transaction(async (tx: PrismaLike) => {
      await tx.pengeluaran.delete({ where: { id: pengeluaranId } });
      await tx.logAktivitas.create({
        data: {
          aksi: "DELETE",
          entitas: "PENGELUARAN",
          entitasId: pengeluaranId,
          detail: `Menghapus pengeluaran: ${pengeluaran.judul}`,
          userId: actorId,
        },
      });
    });
    return { outcome: "deleted" };
  } catch (err) {
    if (isPrismaNotFoundError(err)) {
      return { outcome: "not_found" };
    }
    return {
      outcome: "db_failed",
      error: "Gagal menghapus data pengeluaran",
    };
  }
}
