import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { createCreemPortalLink, createPersonalCheckout, getPersonalProductId } from "@/lib/cloud/creem";
import {
  applyIndividualTier,
  getIndividualTier,
  getPersonalPlan,
  listPersonalAliases,
  personalCheckoutSuccessUrl,
  PERSONAL_PRICE_MONTHLY_USD,
  PERSONAL_PRICE_YEARLY_USD,
  TIER_LIMITS,
} from "@/lib/free/personal";
import { getErrorT } from "@/lib/i18n-errors";

/** Zinq Personal ($24/year) status for the signed-in Free user. */
export async function GET() {
  const tErr = await getErrorT();
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: tErr("unauthorized") }, { status: 401 });
  const db = getDb();
  const tier = getIndividualTier(db, user);
  if (!tier) return NextResponse.json({ tier: null });
  const plan = getPersonalPlan(db, user.id);
  // Heal accounts that were downgraded immediately by the older cancel bug while still in their paid period.
  if (tier === "personal" && user.storage_quota_bytes !== TIER_LIMITS.personal.storageBytes) {
    applyIndividualTier(db, user.id, "personal");
  }
  const cancelAtPeriodEnd = Boolean(plan?.cancel_at_period_end || (tier === "personal" && plan?.status === "canceled"));
  return NextResponse.json({
    tier,
    status: plan?.status ?? "inactive",
    priceMonthlyUsd: PERSONAL_PRICE_MONTHLY_USD,
    priceYearlyUsd: PERSONAL_PRICE_YEARLY_USD,
    limits: TIER_LIMITS,
    periodEnd: plan?.current_period_end ?? null,
    cancelAtPeriodEnd,
    canManage: Boolean(plan?.creem_customer_id),
    aliases: listPersonalAliases(db, user.email),
    checkoutReady: Boolean(process.env.CREEM_API_KEY && getPersonalProductId()),
  });
}

/** { action: "checkout" } starts payment; { action: "portal" } opens invoices/card/cancel. */
export async function POST(req: NextRequest) {
  const tErr = await getErrorT();
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: tErr("unauthorized") }, { status: 401 });
  const db = getDb();
  const tier = getIndividualTier(db, user);
  if (!tier) {
    return NextResponse.json({ error: tErr("zinqPersonalIsForFreeAddress") }, { status: 400 });
  }
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (body.action === "portal") {
      const plan = getPersonalPlan(db, user.id);
      if (!plan?.creem_customer_id) {
        return NextResponse.json({ error: tErr("noSubscriptionYet") }, { status: 400 });
      }
      return NextResponse.json({ url: await createCreemPortalLink(plan.creem_customer_id) });
    }
    const existingPlan = getPersonalPlan(db, user.id);
    if (tier === "personal" && existingPlan?.status !== "canceled" && !existingPlan?.cancel_at_period_end) {
      return NextResponse.json({ error: tErr("youAlreadyHaveZinqPersonal") }, { status: 409 });
    }
    const origin = req.headers.get("origin") || new URL(req.url).origin;
    const url = await createPersonalCheckout({
      userId: user.id,
      email: user.email,
      successUrl: personalCheckoutSuccessUrl(origin),
    });
    return NextResponse.json({ url });
  } catch (err) {
    console.error("[Zinq Personal]", err);
    return NextResponse.json({ error: tErr("paymentIsNotAvailableRightNow") }, { status: 503 });
  }
}
