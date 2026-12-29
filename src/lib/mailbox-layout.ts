import type { UserPreferences } from "./settings/preferences";

/**
 * How a mailbox's list looks: spacing, layout, text size, conversations, tabs.
 * Saved with the account, so each mailbox keeps its own. The browser holds a
 * copy of the open mailbox's choices for the first paint (inbox-boot.ts).
 */
export type MailboxLayout = Pick<
  UserPreferences,
  "readingPane" | "density" | "textSize" | "conversationView" | "inboxTabs" | "layoutSaved"
>;

/** The account whose layout this browser holds. */
const LAYOUT_USER_KEY = "zinq_layout_user";
const KEYS = ["zinq_density", "zinq_layout", "zinq_text_size", "zinq_conversations", "zinq_inbox_tabs"];

/** Updates this browser's copy. */
export function keepMailboxLayout(layout: Partial<MailboxLayout>) {
  try {
    if (layout.density) localStorage.setItem("zinq_density", layout.density);
    if (layout.readingPane) localStorage.setItem("zinq_layout", layout.readingPane === "off" ? "row" : "column");
    if (layout.textSize) localStorage.setItem("zinq_text_size", layout.textSize);
    if (layout.conversationView !== undefined) localStorage.setItem("zinq_conversations", layout.conversationView ? "on" : "off");
    if (layout.inboxTabs !== undefined) localStorage.setItem("zinq_inbox_tabs", layout.inboxTabs ? "on" : "off");
  } catch {
    // private mode: the account still has the choice
  }
}

/** Saves a change with the signed-in account and in this browser's copy. */
export function saveMailboxLayout(patch: Partial<MailboxLayout>) {
  keepMailboxLayout(patch);
  void fetch("/api/settings/preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...patch, layoutSaved: true }),
    // Finishes even when the page is left right after the choice.
    keepalive: true,
  }).catch(() => {});
}

/** Loads the account's own layout into this browser's copy and returns it. */
export function syncMailboxLayout(userId: string, saved: MailboxLayout): MailboxLayout {
  let firstTime = false;
  const kept: Record<string, string | null> = {};
  try {
    firstTime = !localStorage.getItem(LAYOUT_USER_KEY);
    localStorage.setItem(LAYOUT_USER_KEY, userId);
    for (const key of KEYS) kept[key] = localStorage.getItem(key);
  } catch {
    return saved;
  }
  // These used to be kept per browser only. The first account opened here takes
  // them over when it has saved none itself, so its inbox looks as before.
  if (firstTime && !saved.layoutSaved && Object.values(kept).some(Boolean)) {
    const size = kept.zinq_text_size;
    const layout: MailboxLayout = {
      density: kept.zinq_density === "compact" ? "compact" : "comfortable",
      readingPane: kept.zinq_layout === "row" ? "off" : saved.readingPane === "bottom" ? "bottom" : "right",
      textSize: size === "small" || size === "large" || size === "xlarge" ? size : "default",
      conversationView: kept.zinq_conversations !== "off",
      inboxTabs: kept.zinq_inbox_tabs !== "off",
      layoutSaved: true,
    };
    saveMailboxLayout(layout);
    return layout;
  }
  keepMailboxLayout(saved);
  return saved;
}
