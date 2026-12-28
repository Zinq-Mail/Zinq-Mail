import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { DatabaseSync } from "node:sqlite";
import { isCloudEdition } from "../edition";
import { regionalS3Clients, setBlobDeleteRecorder } from "./blob";

/**
 * Deleted files are erased for good within 30 days, as the Privacy Policy says.
 *
 * Backblaze keeps old versions: a normal delete only hides a file. So every
 * delete is written down here with the team it belonged to, and a daily job
 * erases all versions once the time is up. The record holds the file's name
 * in storage, the team, the region and the dates; never an address, a subject
 * or any content. It stays for 90 days after the erase, like other logs.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** One day less than the promised 30, because the job runs once a day. */
export const ERASE_AFTER_DAYS = 29;
export const ERASE_LOG_DAYS = 90;
const ERASE_BATCH = 2000;
/** Only files Zinq writes are ever looked at. */
const PREFIXES = ["raw/", "attachments/", "quarantine/", "forward/", "protected/", "big-files/", "image-cache/"];

const ready = new WeakSet<object>();
export function ensureDeletedFilesTable(db: DatabaseSync) {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS deleted_files (
    storage_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT '',
    data_region TEXT NOT NULL DEFAULT '',
    deleted_at TEXT NOT NULL,
    erase_after TEXT NOT NULL,
    erased_at TEXT NOT NULL DEFAULT ''
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_deleted_files_due ON deleted_files(erased_at, erase_after)");
  ready.add(db);
}

/** A query on a table that may not exist yet on this install. */
function first<T>(db: DatabaseSync, sql: string, ...params: string[]): T | undefined {
  try {
    return db.prepare(sql).get(...params) as T | undefined;
  } catch (err) {
    if (/no such table|does not exist/i.test(err instanceof Error ? err.message : String(err))) return undefined;
    throw err;
  }
}

/** The team a file belongs to. Works before and after its row is gone where the name tells. */
function ownerOf(db: DatabaseSync, key: string): string {
  const [kind, a, b] = key.split("/");
  const byUser = (userId: string) => first<{ org_id: string }>(db, "SELECT org_id FROM users WHERE id = ?", userId)?.org_id;
  if (kind === "quarantine") return a || "";
  if (kind === "protected" || kind === "big-files") return byUser(a || "") || "";
  if (kind === "forward") return first<{ org_id: string }>(db, "SELECT org_id FROM forward_queue WHERE raw_key = ? LIMIT 1", key)?.org_id || "";
  if (kind === "raw" || (kind === "attachments" && b)) {
    const messageId = kind === "raw" ? (a || "").replace(/\.eml(\.zk)?$/, "") : a;
    return (
      first<{ org_id: string }>(db, "SELECT u.org_id FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?", messageId)?.org_id ||
      first<{ org_id: string }>(db, "SELECT u.org_id FROM messages m JOIN users u ON u.id = m.user_id WHERE m.raw_storage_key = ? LIMIT 1", key)?.org_id ||
      ""
    );
  }
  return ""; // Saved email images are shared by all teams.
}

/** True while anything in Zinq still uses the file. Such a file is never erased. */
export function isFileInUse(db: DatabaseSync, key: string): boolean {
  const [kind, , b] = key.split("/");
  if (first(db, "SELECT 1 AS x FROM messages WHERE raw_storage_key = ? LIMIT 1", key)) return true;
  if (first(db, "SELECT 1 AS x FROM attachments WHERE storage_key = ? LIMIT 1", key)) return true;
  if (kind === "quarantine") return Boolean(first(db, "SELECT 1 AS x FROM quarantined_messages WHERE raw_blob_key = ? AND status = 'held' LIMIT 1", key));
  if (kind === "forward") return Boolean(first(db, "SELECT 1 AS x FROM forward_queue WHERE raw_key = ? AND status IN ('pending', 'processing') LIMIT 1", key));
  if (kind === "protected") return Boolean(first(db, "SELECT 1 AS x FROM protected_messages WHERE id = ?", b || ""));
  if (kind === "big-files") return Boolean(first(db, "SELECT 1 AS x FROM big_files WHERE id = ?", b || ""));
  if (kind === "image-cache") return Boolean(first(db, "SELECT 1 AS x FROM image_cache WHERE url_hash = ?", b || ""));
  return false;
}

/** Writes a delete down. Never throws: a mail must stay deletable. */
export function recordDeletedFile(db: DatabaseSync, key: string, deletedAt = new Date(), orgId?: string): void {
  if (!PREFIXES.some((p) => key.startsWith(p))) return;
  try {
    ensureDeletedFilesTable(db);
    // One delete reaches several stores: the first one already wrote it down.
    if (first(db, "SELECT 1 AS x FROM deleted_files WHERE storage_key = ? AND erased_at = ''", key)) return;
    const org = orgId ?? ownerOf(db, key);
    const region = org ? first<{ data_region: string | null }>(db, "SELECT data_region FROM organisations WHERE id = ?", org)?.data_region || "" : "";
    const eraseAfter = new Date(deletedAt.getTime() + ERASE_AFTER_DAYS * DAY_MS).toISOString();
    // A name used again after an erase starts a new period; a repeated delete keeps the first date.
    db.prepare("DELETE FROM deleted_files WHERE storage_key = ? AND erased_at <> ''").run(key);
    db.prepare(
      "INSERT INTO deleted_files (storage_key, org_id, data_region, deleted_at, erase_after) VALUES (?, ?, ?, ?, ?) ON CONFLICT (storage_key) DO NOTHING"
    ).run(key, org, region, deletedAt.toISOString(), eraseAfter);
  } catch (err) {
    console.error("[Zinq Storage] could not write down a deleted file:", err instanceof Error ? err.message : err);
  }
}

/**
 * Called once per process, so every delete in the app is written down. Only on
 * Zinq Cloud: whoever hosts Zinq themselves decides how long their storage
 * keeps old versions.
 */
export function trackDeletedFiles(db: DatabaseSync): void {
  if (isCloudEdition()) setBlobDeleteRecorder((key) => recordDeletedFile(db, key));
}

type Store = { region: string; bucket: string; client: S3Client };
type Version = { id: string; hidden: boolean; latest: boolean; at?: Date };

async function* listVersions(store: Store, prefix: string): AsyncGenerator<{ key: string } & Version> {
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  for (;;) {
    const page = await store.client.send(
      new ListObjectVersionsCommand({ Bucket: store.bucket, Prefix: prefix, KeyMarker, VersionIdMarker })
    );
    for (const v of page.Versions || []) {
      if (v.Key && v.VersionId) yield { key: v.Key, id: v.VersionId, hidden: false, latest: Boolean(v.IsLatest), at: v.LastModified };
    }
    for (const v of page.DeleteMarkers || []) {
      if (v.Key && v.VersionId) yield { key: v.Key, id: v.VersionId, hidden: true, latest: Boolean(v.IsLatest), at: v.LastModified };
    }
    if (!page.IsTruncated) return;
    KeyMarker = page.NextKeyMarker;
    VersionIdMarker = page.NextVersionIdMarker;
  }
}

async function eraseAllVersions(store: Store, key: string): Promise<number> {
  const ids: string[] = [];
  for await (const v of listVersions(store, key)) if (v.key === key) ids.push(v.id);
  for (const VersionId of ids) {
    await store.client.send(new DeleteObjectCommand({ Bucket: store.bucket, Key: key, VersionId }));
  }
  return ids.length;
}

/**
 * Files that are hidden in storage but were deleted before Zinq wrote deletes
 * down. Their team is only known if the name still tells.
 */
export async function findUnrecordedDeletedFiles(
  db: DatabaseSync,
  stores: Store[] = regionalS3Clients()
): Promise<Array<{ key: string; region: string; deletedAt: Date }>> {
  const found: Array<{ key: string; region: string; deletedAt: Date }> = [];
  for (const store of stores) {
    for (const prefix of PREFIXES) {
      const hidden = new Map<string, Date>();
      const withData = new Set<string>();
      for await (const v of listVersions(store, prefix)) {
        if (v.hidden && v.latest) hidden.set(v.key, v.at || new Date());
        if (!v.hidden) withData.add(v.key);
      }
      for (const [key, deletedAt] of hidden) {
        if (!withData.has(key) || isFileInUse(db, key)) continue;
        if (first(db, "SELECT 1 AS x FROM deleted_files WHERE storage_key = ? AND erased_at = ''", key)) continue;
        found.push({ key, region: store.region, deletedAt });
      }
    }
  }
  return found;
}

export interface EraseResult {
  recorded: number;
  erased: number;
  kept: number;
  failed: number;
}

/** Daily job: erases every version of files deleted long enough ago. */
export async function eraseDeletedFiles(
  db: DatabaseSync,
  now = new Date(),
  stores: Store[] = regionalS3Clients()
): Promise<EraseResult> {
  const result: EraseResult = { recorded: 0, erased: 0, kept: 0, failed: 0 };
  if (!isCloudEdition() || !stores.length) return result;
  ensureDeletedFilesTable(db);

  // Files deleted before this list existed get their real delete date.
  for (const f of await findUnrecordedDeletedFiles(db, stores)) {
    recordDeletedFile(db, f.key, f.deletedAt);
    result.recorded++;
  }

  const due = db
    .prepare("SELECT storage_key FROM deleted_files WHERE erased_at = '' AND erase_after <= ? ORDER BY erase_after LIMIT ?")
    .all(now.toISOString(), ERASE_BATCH) as Array<{ storage_key: string }>;
  for (const { storage_key: key } of due) {
    if (isFileInUse(db, key)) {
      // Used again (or never really deleted): it isn't a deleted file any more.
      db.prepare("DELETE FROM deleted_files WHERE storage_key = ?").run(key);
      result.kept++;
      continue;
    }
    try {
      for (const store of stores) await eraseAllVersions(store, key);
      db.prepare("UPDATE deleted_files SET erased_at = ? WHERE storage_key = ?").run(now.toISOString(), key);
      result.erased++;
    } catch (err) {
      result.failed++; // Stays on the list, so the next run tries again.
      if (result.failed === 1) console.error("[Zinq Storage] erase failed, will try again:", err instanceof Error ? err.name : err);
    }
  }
  db.prepare("DELETE FROM deleted_files WHERE erased_at <> '' AND erased_at < ?").run(
    new Date(now.getTime() - ERASE_LOG_DAYS * DAY_MS).toISOString()
  );
  return result;
}

/** Backups older than this many days are removed from storage. */
export const BACKUP_KEEP_DAYS = 29;
/** Never fewer than this many backups, however old they are. */
export const BACKUP_KEEP_MIN = 7;

/**
 * Old backups in one bucket, oldest last. Reads only.
 *
 * Backups made before they were split by region (zinq-backup-<time>) hold the
 * teams of both regions. They go as soon as the bucket has a week of backups
 * by region (zinq-backup-us-<time>), instead of after 29 days.
 */
export async function findOldBackups(store: Store, prefix: string, now = new Date()): Promise<string[]> {
  const newest = new Map<string, number>();
  for await (const v of listVersions(store, prefix)) {
    if (!/^zinq-backup-((us|eu)-)?[0-9T-]+\.tar\.gz$/.test(v.key.slice(prefix.length))) continue;
    if (!v.hidden) newest.set(v.key, Math.max(newest.get(v.key) || 0, v.at?.getTime() || now.getTime()));
  }
  const cutoff = now.getTime() - BACKUP_KEEP_DAYS * DAY_MS;
  const byRegion = (key: string) => /^zinq-backup-(us|eu)-/.test(key.slice(prefix.length));
  const nights = new Set([...newest].filter(([key]) => byRegion(key)).map(([, at]) => new Date(at).toISOString().slice(0, 10)));
  const splitIsSafe = nights.size >= BACKUP_KEEP_MIN;
  return [...newest]
    .sort((a, b) => b[1] - a[1])
    .filter(([key, at], i) => (splitIsSafe && !byRegion(key)) || (i >= BACKUP_KEEP_MIN && at < cutoff))
    .map(([key]) => key);
}

/** Run only after a new backup was stored in the same bucket. */
export async function eraseOldBackups(store: Store, prefix: string, now = new Date()): Promise<number> {
  const old = await findOldBackups(store, prefix, now);
  for (const key of old) await eraseAllVersions(store, key);
  return old.length;
}
