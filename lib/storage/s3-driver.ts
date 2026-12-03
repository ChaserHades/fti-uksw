import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { S3StorageConfig } from "@/lib/storage/config";
import { validateStorageKey } from "@/lib/storage/key";
import {
  StorageError,
  StorageNotFoundError,
  type AttachmentStorage,
  type GetObjectStreamResult,
  type PutObjectInput,
  type PutObjectResult,
} from "@/lib/storage/types";

export interface S3LikeClient {
  send(command: unknown): Promise<unknown>;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    e.name === "NoSuchKey" ||
    e.name === "NotFound" ||
    e.Code === "NoSuchKey" ||
    e.$metadata?.httpStatusCode === 404
  );
}

async function toNodeReadable(body: unknown, key: string): Promise<Readable> {
  if (!body) {
    throw new StorageNotFoundError(key);
  }
  if (body instanceof Readable) {
    return body;
  }
  if (
    typeof body === "object" &&
    "transformToByteArray" in body &&
    typeof (body as { transformToByteArray: unknown }).transformToByteArray === "function"
  ) {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Readable.from(Buffer.from(bytes));
  }
  if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    return Readable.from(Buffer.from(body));
  }
  throw new StorageError("S3_INVALID_BODY", "Format stream respons S3 tidak dikenali.");
}

/**
 * Driver penyimpanan S3-compatible (Cloudflare R2, MinIO, AWS S3).
 * Credential tidak pernah ditulis hardcoded maupun dicetak ke log/error.
 */
export class S3StorageDriver implements AttachmentStorage {
  readonly driver = "s3" as const;
  private readonly bucket: string;
  private readonly client: S3LikeClient;

  constructor(config: S3StorageConfig, clientOverride?: S3LikeClient) {
    this.bucket = config.bucket;
    this.client =
      clientOverride ??
      new S3Client({
        region: config.region,
        endpoint: config.endpoint,
        forcePathStyle: config.forcePathStyle,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      });
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const validKey = validateStorageKey(input.key);
    try {
      const response = (await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: validKey,
          Body: input.body,
          ContentType: input.contentType,
          Metadata: input.metadata,
        }),
      )) as { ETag?: string } | undefined;

      return {
        driver: this.driver,
        key: validKey,
        sizeBytes: input.body.length,
        etag: response?.ETag,
      };
    } catch (err) {
      if (err instanceof StorageError) throw err;
      throw new StorageError("S3_PUT_FAILED", "Gagal mengunggah file ke object storage.", {
        cause: err,
      });
    }
  }

  async getObjectStream(key: string): Promise<GetObjectStreamResult> {
    const validKey = validateStorageKey(key);
    try {
      const response = (await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: validKey,
        }),
      )) as { Body?: unknown; ContentType?: string; ContentLength?: number } | undefined;

      const stream = await toNodeReadable(response?.Body, validKey);
      return {
        stream,
        contentType: response?.ContentType,
        contentLength: response?.ContentLength,
      };
    } catch (err) {
      if (err instanceof StorageError) throw err;
      if (isNotFoundError(err)) {
        throw new StorageNotFoundError(validKey);
      }
      throw new StorageError("S3_GET_FAILED", "Gagal mengambil file dari object storage.", {
        cause: err,
      });
    }
  }

  async deleteObject(key: string): Promise<void> {
    const validKey = validateStorageKey(key);
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: validKey,
        }),
      );
    } catch (err) {
      if (isNotFoundError(err)) {
        return;
      }
      if (err instanceof StorageError) throw err;
      throw new StorageError("S3_DELETE_FAILED", "Gagal menghapus file dari object storage.", {
        cause: err,
      });
    }
  }
}
