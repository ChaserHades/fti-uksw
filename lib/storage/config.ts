import * as path from "node:path";
import { StorageConfigError, type StorageDriverName } from "@/lib/storage/types";

export interface LocalStorageConfig {
  driver: "local";
  rootDir: string;
}

export interface S3StorageConfig {
  driver: "s3";
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export type StorageConfig = LocalStorageConfig | S3StorageConfig;

const DEFAULT_LOCAL_ROOT = "./storage/private";

function parseBoolean(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
}

export function loadStorageConfig(
  env: Record<string, string | undefined> = process.env,
  cwd: string = typeof process.cwd === "function" ? process.cwd() : ".",
): StorageConfig {
  const rawDriver = (env.STORAGE_DRIVER ?? "local").trim().toLowerCase();
  if (rawDriver !== "local" && rawDriver !== "s3") {
    throw new StorageConfigError(
      `STORAGE_DRIVER tidak valid: "${rawDriver}". Gunakan "local" atau "s3".`,
    );
  }
  const driver: StorageDriverName = rawDriver;

  if (driver === "local") {
    const rawRoot = (env.STORAGE_LOCAL_ROOT ?? DEFAULT_LOCAL_ROOT).trim();
    if (!rawRoot) {
      throw new StorageConfigError("STORAGE_LOCAL_ROOT tidak boleh kosong.");
    }
    const resolvedRoot = path.isAbsolute(rawRoot)
      ? path.resolve(rawRoot)
      : path.resolve(cwd, rawRoot);
    return {
      driver: "local",
      rootDir: resolvedRoot,
    };
  }

  const bucket = (env.S3_BUCKET ?? "").trim();
  const accessKeyId = (env.S3_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (env.S3_SECRET_ACCESS_KEY ?? "").trim();
  const region = (env.S3_REGION ?? "auto").trim() || "auto";
  const endpoint = (env.S3_ENDPOINT ?? "").trim() || undefined;
  const forcePathStyle = parseBoolean(env.S3_FORCE_PATH_STYLE, false);

  const missing: string[] = [];
  if (!bucket) missing.push("S3_BUCKET");
  if (!accessKeyId) missing.push("S3_ACCESS_KEY_ID");
  if (!secretAccessKey) missing.push("S3_SECRET_ACCESS_KEY");
  if (missing.length > 0) {
    throw new StorageConfigError(
      `Konfigurasi S3 belum lengkap. Environment variable wajib diisi: ${missing.join(", ")}.`,
    );
  }

  return {
    driver: "s3",
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
  };
}
