import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isCloudEdition } from "./edition";
import { getDatabaseDriver, getDatabaseUrl, getDbPath } from "./db";
import { mainS3Config, resolveS3RegionConfig, s3EncryptionParams } from "./storage/blob";
import { eraseOldBackups } from "./storage/deleted-files";

export interface BackupManifest {
  version: 1;
  createdAt: string;
  driver: "sqlite" | "postgres";
  dbFile: string;
  dbSha256: string;
  storageIncluded: boolean;
  storageFileCount: number;
  storageFiles: Record<string, string>; // relative path -> sha256
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function listFilesRecursive(dir: string, baseDir = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

function copyDirRecursive(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function getDefaultStorageDir(): string {
  return (
    process.env.ZINQ_STORAGE_DIR ||
    path.join(process.cwd(), "data", "storage")
  );
}

export function createBackup(options?: {
  outPath?: string;
  dbPath?: string;
  storageDir?: string;
  databaseUrl?: string;
  driver?: "sqlite" | "postgres";
  includeStorage?: boolean;
}): { archivePath: string; manifest: BackupManifest } {
  const driver =
    options?.driver ||
    (options?.databaseUrl ? "postgres" : getDatabaseDriver());
  const dbPath = options?.dbPath || getDbPath();
  const databaseUrl = options?.databaseUrl || getDatabaseUrl();
  const storageDir = options?.storageDir || getDefaultStorageDir();
  const includeStorage = options?.includeStorage !== false;

  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .slice(0, 19);
  const outPath = path.resolve(
    options?.outPath ||
      path.join(process.cwd(), "data", "backups", `zinq-backup-${timestamp}.tar.gz`)
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-backup-"));
  try {
    let dbFile = "zinq.db";
    if (driver === "postgres") {
      if (!databaseUrl) {
        throw new Error("DATABASE_URL is required for PostgreSQL backups");
      }
      dbFile = "zinq.pgdump";
      const dumpOut = path.join(stagingDir, dbFile);
      execFileSync(
        "pg_dump",
        ["--format=custom", "--no-owner", "--no-privileges", `--file=${dumpOut}`, databaseUrl],
        { stdio: "pipe" }
      );
    } else {
      if (!fs.existsSync(dbPath)) {
        throw new Error(`SQLite database not found at ${dbPath}`);
      }
      const snapshotPath = path.join(stagingDir, dbFile);
      const db = new DatabaseSync(dbPath);
      try {
        // VACUUM INTO produces a clean, WAL-safe, consistent snapshot
        const escaped = snapshotPath.replace(/'/g, "''");
        db.exec(`VACUUM INTO '${escaped}'`);
      } finally {
        db.close();
      }
    }

    const dbSha256 = sha256File(path.join(stagingDir, dbFile));
    const storageFiles: Record<string, string> = {};
    let storageIncluded = false;

    if (includeStorage && fs.existsSync(storageDir)) {
      const stagedStorage = path.join(stagingDir, "storage");
      copyDirRecursive(storageDir, stagedStorage);
      const relFiles = listFilesRecursive(stagedStorage);
      for (const rel of relFiles) {
        storageFiles[rel] = sha256File(path.join(stagedStorage, rel));
      }
      storageIncluded = true;
    }

    const manifest: BackupManifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      driver,
      dbFile,
      dbSha256,
      storageIncluded,
      storageFileCount: Object.keys(storageFiles).length,
      storageFiles,
    };

    fs.writeFileSync(
      path.join(stagingDir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      "utf8"
    );

    execFileSync("tar", ["-czf", outPath, "-C", stagingDir, "."], {
      stdio: "pipe",
    });

    return { archivePath: outPath, manifest };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function verifyBackup(archivePath: string): {
  ok: boolean;
  manifest?: BackupManifest;
  errors: string[];
} {
  const absArchive = path.resolve(archivePath);
  if (!fs.existsSync(absArchive)) {
    return { ok: false, errors: [`Archive not found: ${absArchive}`] };
  }

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-verify-"));
  const errors: string[] = [];
  try {
    execFileSync("tar", ["-xzf", absArchive, "-C", stagingDir], {
      stdio: "pipe",
    });

    const manifestPath = path.join(stagingDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return { ok: false, errors: ["Missing manifest.json in backup archive"] };
    }

    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf8")
    ) as BackupManifest;

    const dbPath = path.join(stagingDir, manifest.dbFile);
    if (!fs.existsSync(dbPath)) {
      errors.push(`Missing database file: ${manifest.dbFile}`);
    } else if (sha256File(dbPath) !== manifest.dbSha256) {
      errors.push(`Checksum mismatch for ${manifest.dbFile}`);
    }

    if (manifest.storageIncluded) {
      for (const [rel, expectedHash] of Object.entries(
        manifest.storageFiles || {}
      )) {
        const full = path.join(stagingDir, "storage", rel);
        if (!fs.existsSync(full)) {
          errors.push(`Missing storage file: ${rel}`);
        } else if (sha256File(full) !== expectedHash) {
          errors.push(`Checksum mismatch for storage/${rel}`);
        }
      }
    }

    return { ok: errors.length === 0, manifest, errors };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function restoreBackup(
  archivePath: string,
  options?: {
    dbPath?: string;
    storageDir?: string;
    databaseUrl?: string;
    force?: boolean;
  }
): {
  restoredDb: string;
  restoredFiles: number;
  manifest: BackupManifest;
} {
  const absArchive = path.resolve(archivePath);
  const check = verifyBackup(absArchive);
  if (!check.ok || !check.manifest) {
    throw new Error(
      `Backup verification failed: ${check.errors.join("; ")}`
    );
  }

  const manifest = check.manifest;
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-restore-"));
  try {
    execFileSync("tar", ["-xzf", absArchive, "-C", stagingDir], {
      stdio: "pipe",
    });

    let restoredDb = "";
    if (manifest.driver === "postgres") {
      const databaseUrl = options?.databaseUrl || getDatabaseUrl();
      if (!databaseUrl) {
        throw new Error(
          "DATABASE_URL is required to restore a PostgreSQL backup"
        );
      }
      const dumpPath = path.join(stagingDir, manifest.dbFile);
      // The backup tool can be newer than the database (17 and later write a
      // setting PostgreSQL 16 doesn't know), which made pg_restore report a
      // failure. So turn the backup into SQL, leave that line out, and run the
      // rest in one transaction: the database is restored fully or not at all.
      const sqlPath = path.join(stagingDir, "restore.sql");
      execFileSync(
        "pg_restore",
        ["--clean", "--if-exists", "--no-owner", "--no-privileges", `--file=${sqlPath}`, dumpPath],
        { stdio: "pipe" }
      );
      execFileSync(
        "sh",
        [
          "-c",
          `sed '1,60{/^SET transaction_timeout = /d;}' "$1" | psql "$2" --quiet --no-psqlrc --set=ON_ERROR_STOP=1 --single-transaction --output=/dev/null`,
          "restore",
          sqlPath,
          databaseUrl,
        ],
        { stdio: "pipe" }
      );
      restoredDb = "postgresql";
    } else {
      const targetDb = path.resolve(options?.dbPath || getDbPath());
      if (fs.existsSync(targetDb) && !options?.force) {
        throw new Error(
          `Target database already exists at ${targetDb}. Pass --force to overwrite.`
        );
      }

      fs.mkdirSync(path.dirname(targetDb), { recursive: true });
      if (fs.existsSync(targetDb)) {
        const safetyCopy = `${targetDb}.pre-restore-${Date.now()}`;
        fs.copyFileSync(targetDb, safetyCopy);
      }

      // Remove stale SQLite WAL/SHM files before replacing DB
      for (const suffix of ["-wal", "-shm"]) {
        if (fs.existsSync(`${targetDb}${suffix}`)) {
          fs.unlinkSync(`${targetDb}${suffix}`);
        }
      }

      fs.copyFileSync(path.join(stagingDir, manifest.dbFile), targetDb);
      restoredDb = targetDb;
    }

    let restoredFiles = 0;
    const targetStorage = path.resolve(
      options?.storageDir || getDefaultStorageDir()
    );
    const stagedStorage = path.join(stagingDir, "storage");
    if (manifest.storageIncluded && fs.existsSync(stagedStorage)) {
      copyDirRecursive(stagedStorage, targetStorage);
      restoredFiles = manifest.storageFileCount;
    }

    return { restoredDb, restoredFiles, manifest };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export interface BackupS3Config {
  bucket: string;
  endpoint?: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
}

export function getBackupS3Config(): BackupS3Config | null {
  const main = mainS3Config();
  const bucket = (
    process.env.ZINQ_BACKUP_S3_BUCKET_US ||
    process.env.ZINQ_BACKUP_S3_BUCKET ||
    main?.bucket ||
    ""
  ).trim();
  const accessKeyId = main?.accessKeyId || "";
  const secretAccessKey = main?.secretAccessKey || "";
  if (!bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  const prefixRaw = (process.env.ZINQ_BACKUP_S3_PREFIX || "backups/").trim();
  const prefix = prefixRaw.endsWith("/") ? prefixRaw : `${prefixRaw}/`;
  return {
    bucket,
    endpoint: main?.endpoint || "https://s3.us-west-004.backblazeb2.com",
    region: main?.region || "us-west-004",
    accessKeyId,
    secretAccessKey,
    prefix,
  };
}

/** The EU copy of the nightly backup: ZINQ_BACKUP_S3_BUCKET_EU, opened with the EU storage key. */
export function getEuBackupS3Config(): BackupS3Config | null {
  const bucket = (process.env.ZINQ_BACKUP_S3_BUCKET_EU || "").trim();
  const eu = (process.env.ZINQ_S3_BUCKET_EU || "").trim() ? resolveS3RegionConfig("eu") : null;
  if (!bucket || !eu?.accessKeyId || !eu.secretAccessKey) return null;
  const main = getBackupS3Config();
  if (main && main.bucket === bucket && main.endpoint === eu.endpoint) return null;
  const prefixRaw = (process.env.ZINQ_BACKUP_S3_PREFIX || "backups/").trim();
  return {
    bucket,
    endpoint: eu.endpoint,
    region: eu.region,
    accessKeyId: eu.accessKeyId,
    secretAccessKey: eu.secretAccessKey,
    prefix: prefixRaw.endsWith("/") ? prefixRaw : `${prefixRaw}/`,
  };
}

function createS3Client(cfg: BackupS3Config): S3Client {
  return new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: Boolean(cfg.endpoint),
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

export async function uploadBackupToS3(
  archivePath: string,
  customKey?: string,
  cfg: BackupS3Config | null = getBackupS3Config()
): Promise<{ bucket: string; key: string; uri: string }> {
  if (!cfg) {
    throw new Error(
      "Backblaze B2 backup is not configured. Set ZINQ_S3_BUCKET_US, ZINQ_S3_ACCESS_KEY_ID_US, and ZINQ_S3_SECRET_ACCESS_KEY_US."
    );
  }
  const client = createS3Client(cfg);
  const key = customKey || `${cfg.prefix}${path.basename(archivePath)}`;
  const body = fs.readFileSync(archivePath);
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: body,
      ContentType: "application/gzip",
      ...s3EncryptionParams(cfg.endpoint),
    })
  );
  return { bucket: cfg.bucket, key, uri: `s3://${cfg.bucket}/${key}` };
}

export async function listS3Backups(): Promise<
  Array<{ key: string; size: number; lastModified?: string }>
> {
  const cfg = getBackupS3Config();
  if (!cfg) {
    throw new Error("Backblaze B2 backup is not configured.");
  }
  const client = createS3Client(cfg);
  const res = await client.send(
    new ListObjectsV2Command({
      Bucket: cfg.bucket,
      Prefix: cfg.prefix,
    })
  );
  return (res.Contents || [])
    .filter((o) => Boolean(o.Key))
    .map((o) => ({
      key: o.Key!,
      size: o.Size || 0,
      lastModified: o.LastModified?.toISOString(),
    }))
    .sort((a, b) => (b.lastModified || "").localeCompare(a.lastModified || ""));
}

export async function downloadBackupFromS3(
  s3UriOrKey: string,
  destPath?: string
): Promise<string> {
  const cfg = getBackupS3Config();
  if (!cfg) {
    throw new Error("Backblaze B2 backup is not configured.");
  }
  let store = cfg;
  let bucket = cfg.bucket;
  let key = s3UriOrKey;
  const s3Match = s3UriOrKey.match(/^s3:\/\/([^/]+)\/(.+)$/);
  if (s3Match) {
    bucket = s3Match[1];
    key = s3Match[2];
    const eu = getEuBackupS3Config();
    if (eu && bucket === eu.bucket && bucket !== cfg.bucket) store = eu;
  }

  const client = createS3Client(store);
  const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!res.Body) {
    throw new Error(`Empty response downloading s3://${bucket}/${key}`);
  }
  const bytes = await res.Body.transformToByteArray();
  const out =
    destPath ||
    path.join(os.tmpdir(), `zinq-s3-restore-${Date.now()}-${path.basename(key)}`);
  fs.writeFileSync(out, Buffer.from(bytes));
  return out;
}

export async function restoreFromS3(
  s3UriOrKey: string,
  options?: {
    dbPath?: string;
    storageDir?: string;
    databaseUrl?: string;
    force?: boolean;
  }
) {
  const localTmp = await downloadBackupFromS3(s3UriOrKey);
  try {
    return restoreBackup(localTmp, options);
  } finally {
    fs.rmSync(localTmp, { force: true });
  }
}

export async function runNightlyBackup(options?: {
  requireS3?: boolean;
  retentionDays?: number;
}) {
  const { archivePath, manifest } = createBackup();
  let s3Result: { bucket: string; key: string; uri: string } | null = null;
  const cfg = getBackupS3Config();
  // One region failing must not stop the copy to the other.
  const failures: string[] = [];
  if (cfg) {
    try {
      s3Result = await uploadBackupToS3(archivePath);
    } catch (err) {
      failures.push(`main copy: ${err instanceof Error ? err.message : err}`);
    }
  }
  let s3EuResult: { bucket: string; key: string; uri: string } | null = null;
  const euCfg = getEuBackupS3Config();
  if (euCfg) {
    try {
      s3EuResult = await uploadBackupToS3(archivePath, undefined, euCfg);
    } catch (err) {
      failures.push(`EU copy: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (failures.length) throw new Error(`Backup upload failed (${failures.join("; ")})`);
  if (!cfg && !euCfg && options?.requireS3) {
    throw new Error("Backblaze B2 backup is not configured.");
  }

  // A new backup is safely stored, so old ones can go (Privacy Policy: copies
  // in backups are removed within 30 days). Only on Zinq Cloud.
  let erasedBackups = 0;
  if (isCloudEdition()) {
    for (const store of [cfg, euCfg]) {
      if (!store) continue;
      try {
        erasedBackups += await eraseOldBackups(
          { region: store.region, bucket: store.bucket, client: createS3Client(store) },
          store.prefix
        );
      } catch (err) {
        console.error("[Zinq Backup] old backups not removed, next run tries again:", err instanceof Error ? err.name : err);
      }
    }
  }

  // Prune old local backups
  const retentionDays =
    options?.retentionDays ?? Number(process.env.ZINQ_BACKUP_RETENTION_DAYS || 7);
  if (retentionDays > 0) {
    const backupDir = path.dirname(archivePath);
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    for (const file of fs.readdirSync(backupDir)) {
      if (!file.startsWith("zinq-backup-") || !file.endsWith(".tar.gz")) continue;
      const full = path.join(backupDir, file);
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoff && full !== archivePath) {
        fs.unlinkSync(full);
      }
    }
  }

  return { archivePath, manifest, s3: s3Result, s3Eu: s3EuResult, erasedBackups };
}
