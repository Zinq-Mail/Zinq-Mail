import type { DatabaseSync } from "node:sqlite";
import { getUserPreferences } from "@/lib/settings/preferences";
import { pileCounts } from "./piles";
import { screenerCounts } from "./screener";

/** Unread mail in someone's inbox: the same number the inbox shows, without screened or set-aside mail. */
export function inboxUnread(db: DatabaseSync, userId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) as c FROM messages WHERE user_id = ? AND folder = 'inbox' AND is_read = 0")
    .get(userId) as { c: number };
  const waiting = getUserPreferences(db, userId).screenerEnabled ? screenerCounts(db, userId).unread : 0;
  const piles = pileCounts(db, userId);
  return Math.max(
    0,
    Number(row.c) - waiting - piles.reply_later.unreadInInbox - piles.set_aside.unreadInInbox
  );
}
