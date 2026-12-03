import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  AttachmentValidationError,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_TRANSACTION,
  computeSha256,
  validateAttachmentBatch,
  validateAttachmentBuffer,
} from "@/lib/attachment-validation";
import {
  LocalStorageDriver,
  S3StorageDriver,
  StorageConfigError,
  StorageNotFoundError,
  StoragePathError,
  buildAttachmentStorageKey,
  createAttachmentStorage,
  loadStorageConfig,
  validateStorageKey,
  type S3LikeClient,
} from "@/lib/storage";

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Sample valid magic-byte buffers
const PNG_BUF = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const GIF_BUF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
const WEBP_BUF = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "binary");
const PDF_BUF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8");
const DOC_BUF = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
const DOCX_BUF = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);

describe("Stage 1: Storage Config & Adapter Factory", () => {
  it("memuat default driver local dengan direktori private di luar public/", () => {
    const cfg = loadStorageConfig({}, "D:\\workspace");
    expect(cfg.driver).toBe("local");
    if (cfg.driver === "local") {
      expect(cfg.rootDir).toBe(path.resolve("D:\\workspace", "./storage/private"));
    }
  });

  it("menolak STORAGE_DRIVER yang tidak valid", () => {
    expect(() => loadStorageConfig({ STORAGE_DRIVER: "ftp" })).toThrow(StorageConfigError);
  });

  it("menolak konfigurasi S3 jika bucket atau kredensial belum lengkap", () => {
    expect(() =>
      loadStorageConfig({
        STORAGE_DRIVER: "s3",
        S3_ENDPOINT: "https://example.r2.cloudflarestorage.com",
      }),
    ).toThrow(StorageConfigError);
  });

  it("membuat instance LocalStorageDriver dan S3StorageDriver melalui factory", () => {
    const localStorage = createAttachmentStorage({
      driver: "local",
      rootDir: path.join(os.tmpdir(), "fti-storage-factory-test"),
    });
    expect(localStorage.driver).toBe("local");
    expect(localStorage).toBeInstanceOf(LocalStorageDriver);

    const mockClient: S3LikeClient = { send: vi.fn() };
    const s3Storage = createAttachmentStorage(
      {
        driver: "s3",
        endpoint: "http://127.0.0.1:9000",
        region: "auto",
        bucket: "sarpras-test",
        accessKeyId: "test-key",
        secretAccessKey: "test-secret",
        forcePathStyle: true,
      },
      mockClient,
    );
    expect(s3Storage.driver).toBe("s3");
    expect(s3Storage).toBeInstanceOf(S3StorageDriver);
  });
});

describe("Stage 1: Storage Key & Path Traversal Protection", () => {
  it("menghasilkan storage key terstruktur berbasis ID sistem", () => {
    const key = buildAttachmentStorageKey({
      pengeluaranId: "peng_123",
      attachmentId: "lamp_456",
      extension: "PDF",
      date: new Date("2026-12-02T00:00:00Z"),
    });
    expect(key).toBe("pengeluaran/2026/12/peng_123/lamp_456.pdf");
  });

  it("menolak berbagai pola path traversal dan karakter terlarang", () => {
    const invalidKeys = [
      "",
      "../secret.txt",
      "pengeluaran/../../.env",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "pengeluaran\\2026\\file.pdf",
      "pengeluaran/2026/file\0.pdf",
      "pengeluaran/./file.pdf",
      "pengeluaran//file.pdf",
    ];
    for (const badKey of invalidKeys) {
      expect(() => validateStorageKey(badKey)).toThrow(StoragePathError);
    }
  });
});

