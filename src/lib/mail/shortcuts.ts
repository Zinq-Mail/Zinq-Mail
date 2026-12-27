/**
 * Webmail keyboard shortcuts: one list for the inbox's own handler, the "?"
 * overlay and Settings > Keyboard shortcuts, so they can't drift apart.
 */
export interface ShortcutInfo {
  id: string;
  keys: string;
  desc: string;
  group: "Move around" | "Act on mail" | "Go to";
}

export const SHORTCUTS: ShortcutInfo[] = [
  { id: "shortcutNext", keys: "j", desc: "Open the next conversation", group: "Move around" },
  { id: "shortcutPrev", keys: "k", desc: "Open the previous conversation", group: "Move around" },
  { id: "shortcutBackToList", keys: "u", desc: "Back to the list", group: "Move around" },
  { id: "shortcutSelect", keys: "x", desc: "Select or unselect the open conversation", group: "Move around" },
  { id: "shortcutSearch", keys: "/", desc: "Search your mail", group: "Move around" },
  { id: "shortcutShowList", keys: "?", desc: "Show this list", group: "Move around" },
  { id: "shortcutClose", keys: "Esc", desc: "Close the message, menu or composer", group: "Move around" },
  { id: "shortcutCompose", keys: "c", desc: "Write a new message", group: "Act on mail" },
  { id: "shortcutReply", keys: "r", desc: "Reply", group: "Act on mail" },
  { id: "shortcutReplyAll", keys: "a", desc: "Reply all", group: "Act on mail" },
  { id: "shortcutForward", keys: "f", desc: "Forward", group: "Act on mail" },
  { id: "shortcutStar", keys: "s", desc: "Star or unstar", group: "Act on mail" },
  { id: "shortcutArchive", keys: "e", desc: "Archive", group: "Act on mail" },
  { id: "shortcutTrash", keys: "#", desc: "Move to Trash", group: "Act on mail" },
  { id: "shortcutSpam", keys: "!", desc: "Report spam", group: "Act on mail" },
  { id: "shortcutMove", keys: "v", desc: "Move to a folder", group: "Act on mail" },
  { id: "shortcutLabel", keys: "l", desc: "Add or remove a label", group: "Act on mail" },
  { id: "shortcutMarkRead", keys: "Shift + i", desc: "Mark as read", group: "Act on mail" },
  { id: "shortcutMarkUnread", keys: "Shift + u", desc: "Mark as unread", group: "Act on mail" },
  { id: "shortcutUndo", keys: "z", desc: "Undo the last move", group: "Act on mail" },
  { id: "shortcutGoInbox", keys: "g then i", desc: "Go to Inbox", group: "Go to" },
  { id: "shortcutGoStarred", keys: "g then s", desc: "Go to Starred", group: "Go to" },
  { id: "shortcutGoSent", keys: "g then t", desc: "Go to Sent", group: "Go to" },
  { id: "shortcutGoDrafts", keys: "g then d", desc: "Go to Drafts", group: "Go to" },
  { id: "shortcutGoAll", keys: "g then a", desc: "Go to All mail", group: "Go to" },
];

/** Second key after "g": which folder it opens. */
export const GO_TO_KEYS: Record<string, "inbox" | "starred" | "sent" | "drafts" | "all"> = {
  i: "inbox",
  s: "starred",
  t: "sent",
  d: "drafts",
  a: "all",
};
