import type { DatabaseSync } from "node:sqlite";
import { deleteBlob } from "../account/deletion";
import { isCloudEdition } from "../edition";
import { notifyMailboxChange } from "./imap-store";
import { deleteMessageForever, isMailboxUnderLegalHold } from "./message-cleanup";
import { ensureQuarantineTable } from "./quarantine";

/**
 * Trash and Spam empty themselves: an email is deleted for good 30 days after
 * it got there, like at Gmail, Zoho and most others. Mail held in quarantine
 * goes 30 days after it arrived.
 *
 * In Trash and Spam the time in the folder counts, not the age of the email.
 * Mail gets there in many ways (web, mail apps, rules, imports), so this job
 * notes when it first sees an email there. Mail that was there before this
 * existed therefore gets its full 30 days too. Taking it out stops the count.
 */
export const FOLDER_DAYS = 30;
/** Most emails removed per run; the next run continues. */
export const SWEEP_BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

const ready = new WeakSet<object>();
function ensureTable(db: DatabaseSync) {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS message_expiry (message_id TEXT PRIMARY KEY, folder TEXT NOT NULL, since TEXT NOT NULL)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_message_expiry_since ON message_expiry(since)");
  ready.add(db);
}

/**
 * Worker job, every 10 minutes. Zinq Cloud only: whoever hosts Zinq themselves
 * decides about their own mail. Mailboxes on legal hold keep everything.
 */
export async function runFolderSweep(db: DatabaseSync, now = new Date()): Promise<number> {
  if (!isCloudEdition()) return 0;
  ensureTable(db);
  // Taken out, moved from Spam to Trash, or deleted by hand: a new count starts.
  db.prepare(
    "DELETE FROM message_expiry WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = message_expiry.message_id AND m.folder = message_expiry.folder)"
  ).run();
  db.prepare(
    `INSERT INTO message_expiry (message_id, folder, since)
     SELECT m.id, m.folder, ? FROM messages m
     WHERE m.folder IN ('trash', 'spam') AND NOT EXISTS (SELECT 1 FROM message_expiry e WHERE e.message_id = m.id)
     ON CONFLICT (message_id) DO NOTHING`
  ).run(now.toISOString());

  const cutoff = new Date(now.getTime() - FOLDER_DAYS * DAY_MS).toISOString();
  const mailboxes = db
    .prepare(
      `SELECT DISTINCT m.user_id FROM message_expiry e JOIN messages m ON m.id = e.message_id AND m.folder = e.folder
       WHERE e.since <= ?`
    )
    .all(cutoff) as Array<{ user_id: string }>;
  let left = SWEEP_BATCH;
  for (const { user_id: userId } of mailboxes) {
    if (left <= 0) break;
    if (isMailboxUnderLegalHold(db, userId)) continue;
    const due = db
      .prepare(
        `SELECT m.id, m.folder FROM message_expiry e JOIN messages m ON m.id = e.message_id AND m.folder = e.folder
         WHERE e.since <= ? AND m.user_id = ? ORDER BY e.since LIMIT ?`
      )
      .all(cutoff, userId, left) as Array<{ id: string; folder: string }>;
    for (const { id } of due) {
      if (!(await deleteMessageForever(db, { delete: deleteBlob }, id, userId))) continue;
      db.prepare("DELETE FROM message_expiry WHERE message_id = ?").run(id);
      left--;
    }
    for (const folder of new Set(due.map((m) => m.folder))) notifyMailboxChange(userId, folder);
  }
  return SWEEP_BATCH - left;
}

/** The same for quarantine: the held email and its entry (sender, subject) both go. */
export async function runQuarantineSweep(db: DatabaseSync, now = new Date()): Promise<number> {
  if (!isCloudEdition()) return 0;
  ensureQuarantineTable(db);
  const cutoff = new Date(now.getTime() - FOLDER_DAYS * DAY_MS).toISOString().replace("T", " ").slice(0, 19);
  const old = db
    .prepare(
      "SELECT id, user_id, raw_blob_key FROM quarantined_messages WHERE REPLACE(SUBSTR(created_at, 1, 19), 'T', ' ') <= ? ORDER BY created_at LIMIT ?"
    )
    .all(cutoff, SWEEP_BATCH) as Array<{ id: string; user_id: string; raw_blob_key: string }>;
  let deleted = 0;
  for (const row of old) {
    if (isMailboxUnderLegalHold(db, row.user_id)) continue;
    if (row.raw_blob_key) await deleteBlob(row.raw_blob_key);
    db.prepare("DELETE FROM quarantined_messages WHERE id = ?").run(row.id);
    deleted++;
  }
  return deleted;
}
