import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Locale } from "../../i18n/locales";
import { getEmailTranslator, getUserEmailLocale } from "./email-i18n";
import { allocateImapUid, notifyMailboxChange } from "./imap-store";
import { renderSystemEmail } from "./system-email";
import { addStorageUsage } from "./routing";
import { getBlobStorage, normalizeDataRegion } from "../storage/blob";

/**
 * Bounce notices ("Mail Delivery System" messages) put in the sender's own
 * inbox when an email could not be delivered, or is delayed.
 *
 * Each notice is a standard RFC 3464 delivery status notification
 * (multipart/report with a machine-readable message/delivery-status part and
 * the original headers), so mail apps over IMAP recognise it, plus a short
 * plain-language explanation that the webmail shows.
 */

export type BounceKind =
  | "no_such_user"
  | "no_such_domain"
  | "mailbox_full"
  | "mailbox_disabled"
  | "too_large"
  | "rejected_spam"
  | "rejected_policy"
  | "suppressed"
  | "sending_blocked"
  | "expired"
  | "delayed"
  | "other";

export interface BounceExplanation {
  kind: BounceKind;
  /** Short heading, e.g. "Address not found". */
  title: string;
  /** One or two plain sentences on what happened. */
  explanation: string;
  /** What the sender can do about it. */
  advice: string;
  /** Hard bounces are permanent facts about the address (it doesn't exist). */
  hard: boolean;
  /** RFC 3463 status, e.g. 5.1.1. */
  status: string;
}

