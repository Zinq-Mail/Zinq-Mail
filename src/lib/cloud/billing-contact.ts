import type { DatabaseSync } from "node:sqlite";
import { getUserPreferences } from "../settings/preferences";
import { creemPatch } from "./creem-api";
import { getOrgContact, normalizeContactEmail, saveOrgContact } from "./signup-verify";

/**
 * The organisation's billing email: filled in on the payment page, and where
 * receipts and plan notices go. It starts as the sign-up address and is
 * separate from any mailbox's private recovery email.
 */

/** Code key for confirming a billing address, kept apart from sign-up and recovery codes. */
export function billingCodeKey(orgId: string, email: string): string {
  return `billing:${orgId}:${normalizeContactEmail(email)}`;
}

/** Addresses this owner has already proven: their own mailbox and their recovery email. */
export function provenAddresses(db: DatabaseSync, user: { id: string; email: string }): string[] {
  const recovery = getUserPreferences(db, user.id).recoveryEmail || "";
  return [user.email, recovery].map(normalizeContactEmail).filter(Boolean);
}

export function billingContactFor(db: DatabaseSync, orgId: string, user: { id: string; email: string }) {
  const email = getOrgContact(db, orgId) || normalizeContactEmail(user.email);
  const recovery = normalizeContactEmail(getUserPreferences(db, user.id).recoveryEmail || "");
  return { email, suggestion: recovery && recovery !== email ? recovery : null };
}

/** Creem keeps one customer per address, so teams that paid with the same one share it. */
function customerIsShared(db: DatabaseSync, orgId: string, customerId: string): boolean {
  if (db.prepare("SELECT id FROM organisations WHERE creem_customer_id = ? AND id <> ? LIMIT 1").get(customerId, orgId)) return true;
  try {
    return Boolean(db.prepare("SELECT user_id FROM personal_plans WHERE creem_customer_id = ? LIMIT 1").get(customerId));
  } catch {
    return false; // No Personal plan has ever been bought here.
  }
}

/**
 * Saves a proven address. A team that has paid before also has a customer at
 * Creem, who sends the receipts, so that address is changed too.
 * `receiptsMoved` is false when Creem still has the old one.
 */
export async function changeBillingContact(db: DatabaseSync, orgId: string, rawEmail: string): Promise<{ receiptsMoved: boolean }> {
  const email = normalizeContactEmail(rawEmail);
  saveOrgContact(db, orgId, email);
  const org = db.prepare("SELECT creem_customer_id FROM organisations WHERE id = ?").get(orgId) as
    | { creem_customer_id: string | null }
    | undefined;
  const customerId = org?.creem_customer_id;
  if (!customerId) return { receiptsMoved: true };
  // Changing a shared customer would send another team's receipts here.
  if (customerIsShared(db, orgId, customerId)) return { receiptsMoved: false };
  try {
    await creemPatch("/v1/customers", { customer_id: customerId, email });
    return { receiptsMoved: true };
  } catch (err) {
    console.error("[Zinq Billing] receipt address not changed:", err instanceof Error ? err.message : err);
    return { receiptsMoved: false };
  }
}
