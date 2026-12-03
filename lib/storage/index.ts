import { loadStorageConfig, type StorageConfig } from "@/lib/storage/config";
import { LocalStorageDriver } from "@/lib/storage/local-driver";
import { S3StorageDriver, type S3LikeClient } from "@/lib/storage/s3-driver";
import type { AttachmentStorage } from "@/lib/storage/types";

export { loadStorageConfig, type LocalStorageConfig, type S3StorageConfig, type StorageConfig } from "@/lib/storage/config";
export { buildAttachmentStorageKey, validateStorageKey, type BuildAttachmentKeyInput } from "@/lib/storage/key";
export { LocalStorageDriver } from "@/lib/storage/local-driver";
export { S3StorageDriver, type S3LikeClient } from "@/lib/storage/s3-driver";
export {
  StorageConfigError,
  StorageError,
  StorageNotFoundError,
  StoragePathError,
  type AttachmentStorage,
  type GetObjectStreamResult,
  type PutObjectInput,
  type PutObjectResult,
  type StorageDriverName,
} from "@/lib/storage/types";

export function createAttachmentStorage(
  config: StorageConfig = loadStorageConfig(),
  s3ClientOverride?: S3LikeClient,
): AttachmentStorage {
  if (config.driver === "local") {
    return new LocalStorageDriver(config.rootDir);
  }
  return new S3StorageDriver(config, s3ClientOverride);
}

let cachedStorage: AttachmentStorage | null = null;

export function getAttachmentStorage(): AttachmentStorage {
  if (!cachedStorage) {
    cachedStorage = createAttachmentStorage();
  }
  return cachedStorage;
}

export function resetAttachmentStorageCache(): void {
  cachedStorage = null;
}
