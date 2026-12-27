import { auditAdminAction } from "@/lib/admin-audit";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { canManageBilling } from "@/lib/roles";
import { getDb } from "@/lib/db";
import { getOrgUsageSummary } from "@/lib/cloud/plans";
import { getOrgContact } from "@/lib/cloud/signup-verify";
import {
  canBuySizeAddon,
  cancelSizeAddonAtPeriodEnd,
  changeSizeAddon,
  createSizeAddonCheckout,
  getSizeAddon,
  SIZE_ADDONS,
} from "@/lib/cloud/size-addons";

const schema = z.object({ kind: z.enum(["mailboxes", "domains"]), units: z.number().int().min(0).max(100) });

/** Sets how many units of extra mailboxes or domains the team pays for. 0 stops the renewal. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user || !canManageBilling(user.role)) {
    return NextResponse.json({ error: "Only an owner can change add-ons" }, { status: 403 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success || parsed.data.units > SIZE_ADDONS[parsed.data.kind].maxUnits) {
    return NextResponse.json({ error: "Choose how many to add" }, { status: 400 });
  }
  const { kind, units } = parsed.data;
  const { step } = SIZE_ADDONS[kind];
  const orgId = user.org_id || "org-default";
  const db = getDb();
  const addon = getSizeAddon(db, orgId, kind);

  try {
    if (units === 0) {
      if (!addon) return NextResponse.json({ error: `You have no extra ${kind}` }, { status: 400 });
      if (!addon.cancelAtPeriodEnd) {
        await cancelSizeAddonAtPeriodEnd(db, addon);
        auditAdminAction(db, user, req.headers, `billing.${kind}_cancelled`, String(addon.units * step));
      }
      return NextResponse.json({ canceled: true });
    }
    if (!canBuySizeAddon(db, orgId, kind)) {
      return NextResponse.json(
        {
          error:
            kind === "domains"
              ? "Extra domains need an active Solo or Team plan. Business and Scale have unlimited domains."
              : "Extra mailboxes need an active Solo, Team, Business or Scale plan.",
        },
        { status: 400 }
      );
    }
    if (addon) {
      if (addon.cancelAtPeriodEnd) {
        return NextResponse.json(
          { error: `Your extra ${kind} are set to end. You can add them again after that date.` },
          { status: 400 }
        );
      }
      if (addon.status !== "active") {
        return NextResponse.json({ error: "The last payment failed. Update your card first." }, { status: 400 });
      }
      if (addon.units !== units) {
        const usage = getOrgUsageSummary(db, orgId);
        const used = (kind === "mailboxes" ? usage?.mailboxCount : usage?.domainCount) || 0;
        const limit = ((kind === "mailboxes" ? usage?.maxMailboxes : usage?.maxDomains) || 0) + (units - addon.units) * step;
        if (units < addon.units && used > limit) {
          return NextResponse.json(
            { error: `You have ${used} ${kind} and would have room for ${limit}. Remove ${used - limit} first.` },
            { status: 400 }
          );
        }
        await changeSizeAddon(db, orgId, kind, addon, units);
        auditAdminAction(db, user, req.headers, `billing.${kind}_changed`, String(units * step));
      }
      return NextResponse.json({ changed: true });
    }
    const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    const checkoutUrl = await createSizeAddonCheckout({
      kind,
      orgId,
      units,
      customerEmail: getOrgContact(db, orgId) || user.email,
      successUrl: `${baseUrl}/admin?billing=${kind}-success`,
    });
    return NextResponse.json({ checkoutUrl });
  } catch (err) {
    console.error(`[Zinq Billing] ${kind} change failed:`, err);
    return NextResponse.json({ error: "Could not change your add-on. Try again in a minute." }, { status: 502 });
  }
}
