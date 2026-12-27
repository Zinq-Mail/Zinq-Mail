import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auditAdminAction } from "@/lib/admin-audit";
import { getSessionUser } from "@/lib/auth";
import { billingCodeKey, billingContactFor, changeBillingContact, provenAddresses } from "@/lib/cloud/billing-contact";
import { issueSignupCode, normalizeContactEmail, sendSignupCodeEmail, verifySignupCode } from "@/lib/cloud/signup-verify";
import { getDb } from "@/lib/db";
import { emailRefusal } from "@/lib/free/abuse-controls";
import { getErrorT } from "@/lib/i18n-errors";
import { getUserEmailLocale } from "@/lib/mail/email-i18n";
import { checkRateLimit } from "@/lib/rate-limit";
import { canManageBilling } from "@/lib/roles";

const emailField = z.string().trim().email().max(254);
const sendSchema = z.object({ email: emailField });
const saveSchema = z.object({ email: emailField, code: z.string().trim().max(12).optional() });

/** Sends a 6-digit code to the new billing address. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  const tErr = await getErrorT();
  if (!user || !canManageBilling(user.role)) return NextResponse.json({ error: tErr("onlyOwnerCanChangeBillingEmail") }, { status: 403 });
  const rl = checkRateLimit(`billing-email-code:${user.id}`, 5, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: tErr("tooManyCodesRequestedWaitA") }, { status: 429 });
  }
  const parsed = sendSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: tErr("bookingEnterValidEmail") }, { status: 400 });
  const db = getDb();
  const email = normalizeContactEmail(parsed.data.email);
  if (provenAddresses(db, user).includes(email)) return NextResponse.json({ proven: true });
  const refused = emailRefusal(db, email);
  if (refused) return NextResponse.json({ error: refused }, { status: 400 });
  const issued = issueSignupCode(db, billingCodeKey(user.org_id || "org-default", email));
  if (!issued.ok) return NextResponse.json({ error: issued.error }, { status: 429 });
  const sent = await sendSignupCodeEmail(email, user.name || "", issued.code, "recovery", getUserEmailLocale(db, user.id));
  if (!sent) {
    return NextResponse.json({ error: tErr("weCouldnTSendTheCode") }, { status: 502 });
  }
  return NextResponse.json({ sent: true });
}

/** Saves the address, once a code or an earlier check proves it. */
export async function PUT(req: NextRequest) {
  const user = await getSessionUser();
  const tErr = await getErrorT();
  if (!user || !canManageBilling(user.role)) return NextResponse.json({ error: tErr("onlyOwnerCanChangeBillingEmail") }, { status: 403 });
  const rl = checkRateLimit(`billing-email-verify:${user.id}`, 20, 10 * 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: tErr("tooManyAttemptsWaitAFew") }, { status: 429 });
  }
  const parsed = saveSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: tErr("bookingEnterValidEmail") }, { status: 400 });
  const db = getDb();
  const orgId = user.org_id || "org-default";
  const email = normalizeContactEmail(parsed.data.email);
  if (
    !provenAddresses(db, user).includes(email) &&
    !verifySignupCode(db, billingCodeKey(orgId, email), parsed.data.code || "")
  ) {
    return NextResponse.json({ error: tErr("thatCodeIsWrongOrHas") }, { status: 400 });
  }
  const { receiptsMoved } = await changeBillingContact(db, orgId, email);
  auditAdminAction(db, user, req.headers, "billing.email_changed", email, { receiptsMoved });
  return NextResponse.json({ ...billingContactFor(db, orgId, user), receiptsMoved });
}
