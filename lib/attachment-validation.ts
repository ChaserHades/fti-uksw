import { createHash } from "node:crypto";
import * as path from "node:path";

export const MAX_ATTACHMENT_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_ATTACHMENTS_PER_TRANSACTION = 5;

export const ALLOWED_ATTACHMENT_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "pdf",
  "doc",
  "docx",
] as const;

export type AllowedAttachmentExtension = (typeof ALLOWED_ATTACHMENT_EXTENSIONS)[number];

export const EXTENSION_TO_MIME: Record<AllowedAttachmentExtension, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

const ALLOWED_BROWSER_MIMES: Record<AllowedAttachmentExtension, readonly string[]> = {
  jpg: ["image/jpeg", "image/jpg", "image/pjpeg"],
  jpeg: ["image/jpeg", "image/jpg", "image/pjpeg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  pdf: ["application/pdf"],
  doc: ["application/msword", "application/octet-stream"],
  docx: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/zip",
    "application/octet-stream",
  ],
};

export type DetectedSignature = "jpeg" | "png" | "gif" | "webp" | "pdf" | "doc" | "docx" | null;

const SIGNATURE_TO_EXTENSIONS: Record<Exclude<DetectedSignature, null>, readonly AllowedAttachmentExtension[]> = {
  jpeg: ["jpg", "jpeg"],
  png: ["png"],
  gif: ["gif"],
  webp: ["webp"],
  pdf: ["pdf"],
  doc: ["doc"],
  docx: ["docx"],
};

export interface AttachmentValidationInput {
  originalName: string;
  buffer: Buffer;
  declaredMimeType?: string | null;
}

export interface ValidatedAttachment {
  originalName: string;
  extension: AllowedAttachmentExtension;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

export class AttachmentValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AttachmentValidationError";
    this.code = code;
  }
}

function hasPrefix(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

/**
 * Deteksi tipe file berdasarkan magic bytes (file signature), bukan ekstensi atau header browser.
 */
export function detectFileSignature(buffer: Buffer): DetectedSignature {
  if (buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (hasPrefix(buffer, [0xff, 0xd8, 0xff])) return "jpeg";

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (hasPrefix(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";

  // GIF: GIF87a atau GIF89a
  if (
    hasPrefix(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    hasPrefix(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return "gif";
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    hasPrefix(buffer, [0x52, 0x49, 0x46, 0x46]) &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "webp";
  }

  // PDF: %PDF-
  if (hasPrefix(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";

  // DOC (OLE2 Compound Document): D0 CF 11 E0 A1 B1 1A E1
  if (hasPrefix(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "doc";

  // DOCX (ZIP / OOXML container): PK\x03\x04
  if (hasPrefix(buffer, [0x50, 0x4b, 0x03, 0x04])) return "docx";

  return null;
}

export function computeSha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function sanitizeOriginalName(name: string): string {
  const base = path.posix.basename(name.replace(/\\/g, "/")).trim();
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, "");
  return cleaned.slice(0, 255) || "lampiran";
}

function extractExtension(filename: string): string {
  const base = sanitizeOriginalName(filename);
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx + 1).toLowerCase();
}

function isAllowedExtension(ext: string): ext is AllowedAttachmentExtension {
  return (ALLOWED_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * Validasi satu file lampiran: ukuran, ekstensi, MIME type, magic bytes, dan hitung SHA-256.
 */
export function validateAttachmentBuffer(input: AttachmentValidationInput): ValidatedAttachment {
  const originalName = sanitizeOriginalName(input.originalName);
  const { buffer } = input;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AttachmentValidationError("EMPTY_FILE", `File "${originalName}" kosong.`);
  }

  if (buffer.length > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new AttachmentValidationError(
      "FILE_TOO_LARGE",
      `Ukuran file "${originalName}" melebihi batas maksimal 5 MB.`,
    );
  }

  const ext = extractExtension(originalName);
  if (!isAllowedExtension(ext)) {
    throw new AttachmentValidationError(
      "UNSUPPORTED_EXTENSION",
      `Format file .${ext || "(tanpa ekstensi)"} tidak didukung. Gunakan: ${ALLOWED_ATTACHMENT_EXTENSIONS.join(", ")}.`,
    );
  }

  const declaredMime = (input.declaredMimeType ?? "").trim().toLowerCase().split(";")[0];
  if (declaredMime && !ALLOWED_BROWSER_MIMES[ext].includes(declaredMime)) {
    throw new AttachmentValidationError(
      "MIME_MISMATCH",
      `MIME type "${declaredMime}" tidak sesuai dengan ekstensi .${ext}.`,
    );
  }

  const signature = detectFileSignature(buffer);
  if (!signature) {
    throw new AttachmentValidationError(
      "INVALID_SIGNATURE",
      `Isi file "${originalName}" tidak sesuai dengan format yang diizinkan.`,
    );
  }

  const allowedForSig = SIGNATURE_TO_EXTENSIONS[signature];
  if (!allowedForSig.includes(ext)) {
    throw new AttachmentValidationError(
      "SIGNATURE_EXTENSION_MISMATCH",
      `Ekstensi .${ext} tidak cocok dengan isi file sebenarnya (${signature}).`,
    );
  }

  return {
    originalName,
    extension: ext,
    mimeType: EXTENSION_TO_MIME[ext],
    sizeBytes: buffer.length,
    sha256: computeSha256(buffer),
    buffer,
  };
}

/**
 * Validasi batch file per transaksi (batas maks 5 file, dapat dipakai ulang pada API Tahap 2).
 */
export function validateAttachmentBatch(
  inputs: readonly AttachmentValidationInput[],
  existingCount = 0,
): ValidatedAttachment[] {
  if (existingCount < 0) {
    throw new AttachmentValidationError("INVALID_COUNT", "Jumlah lampiran yang sudah ada tidak valid.");
  }
  if (existingCount + inputs.length > MAX_ATTACHMENTS_PER_TRANSACTION) {
    throw new AttachmentValidationError(
      "TOO_MANY_FILES",
      `Maksimal ${MAX_ATTACHMENTS_PER_TRANSACTION} file lampiran per transaksi.`,
    );
  }
  return inputs.map((item) => validateAttachmentBuffer(item));
}

/**
 * Helper untuk memvalidasi objek Web API `File` (dari FormData Next.js) pada Tahap 2.
 */
export async function validateUploadedFiles(
  files: readonly File[],
  existingCount = 0,
): Promise<ValidatedAttachment[]> {
  if (existingCount + files.length > MAX_ATTACHMENTS_PER_TRANSACTION) {
    throw new AttachmentValidationError(
      "TOO_MANY_FILES",
      `Maksimal ${MAX_ATTACHMENTS_PER_TRANSACTION} file lampiran per transaksi.`,
    );
  }
  const results: ValidatedAttachment[] = [];
  for (const file of files) {
    if (file.size === 0) {
      throw new AttachmentValidationError("EMPTY_FILE", `File "${file.name}" kosong.`);
    }
    if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
      throw new AttachmentValidationError(
        "FILE_TOO_LARGE",
        `Ukuran file "${file.name}" melebihi batas maksimal 5 MB.`,
      );
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    results.push(
      validateAttachmentBuffer({
        originalName: file.name,
        buffer,
        declaredMimeType: file.type,
      }),
    );
  }
  return results;
}
