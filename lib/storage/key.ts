import { StoragePathError } from "@/lib/storage/types";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_EXT_RE = /^[a-z0-9]{1,10}$/;

/**
 * Validasi storage key agar tidak mengandung path traversal, absolute path,
 * backslash, null byte, atau karakter tidak aman.
 */
export function validateStorageKey(key: string): string {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new StoragePathError("Storage key tidak boleh kosong.");
  }
  if (key.includes("\0") || key.includes("\\")) {
    throw new StoragePathError("Storage key mengandung karakter terlarang.");
  }
  if (key.startsWith("/") || /^[A-Za-z]:/.test(key)) {
    throw new StoragePathError("Storage key tidak boleh berupa absolute path.");
  }

  const segments = key.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new StoragePathError("Storage key mengandung segmen traversal yang tidak diizinkan.");
    }
    if (!SAFE_SEGMENT_RE.test(seg)) {
      throw new StoragePathError(`Segmen storage key tidak valid: "${seg}".`);
    }
  }

  return key;
}

export interface BuildAttachmentKeyInput {
  pengeluaranId: string;
  attachmentId: string;
  extension: string;
  date?: Date;
}

/**
 * Menghasilkan storage key deterministik milik sistem (tidak memakai nama file pengguna):
 * pengeluaran/{YYYY}/{MM}/{pengeluaranId}/{attachmentId}.{ext}
 */
export function buildAttachmentStorageKey(input: BuildAttachmentKeyInput): string {
  const pengeluaranId = input.pengeluaranId.trim();
  const attachmentId = input.attachmentId.trim();
  const ext = input.extension.trim().toLowerCase().replace(/^\./, "");

  if (!SAFE_ID_RE.test(pengeluaranId)) {
    throw new StoragePathError("pengeluaranId tidak valid untuk storage key.");
  }
  if (!SAFE_ID_RE.test(attachmentId)) {
    throw new StoragePathError("attachmentId tidak valid untuk storage key.");
  }
  if (!SAFE_EXT_RE.test(ext)) {
    throw new StoragePathError("Ekstensi file tidak valid untuk storage key.");
  }

  const refDate = input.date ?? new Date();
  const year = String(refDate.getUTCFullYear());
  const month = String(refDate.getUTCMonth() + 1).padStart(2, "0");

  return validateStorageKey(`pengeluaran/${year}/${month}/${pengeluaranId}/${attachmentId}.${ext}`);
}