describe("Stage 1: LocalStorageDriver (Upload, Read, Delete & Security)", () => {
  let tempRoot: string;
  let driver: LocalStorageDriver;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fti-local-storage-"));
    driver = new LocalStorageDriver(tempRoot);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it("menolak root directory di dalam folder public/", () => {
    const fakePublic = path.join(tempRoot, "public");
    expect(() => new LocalStorageDriver(fakePublic, fakePublic)).toThrow(StorageConfigError);
    expect(() => new LocalStorageDriver(path.join(fakePublic, "uploads"), fakePublic)).toThrow(
      StorageConfigError,
    );
  });

  it("berhasil upload, baca stream identik, dan hapus file", async () => {
    const key = buildAttachmentStorageKey({
      pengeluaranId: "exp1",
      attachmentId: "att1",
      extension: "pdf",
      date: new Date("2026-12-02T00:00:00Z"),
    });

    const putRes = await driver.putObject({
      key,
      body: PDF_BUF,
      contentType: "application/pdf",
    });
    expect(putRes).toEqual({
      driver: "local",
      key,
      sizeBytes: PDF_BUF.length,
    });

    const getRes = await driver.getObjectStream(key);
    expect(getRes.contentLength).toBe(PDF_BUF.length);
    const readBuf = await streamToBuffer(getRes.stream);
    expect(readBuf.equals(PDF_BUF)).toBe(true);

    await driver.deleteObject(key);
    await expect(driver.getObjectStream(key)).rejects.toThrow(StorageNotFoundError);
    // Delete idempoten untuk file yang sudah tidak ada
    await expect(driver.deleteObject(key)).resolves.toBeUndefined();
  });

  it("menolak path traversal pada putObject, getObjectStream, dan deleteObject", async () => {
    await expect(
      driver.putObject({ key: "../outside.pdf", body: PDF_BUF, contentType: "application/pdf" }),
    ).rejects.toThrow(StoragePathError);
    await expect(driver.getObjectStream("../../.env")).rejects.toThrow(StoragePathError);
    await expect(driver.deleteObject("../outside.pdf")).rejects.toThrow(StoragePathError);
  });
});

