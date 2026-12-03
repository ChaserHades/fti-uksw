import type { Readable } from "node:stream";

export type StorageDriverName = "local" | "s3";

export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
}

export interface PutObjectResult {
  driver: StorageDriverName;
  key: string;
  sizeBytes: number;
  etag?: string;
}

export interface GetObjectStreamResult {
  stream: Readable;
  contentType?: string;
  contentLength?: number;
}

export interface AttachmentStorage {
  readonly driver: StorageDriverName;
  putObject(input: PutObjectInput): Promise<PutObjectResult>;
  getObjectStream(key: string): Promise<GetObjectStreamResult>;
  deleteObject(key: string): Promise<void>;
}

export class StorageError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageError";
    this.code = code;
  }
}

export class StorageConfigError extends StorageError {
  constructor(message: string) {
    super("STORAGE_CONFIG_ERROR", message);
    this.name = "StorageConfigError";
  }
}

export class StoragePathError extends StorageError {
  constructor(message: string) {
    super("STORAGE_PATH_ERROR", message);
    this.name = "StoragePathError";
  }
}

export class StorageNotFoundError extends StorageError {
  constructor(key: string) {
    super("STORAGE_NOT_FOUND", `Objek lampiran tidak ditemukan: ${key}`);
    this.name = "StorageNotFoundError";
  }
}
