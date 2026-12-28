import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getUserBlobStorage } from "../storage/blob";

/** Replaces the files kept with a draft (an empty list removes them). */
export async function replaceDraftAttachments(
  db: DatabaseSync,
  userId: string,
  draftId: string,
  files: Array<{ filename: string; contentType: string; size: number; contentBase64: string }>
): Promise<void> {
  const blob = getUserBlobStorage(db, userId);
  const old = db
    .prepare("SELECT id, storage_key FROM attachments WHERE message_id = ?")
    .all(draftId) as Array<{ id: string; storage_key: string | null }>;
  db.prepare("DELETE FROM attachments WHERE message_id = ?").run(draftId);
  for (const o of old) if (o.storage_key) await blob.delete(o.storage_key).catch(() => undefined);
  const stmt = db.prepare(
    `INSERT INTO attachments (id, message_id, filename, content_type, size, content_base64, storage_key)
     VALUES (?, ?, ?, ?, ?, '', ?)`
  );
  for (const f of files) {
    const id = crypto.randomUUID();
    const key = `attachments/${draftId}/${id}`;
    await blob.put(key, Buffer.from(f.contentBase64, "base64"), f.contentType);
    stmt.run(id, draftId, f.filename, f.contentType, f.size, key);
  }
}
