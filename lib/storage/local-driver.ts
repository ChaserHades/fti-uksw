import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { validateStorageKey } from "@/lib/storage/key";
import {
  StorageConfigError,
  StorageError,
  StorageNotFoundError,
  StoragePathError,
  type AttachmentStorage,
  type GetObjectStreamResult,
  type PutObjectInput,
  type PutObjectResult,
} from "@/lib/storage/types";

function isInsideDirectory(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Driver penyimpanan lokal untuk development atau server ber-filesystem persisten.
 * Menolak konfigurasi root di dalam folder `public/` dan menahan path traversal.
 */
export class LocalStorageDriver implements AttachmentStorage {
  readonly driver = "local" as const;
  private readonly rootDir: string;

  constructor(rootDir: string, publicDir: string = path.resolve(process.cwd(), "public")) {
    if (!rootDir || !rootDir.trim()) {
      throw new StorageConfigError("rootDir untuk LocalStorageDriver wajib diisi.");
    }
    const resolvedRoot = path.resolve(rootDir);
    const resolvedPublic = path.resolve(publicDir);

    if (
      resolvedRoot === resolvedPublic ||
      isInsideDirectory(resolvedPublic, resolvedRoot)
    ) {
      throw new StorageConfigError(
        "LocalStorageDriver tidak boleh menggunakan direktori di dalam public/.",
      );
    }

    this.rootDir = resolvedRoot;
  }

  private resolveSafePath(key: string): string {
    const validKey = validateStorageKey(key);
    const targetPath = path.resolve(this.rootDir, ...validKey.split("/"));
    if (!isInsideDirectory(this.rootDir, targetPath)) {
      throw new StoragePathError("Akses path di luar root storage ditolak.");
    }
    return targetPath;
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const filePath = this.resolveSafePath(input.key);
    try {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      await fsp.writeFile(filePath, input.body);
      return {
        driver: this.driver,
        key: input.key,
        sizeBytes: input.body.length,
      };
    } catch (err) {
      if (err instanceof StorageError) throw err;
      throw new StorageError("LOCAL_PUT_FAILED", "Gagal menyimpan file ke local storage.", {
        cause: err,
      });
    }
  }

  async getObjectStream(key: string): Promise<GetObjectStreamResult> {
    const filePath = this.resolveSafePath(key);
    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        throw new StorageNotFoundError(key);
      }
      const stream = fs.createReadStream(filePath);
      return {
        stream,
        contentLength: stat.size,
      };
    } catch (err) {
      if (err instanceof StorageError) throw err;
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        throw new StorageNotFoundError(key);
      }
      throw new StorageError("LOCAL_GET_FAILED", "Gagal membaca file dari local storage.", {
        cause: err,
      });
    }
  }

  async deleteObject(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    try {
      await fsp.unlink(filePath);
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        // Penghapusan idempoten: bila file sudah tidak ada, tidak dianggap gagal.
        return;
      }
      throw new StorageError("LOCAL_DELETE_FAILED", "Gagal menghapus file dari local storage.", {
        cause: err,
      });
    }
  }
}