function pickEnhanced(text: string): string {
  const m = text.match(/\b([245])\.(\d{1,3})\.(\d{1,3})\b/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : "";
}

/**
 * Turn an SMTP reply (code, enhanced code, text) into a plain explanation.
 * Works for replies from remote servers, Mailgun events and our own checks.
 */
export function explainBounce(input: {
  smtpCode?: number;
  enhanced?: string;
  message?: string;
  recipient: string;
  /** Our own reason when no remote server was involved. */
  local?: "suppressed" | "sending_blocked" | "not_sent" | "expired" | "delayed";
  /** The language the notice is written in; English when not set. */
  locale?: Locale;
}): BounceExplanation {
  const t = getEmailTranslator(input.locale);
  const recipient = input.recipient;
  const msg = (input.message || "").toLowerCase();
  const enhanced = input.enhanced || pickEnhanced(input.message || "");
  const code = input.smtpCode || 0;
  const domain = input.recipient.split("@")[1] || input.recipient;
  const temp = code >= 400 && code < 500;
  const status = enhanced || (code >= 500 ? "5.0.0" : code >= 400 ? "4.0.0" : "5.0.0");

  const make = (
    kind: BounceKind,
    title: string,
    explanation: string,
    advice: string,
    hard = false,
    st = status
  ): BounceExplanation => ({ kind, title, explanation, advice, hard, status: st });

  if (input.local === "delayed") {
    return make(
      "delayed",
      t("bounce.delayedTitle"),
      t("bounce.delayedText", { recipient }),
      t("bounce.delayedAdvice"),
      false,
      enhanced || "4.0.0"
    );
  }
  if (input.local === "suppressed") {
    return make(
      "suppressed",
      t("bounce.suppressedTitle"),
      t("bounce.suppressedText", { recipient }),
      t("bounce.suppressedAdvice"),
      false,
      "5.7.1"
    );
  }
  if (input.local === "not_sent") {
    return make(
      "sending_blocked",
      t("bounce.notSentTitle"),
      t("bounce.notSentText", { recipient, reason: input.message?.replace(/\.$/, "") || t("bounce.reasonUnknown") }),
      t("bounce.notSentAdvice"),
      false,
      "5.7.1"
    );
  }
  if (input.local === "sending_blocked") {
    return make(
      "sending_blocked",
      t("bounce.notSentTitle"),
      t("bounce.notSentText", { recipient, reason: input.message?.replace(/\.$/, "") || t("bounce.reasonPaused") }),
      t("bounce.blockedAdvice"),
      false,
      "5.7.1"
    );
  }
  if (input.local === "expired") {
    return make(
      "expired",
      t("bounce.expiredTitle"),
      t("bounce.expiredText", { recipient }),
      t("bounce.expiredAdvice"),
      false,
      enhanced && enhanced.startsWith("5") ? enhanced : "4.4.7"
    );
  }

  const has = (...words: string[]) => words.some((w) => msg.includes(w));

  if (
    enhanced === "5.1.1" || enhanced === "5.1.0" || enhanced === "5.1.6" || enhanced === "5.1.3" ||
    (code === 550 && has("does not exist", "doesn't exist", "no such user", "user unknown", "unknown user", "recipient not found", "address rejected", "invalid recipient", "mailbox unavailable", "no mailbox", "not found"))
  ) {
    return make(
      "no_such_user",
      t("bounce.noUserTitle"),
      t("bounce.noUserText", { recipient }),
      t("bounce.noUserAdvice"),
      true,
      enhanced || "5.1.1"
    );
  }
  if (enhanced === "5.1.2" || enhanced === "5.4.4" || has("no mx", "domain not found", "host not found", "enotfound", "name or service not known", "nxdomain")) {
    return make(
      "no_such_domain",
      t("bounce.noDomainTitle"),
      t("bounce.noDomainText", { domain }),
      t("bounce.noDomainAdvice"),
      true,
      enhanced || "5.1.2"
    );
  }
  if (enhanced === "4.2.2" || enhanced === "5.2.2" || has("quota", "mailbox full", "mailbox is full", "over quota", "insufficient storage", "out of storage")) {
    return make(
      "mailbox_full",
      t("bounce.fullTitle"),
      t("bounce.fullText", { recipient }),
      t("bounce.fullAdvice"),
      false,
      enhanced || (temp ? "4.2.2" : "5.2.2")
    );
  }
  if (enhanced === "5.2.1" || enhanced === "5.2.0" || has("disabled", "inactive", "suspended", "account closed", "deactivated")) {
    return make(
      "mailbox_disabled",
      t("bounce.disabledTitle"),
      t("bounce.disabledText", { recipient }),
      t("bounce.disabledAdvice"),
      false,
      enhanced || "5.2.1"
    );
  }
  if (enhanced === "5.3.4" || enhanced === "5.2.3" || code === 552 && has("size", "too large", "too big") || has("message too large", "message size exceeds", "size limit")) {
    return make(
      "too_large",
      t("bounce.tooLargeTitle"),
      t("bounce.tooLargeText", { recipient }),
      t("bounce.tooLargeAdvice"),
      false,
      enhanced || "5.3.4"
    );
  }
  if (has("spam", "blocklist", "blacklist", "block list", "spamhaus", "reputation", "rbl", "junk", "content rejected", "bulk mail")) {
    return make(
      "rejected_spam",
      t("bounce.spamTitle"),
      t("bounce.spamText", { domain }),
      t("bounce.spamAdvice"),
      false,
      enhanced || "5.7.1"
    );
  }
  if (enhanced.startsWith("5.7") || enhanced.startsWith("4.7") || has("not permitted", "not allowed", "policy", "dmarc", "spf", "unauthenticated", "access denied", "relay")) {
    return make(
      "rejected_policy",
      t("bounce.policyTitle"),
      t("bounce.policyText", { domain }),
      t("bounce.policyAdvice"),
      false,
      enhanced || "5.7.1"
    );
  }
  return make(
    "other",
    temp ? t("bounce.problemTitle") : t("bounce.otherTitle"),
    t("bounce.otherText", { recipient }),
    t("bounce.otherAdvice"),
    false
  );
}

export interface BounceNoticeInput {
  senderUserId: string;
  /** The address the original message was sent from. */
  fromEmail: string;
  recipient: string;
  subject: string;
  /** Message-ID of the original message, with or without angle brackets. */
  originalMessageId?: string;
  smtpCode?: number;
  enhanced?: string;
  /** The receiving server's reply, shown under Technical details. */
  diagnostic?: string;
  remoteMta?: string;
  attempts?: number;
  local?: "suppressed" | "sending_blocked" | "not_sent" | "expired" | "delayed";
  /** The message was forwarded by fromEmail, not written there. */
  forwarded?: { from: string };
  /** Dedupe key: a notice with the same key is written once. */
  dedupeKey?: string;
  now?: Date;
}

const noticeTableReady = new WeakSet<DatabaseSync>();
function ensureNoticeTable(db: DatabaseSync) {
  if (noticeTableReady.has(db)) return;
  db.exec(
    `CREATE TABLE IF NOT EXISTS bounce_notices (
      dedupe_key TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`
  );
  noticeTableReady.add(db);
}

function angle(id: string): string {
  const t = id.trim();
  if (!t) return "";
  return t.startsWith("<") ? t : `<${t}>`;
}

function headerSafe(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

/** RFC 2047 encode a header value when it isn't plain ASCII. */
function encodeHeader(s: string): string {
  const clean = headerSafe(s);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildBounceBodies(
  input: BounceNoticeInput,
  ex: BounceExplanation,
  locale?: Locale
): { text: string; html: string; subject: string } {
  const t = getEmailTranslator(locale);
  const failed = ex.kind !== "delayed";
  // Callers fill in the English placeholder themselves.
  const original = input.subject && input.subject !== "(No subject)" ? input.subject : t("bounce.noSubject");
  const subject = failed ? t("bounce.failedSubject", { subject: original }) : t("bounce.delayedSubject", { subject: original });
  const reply = (input.diagnostic || "").trim();
  const codeLine = [input.smtpCode ? String(input.smtpCode) : "", ex.status].filter(Boolean).join(" ");

  const { text, html } = renderSystemEmail({
    subject,
    heading: ex.title,
    paragraphs: [ex.explanation, ex.advice],
    details: {
      title: t("bounce.detailsTitle"),
      rows: [
        [t("bounce.recipientLabel"), input.recipient],
        [t("bounce.originalSubject"), original],
        [t("bounce.status"), codeLine],
        ...(input.remoteMta ? ([[t("bounce.receivingServer"), input.remoteMta]] as Array<[string, string]>) : []),
        ...(reply ? ([[t("bounce.serverReply"), reply]] as Array<[string, string]>) : []),
        ...(input.attempts && input.attempts > 1 ? ([[t("bounce.attempts"), String(input.attempts)]] as Array<[string, string]>) : []),
      ],
    },
    noHeader: true,
    locale,
  });
  return { text, html, subject };
}

function buildRawDsn(
  input: BounceNoticeInput,
  ex: BounceExplanation,
  bodies: { text: string; html: string; subject: string },
  ids: { messageId: string; date: Date; reportingMta: string; originalDate?: string }
): Buffer {
  const outer = `zinq-report-${crypto.randomUUID()}`;
  const alt = `zinq-alt-${crypto.randomUUID()}`;
  const senderDomain = input.fromEmail.split("@")[1] || "localhost";
  const failed = ex.kind !== "delayed";
  const orig = angle(input.originalMessageId || "");
  const b64 = (s: string) =>
    Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");

  const dsnFields = [
    `Reporting-MTA: dns; ${ids.reportingMta}`,
    `Arrival-Date: ${(ids.originalDate ? new Date(ids.originalDate) : ids.date).toUTCString()}`,
    "",
    `Final-Recipient: rfc822; ${headerSafe(input.recipient)}`,
    `Action: ${failed ? "failed" : "delayed"}`,
    `Status: ${ex.status}`,
    ...(input.remoteMta ? [`Remote-MTA: dns; ${headerSafe(input.remoteMta)}`] : []),
    ...(input.diagnostic
      ? [`Diagnostic-Code: smtp; ${headerSafe([input.smtpCode || "", input.diagnostic].filter(Boolean).join(" ")).slice(0, 900)}`]
      : []),
    `Last-Attempt-Date: ${ids.date.toUTCString()}`,
    ...(failed ? [] : [`Will-Retry-Until: ${new Date(ids.date.getTime() + 5 * 86400_000).toUTCString()}`]),
  ];

  const originalHeaders = [
    `From: ${headerSafe(input.fromEmail)}`,
    `To: ${headerSafe(input.recipient)}`,
    `Subject: ${encodeHeader(input.subject || "(No subject)")}`,
    ...(orig ? [`Message-ID: ${orig}`] : []),
  ];

  const lines = [
    `From: Mail Delivery System <mailer-daemon@${senderDomain}>`,
    `To: ${headerSafe(input.fromEmail)}`,
    `Subject: ${encodeHeader(bodies.subject)}`,
    `Date: ${ids.date.toUTCString()}`,
    `Message-ID: ${ids.messageId}`,
    ...(orig ? [`In-Reply-To: ${orig}`, `References: ${orig}`] : []),
    "Auto-Submitted: auto-replied",
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=delivery-status; boundary="${outer}"`,
    "",
    "This is a delivery status notification in MIME format.",
    "",
    `--${outer}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(bodies.text),
    `--${alt}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(bodies.html),
    `--${alt}--`,
    "",
    `--${outer}`,
    "Content-Type: message/delivery-status",
    "",
    ...dsnFields,
    "",
    `--${outer}`,
    "Content-Type: text/rfc822-headers",
    "",
    ...originalHeaders,
    "",
    `--${outer}--`,
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8");
}

/**
 * Put a bounce or delay notice in the sender's inbox, threaded with the
 * original message. Returns the new message id, or null when it was a
 * duplicate or the sender is not a local mailbox.
 */
export async function deliverBounceNotice(
  db: DatabaseSync,
  input: BounceNoticeInput
): Promise<string | null> {
  ensureNoticeTable(db);
  const now = input.now || new Date();
  const user = db
    .prepare(
      `SELECT u.id, u.email, o.data_region FROM users u
       LEFT JOIN organisations o ON o.id = u.org_id WHERE u.id = ?`
    )
    .get(input.senderUserId) as { id: string; email: string; data_region?: string | null } | undefined;
  if (!user) return null;

  const locale = getUserEmailLocale(db, user.id);
  const t = getEmailTranslator(locale);
  const ex = explainBounce({
    smtpCode: input.smtpCode,
    enhanced: input.enhanced,
    message: input.diagnostic,
    recipient: input.recipient,
    local: input.local,
    locale,
  });
  if (input.forwarded) {
    const sender = input.forwarded.from;
    const at = { address: input.fromEmail, recipient: input.recipient };
    if (ex.kind === "delayed") {
      ex.explanation = sender ? t("bounce.forwardDelayedFrom", { ...at, sender }) : t("bounce.forwardDelayed", at);
    } else if (input.local === "suppressed") {
      ex.title = t("bounce.forwardStoppedTitle");
      ex.explanation = t("bounce.forwardStopped", at);
      ex.advice = t("bounce.forwardStoppedAdvice");
    } else {
      ex.explanation = sender ? t("bounce.forwardFailedFrom", { ...at, sender }) : t("bounce.forwardFailed", at);
      ex.advice = t("bounce.forwardFailedAdvice");
    }
  }

  const id = crypto.randomUUID();
  if (input.dedupeKey) {
    const claimed = db
      .prepare(
        "INSERT OR IGNORE INTO bounce_notices (dedupe_key, message_id, created_at) VALUES (?, ?, ?)"
      )
      .run(input.dedupeKey, id, now.toISOString());
    if (!claimed.changes) return null;
  }

  // Thread the notice with the original sent message when we can find it.
  const orig = angle(input.originalMessageId || "");
  const bare = orig.replace(/^<|>$/g, "");
  const original = orig
    ? (db
        .prepare(
          `SELECT thread_id, created_at FROM messages
           WHERE user_id = ? AND (message_id_header = ? OR message_id_header = ?)
           ORDER BY created_at ASC LIMIT 1`
        )
        .get(user.id, orig, bare) as { thread_id: string; created_at: string } | undefined)
    : undefined;
  const threadId = original?.thread_id || crypto.randomUUID();

  const senderDomain = input.fromEmail.split("@")[1] || "zinq.local";
  const messageIdHeader = `<bounce-${id}@${senderDomain}>`;
  const reportingMta =
    process.env.ZINQ_MAIL_HOSTNAME || `mail.${process.env.ZINQ_DEFAULT_DOMAIN || senderDomain}`;
  const bodies = buildBounceBodies(input, ex, locale);
  const raw = buildRawDsn(input, ex, bodies, {
    messageId: messageIdHeader,
    date: now,
    reportingMta,
    originalDate: original?.created_at,
  });

  let rawKey = "";
  try {
    rawKey = `raw/${id}.eml`;
    const blob = user.data_region ? getBlobStorage(normalizeDataRegion(user.data_region)) : getBlobStorage();
    await blob.put(rawKey, raw, "message/rfc822");
  } catch (err) {
    console.warn("[Zinq Bounce] could not store raw notice, IMAP will show a rebuilt copy:", err);
    rawKey = "";
  }

  const uid = allocateImapUid(db, user.id, "inbox");
  db.prepare(
    `INSERT INTO messages (
      id, user_id, thread_id, folder, from_email, from_name,
      to_emails, cc_emails, bcc_emails, subject, snippet,
      text_body, html_body, is_read, is_starred, imap_uid,
      message_id_header, in_reply_to, raw_storage_key
    ) VALUES (?, ?, ?, 'inbox', ?, 'Mail Delivery System', ?, '[]', '[]', ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`
  ).run(
    id,
    user.id,
    threadId,
    `mailer-daemon@${senderDomain}`,
    JSON.stringify([input.fromEmail]),
    bodies.subject,
    `${ex.title}. ${ex.explanation}`.slice(0, 140),
    bodies.text,
    bodies.html,
    uid,
    messageIdHeader,
    orig,
    rawKey
  );
  addStorageUsage(db, user.id, raw.length);
  notifyMailboxChange(user.id, "inbox");
  return id;
}
