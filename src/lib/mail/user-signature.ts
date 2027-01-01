/**
 * Applies a sender's saved email signature (company signature when enabled,
 * otherwise their personal signature from Settings or legacy users.signature)
 * to outgoing mail sent outside the webmail compose window (such as MCP).
 */
import type { DatabaseSync } from "node:sqlite";
import { getUserPreferences, type SignatureItem } from "../settings/preferences";
import { companySignatureFor, withCompanySignature } from "./company-signature";
import { pickSignature } from "./quote";
import { signatureHtml, signatureText } from "./signature-design";

export interface ResolvedPersonalSignature {
  /** Plain-text signature (derived from HTML/design when needed). */
  text: string;
  /** Email-safe HTML signature block, or "" for plain-text signatures. */
  html: string;
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

function getLegacySignature(db: DatabaseSync, userId: string): string {
  const row = db
    .prepare("SELECT signature FROM users WHERE id = ?")
    .get(userId) as { signature?: string | null } | undefined;
  return (row?.signature || "").trim();
}

function resolveSignatureItem(
  signatures: SignatureItem[],
  id: string
): ResolvedPersonalSignature | null {
  if (!id) return null;
  const item = signatures.find((s) => s.id === id);
  if (!item) return null;
  const html =
    item.design && item.design.style !== "plain" ? signatureHtml(item.design) : "";
  const text =
    (item.design?.style === "html" ? signatureText(item.design).trim() : "") ||
    item.content.trim() ||
    (item.design ? signatureText(item.design).trim() : "");
  if (!text && !html) return null;
  return { text, html };
}

/**
 * Resolves the user's personal signature according to their Settings:
 * - Replies/forwards respect `signatureOnReply`.
 * - Per-address signature overrides match the sending address (case-insensitive).
 * - Otherwise picks the default new or reply signature (or legacy `users.signature`).
 */
export function resolvePersonalSignature(
  db: DatabaseSync,
  userId: string,
  fromEmail: string,
  isReply = false
): ResolvedPersonalSignature | null {
  const prefs = getUserPreferences(db, userId);
  if (isReply && !prefs.signatureOnReply) return null;

  const lowerFrom = fromEmail.trim().toLowerCase();
  const perAddressKey = Object.keys(prefs.perAddressSignatures).find(
    (k) => k.trim().toLowerCase() === lowerFrom
  );
  if (perAddressKey) {
    const override = (prefs.perAddressSignatures[perAddressKey] || "").trim();
    if (override) return { text: override, html: "" };
  }

  if (prefs.signatures.length > 0) {
    const chosenId =
      isReply && prefs.defaultReplySignatureId
        ? prefs.defaultReplySignatureId
        : prefs.defaultNewSignatureId;
    return resolveSignatureItem(prefs.signatures, chosenId);
  }

  const legacy = pickSignature(
    {
      signatures: prefs.signatures,
      defaultNewSignatureId: prefs.defaultNewSignatureId,
      defaultReplySignatureId: prefs.defaultReplySignatureId,
      signatureOnReply: prefs.signatureOnReply,
      legacySignature: getLegacySignature(db, userId),
    },
    isReply
  );
  return legacy ? { text: legacy, html: "" } : null;
}

/** Returns true if the body already contains the user's signature text. */
export function bodyHasSignature(textBody: string, sigText: string): boolean {
  const normalizedBody = squash(textBody);
  const normalizedSig = squash(sigText);
  if (!normalizedBody || !normalizedSig) return false;
  if (normalizedBody.endsWith(normalizedSig)) return true;
  const lines = sigText.split("\n").map(squash).filter(Boolean);
  if (lines.length >= 2 && lines.every((line) => normalizedBody.includes(line))) {
    return true;
  }
  return false;
}

function appendHtmlBlock(htmlBody: string, block: string): string {
  if (!htmlBody || !block) return htmlBody;
  const bodyEnd = htmlBody.search(/<\/body\s*>/i);
  if (bodyEnd !== -1) {
    return `${htmlBody.slice(0, bodyEnd)}${block}${htmlBody.slice(bodyEnd)}`;
  }
  return `${htmlBody}${block}`;
}

/**
 * Appends the sender's signature to an outgoing message:
 * - Company signature takes precedence over personal signatures (matching webmail).
 * - Otherwise appends the user's personal signature (plain text + HTML when designed/HTML).
 * - Skips appending when the body already contains the signature text.
 */
export function withUserSignature(
  db: DatabaseSync,
  user: { id: string; name: string; org_id?: string | null },
  mail: { fromEmail: string; textBody: string; htmlBody: string; isReply: boolean }
): { textBody: string; htmlBody: string; changed: boolean } {
  if (companySignatureFor(db, user)) {
    return withCompanySignature(db, user, mail);
  }

  const same = { textBody: mail.textBody, htmlBody: mail.htmlBody, changed: false };
  const sig = resolvePersonalSignature(db, user.id, mail.fromEmail, mail.isReply);
  if (!sig) return same;

  if (sig.text && bodyHasSignature(mail.textBody, sig.text)) return same;

  const textBody = sig.text
    ? `${(mail.textBody || "").trimEnd()}\n\n--\n${sig.text}`
    : mail.textBody;

  const htmlBlock =
    sig.html ||
    (sig.text
      ? `<p style="margin:16px 0 0;color:#4b5563">--<br/>${escapeHtml(sig.text).replace(/\n/g, "<br/>")}</p>`
      : "");
  const htmlBody = mail.htmlBody ? appendHtmlBlock(mail.htmlBody, htmlBlock) : "";

  return { textBody, htmlBody, changed: true };
}