describe("Stage 1: S3StorageDriver (Mock Client, Tanpa Koneksi Jaringan)", () => {
  const s3Config = {
    driver: "s3" as const,
    endpoint: "https://mock-r2.local",
    region: "auto",
    bucket: "fti-sarpras-mock",
    accessKeyId: "mock-access-key",
    secretAccessKey: "mock-secret-key",
    forcePathStyle: true,
  };

  it("mengirim PutObjectCommand, GetObjectCommand, dan DeleteObjectCommand dengan parameter tepat", async () => {
    const send = vi.fn(async (cmd: unknown) => {
      if (cmd instanceof PutObjectCommand) {
        return { ETag: '"etag-123"' };
      }
      if (cmd instanceof GetObjectCommand) {
        return {
          Body: Readable.from(PNG_BUF),
          ContentType: "image/png",
          ContentLength: PNG_BUF.length,
        };
      }
      if (cmd instanceof DeleteObjectCommand) {
        return {};
      }
      throw new Error("Unexpected command");
    });

    const driver = new S3StorageDriver(s3Config, { send });
    const key = "pengeluaran/2026/12/exp1/att1.png";

    const putRes = await driver.putObject({
      key,
      body: PNG_BUF,
      contentType: "image/png",
      metadata: { sha256: computeSha256(PNG_BUF) },
    });
    expect(putRes).toEqual({
      driver: "s3",
      key,
      sizeBytes: PNG_BUF.length,
      etag: '"etag-123"',
    });
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
    const putCmd = send.mock.calls[0][0] as PutObjectCommand;
    expect(putCmd.input.Bucket).toBe("fti-sarpras-mock");
    expect(putCmd.input.Key).toBe(key);
    expect(putCmd.input.ContentType).toBe("image/png");

    const getRes = await driver.getObjectStream(key);
    expect(getRes.contentType).toBe("image/png");
    expect(getRes.contentLength).toBe(PNG_BUF.length);
    const downloaded = await streamToBuffer(getRes.stream);
    expect(downloaded.equals(PNG_BUF)).toBe(true);

    await driver.deleteObject(key);
    expect(send.mock.calls[2][0]).toBeInstanceOf(DeleteObjectCommand);
  });

  it("memetakan NoSuchKey dari S3 menjadi StorageNotFoundError", async () => {
    const send = vi.fn(async () => {
      const err = new Error("The specified key does not exist.");
      err.name = "NoSuchKey";
      throw err;
    });
    const driver = new S3StorageDriver(s3Config, { send });
    await expect(driver.getObjectStream("pengeluaran/2026/12/exp1/missing.pdf")).rejects.toThrow(
      StorageNotFoundError,
    );
  });

  it("menolak path traversal sebelum mengirim command ke S3", async () => {
    const send = vi.fn();
    const driver = new S3StorageDriver(s3Config, { send });
    await expect(driver.getObjectStream("../secret.pdf")).rejects.toThrow(StoragePathError);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Stage 1: File Validation (Ukuran, Format, Magic Bytes, MIME DOCX, SHA-256)", () => {
  it("menerima seluruh format lampiran valid beserta MIME type akurat (termasuk DOCX)", () => {
    const cases = [
      { name: "nota.jpg", buf: JPEG_BUF, expectedMime: "image/jpeg" },
      { name: "nota.jpeg", buf: JPEG_BUF, expectedMime: "image/jpeg" },
      { name: "nota.png", buf: PNG_BUF, expectedMime: "image/png" },
      { name: "nota.gif", buf: GIF_BUF, expectedMime: "image/gif" },
      { name: "nota.webp", buf: WEBP_BUF, expectedMime: "image/webp" },
      { name: "spb.pdf", buf: PDF_BUF, expectedMime: "application/pdf" },
      { name: "kwitansi.doc", buf: DOC_BUF, expectedMime: "application/msword" },
      {
        name: "kwitansi.docx",
        buf: DOCX_BUF,
        expectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ];

    for (const c of cases) {
      const res = validateAttachmentBuffer({
        originalName: c.name,
        buffer: c.buf,
        declaredMimeType: c.expectedMime,
      });
      expect(res.mimeType).toBe(c.expectedMime);
      expect(res.sizeBytes).toBe(c.buf.length);
      expect(res.sha256).toBe(crypto.createHash("sha256").update(c.buf).digest("hex"));
    }
  });

  it("menolak file melebihi batas 5 MB", () => {
    const oversized = Buffer.concat([PDF_BUF, Buffer.alloc(MAX_ATTACHMENT_SIZE_BYTES + 1 - PDF_BUF.length)]);
    expect(() =>
      validateAttachmentBuffer({
        originalName: "besar.pdf",
        buffer: oversized,
        declaredMimeType: "application/pdf",
      }),
    ).toThrow(AttachmentValidationError);
  });

  it("menolak lebih dari 5 file dalam satu transaksi", () => {
    const sixFiles = Array.from({ length: MAX_ATTACHMENTS_PER_TRANSACTION + 1 }, (_, i) => ({
      originalName: `nota-${i + 1}.pdf`,
      buffer: PDF_BUF,
      declaredMimeType: "application/pdf",
    }));
    expect(() => validateAttachmentBatch(sixFiles)).toThrow(AttachmentValidationError);

    // 3 file existing + 3 file baru = 6 > 5 -> ditolak
    expect(() => validateAttachmentBatch(sixFiles.slice(0, 3), 3)).toThrow(
      AttachmentValidationError,
    );
  });

  it("menolak file ketika ekstensi dan magic bytes tidak cocok (spoofing)", () => {
    // Isi PDF tetapi ekstensi .png dan browser mengaku image/png
    expect(() =>
      validateAttachmentBuffer({
        originalName: "palsu.png",
        buffer: PDF_BUF,
        declaredMimeType: "image/png",
      }),
    ).toThrow(AttachmentValidationError);

    // Isi script HTML disamarkan sebagai .pdf
    expect(() =>
      validateAttachmentBuffer({
        originalName: "xss.pdf",
        buffer: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
        declaredMimeType: "application/pdf",
      }),
    ).toThrow(AttachmentValidationError);
  });

  it("menghitung SHA-256 deterministik sesuai crypto Node.js", () => {
    const expected = crypto.createHash("sha256").update(PNG_BUF).digest("hex");
    const res = validateAttachmentBuffer({
      originalName: "bukti.png",
      buffer: PNG_BUF,
      declaredMimeType: "image/png",
    });
    expect(res.sha256).toBe(expected);
    expect(res.sha256).toHaveLength(64);
  });
});
