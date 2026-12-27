import type { DatabaseSync } from "node:sqlite";
import { recordAuditEvent } from "../../../ee/src/audit";
import { FREE_ORG_ID } from "../free/constants";
import { getOrgBillingAccess } from "./billing-access";
import { cancelCreemAtPeriodEnd, cancelCreemSubscription, changeCreemUnits, creemPost } from "./creem-api";
import { ZINQ_PLANS, type PlanId } from "./plans";

/**
 * Extra mailboxes and extra domains: each is its own monthly Creem
 * subscription on top of a paid plan, like extra storage (storage-addon.ts).
 * They only raise the team's limits and never touch the plan itself.
 */
export type SizeAddonKind = "mailboxes" | "domains";

interface SizeAddonDef {
  /** How many one paid unit adds. */
  step: number;
  /** Must match the price of the product in Creem. */
  priceUsd: number;
  maxUnits: number;
  /** Plans with a limit worth raising. Business and up already have unlimited domains. */
  plans: ReadonlySet<string>;
  productEnv: string;
}

export const SIZE_ADDONS: Record<SizeAddonKind, SizeAddonDef> = {
  mailboxes: {
    step: 5,
    priceUsd: 8,
    maxUnits: 20,
    plans: new Set(["solo", "team", "business", "scale"]),
    productEnv: "CREEM_PRODUCT_MAILBOXES_MONTHLY",
  },
  domains: {
    step: 1,
    priceUsd: 3,
    maxUnits: 20,
    plans: new Set(["solo", "team"]),
    productEnv: "CREEM_PRODUCT_DOMAINS_MONTHLY",
  },
};
export const SIZE_ADDON_KINDS: SizeAddonKind[] = ["mailboxes", "domains"];

/** Statuses that still count. A failed payment keeps the extra while Creem retries. */
const LIVE = "('active', 'past_due')";
const ENDED = ["canceled", "expired"];
const GRANT = ["checkout.completed", "subscription.active", "subscription.paid", "subscription.update", "subscription.trialing"];

export interface SizeAddon {
  subscriptionId: string;
  units: number;
  status: string;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

export function getSizeAddonProductId(kind: SizeAddonKind): string | null {
  return process.env[SIZE_ADDONS[kind].productEnv]?.trim() || null;
}

const readyDbs = new WeakSet<object>();
function ensureTable(db: DatabaseSync) {
  if (readyDbs.has(db)) return;
  db.prepare(
    `CREATE TABLE IF NOT EXISTS org_size_addons (
      subscription_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      units INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      current_period_end TEXT,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    )`
  ).run();
  readyDbs.add(db);
}

function nowText(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function getSizeAddon(db: DatabaseSync, orgId: string, kind: SizeAddonKind): SizeAddon | null {
  ensureTable(db);
  const row = db
    .prepare(
      `SELECT subscription_id, units, status, current_period_end, cancel_at_period_end
       FROM org_size_addons WHERE org_id = ? AND kind = ? AND status IN ${LIVE} ORDER BY units DESC, subscription_id`
    )
    .get(orgId, kind) as
    | { subscription_id: string; units: number; status: string; current_period_end: string | null; cancel_at_period_end: number }
    | undefined;
  if (!row) return null;
  return {
    subscriptionId: row.subscription_id,
    units: Number(row.units),
    status: row.status,
    periodEnd: row.current_period_end,
    cancelAtPeriodEnd: Boolean(Number(row.cancel_at_period_end)),
  };
}

/** How many mailboxes and domains the team pays for on top of its plan. */
export function extraSize(db: DatabaseSync, orgId: string): Record<SizeAddonKind, number> {
  ensureTable(db);
  const rows = db
    .prepare(`SELECT kind, SUM(units) AS n FROM org_size_addons WHERE org_id = ? AND status IN ${LIVE} GROUP BY kind`)
    .all(orgId) as Array<{ kind: SizeAddonKind; n: number | string }>;
  const extra = { mailboxes: 0, domains: 0 };
  for (const r of rows) if (SIZE_ADDONS[r.kind]) extra[r.kind] = Number(r.n) * SIZE_ADDONS[r.kind].step;
  return extra;
}

/** What a plan allows once the add-ons are counted. An unlimited plan stays unlimited (-1). */
export function limitsWithAddons(
  db: DatabaseSync,
  orgId: string,
  plan: { maxMailboxes: number; maxDomains: number }
): { maxMailboxes: number; maxDomains: number } {
  const extra = extraSize(db, orgId);
  return {
    maxMailboxes: plan.maxMailboxes > 0 ? plan.maxMailboxes + extra.mailboxes : plan.maxMailboxes,
    maxDomains: plan.maxDomains > 0 ? plan.maxDomains + extra.domains : plan.maxDomains,
  };
}

function applySizeLimits(db: DatabaseSync, orgId: string) {
  const org = db.prepare("SELECT plan_id FROM organisations WHERE id = ?").get(orgId) as { plan_id: string } | undefined;
  if (!org) return;
  const limits = limitsWithAddons(db, orgId, ZINQ_PLANS[org.plan_id as PlanId] || ZINQ_PLANS.business);
  db.prepare("UPDATE organisations SET max_mailboxes = ?, max_domains = ? WHERE id = ?").run(
    limits.maxMailboxes,
    limits.maxDomains,
    orgId
  );
}

/** The team of a payment that doesn't name one, when its Creem customer has exactly one. */
function orgOfCustomer(db: DatabaseSync, customerId: string): string {
  if (!customerId) return "";
  const rows = db.prepare("SELECT id FROM organisations WHERE creem_customer_id = ? LIMIT 2").all(customerId) as Array<{ id: string }>;
  return rows.length === 1 ? rows[0].id : "";
}

/** Returns null when the event is not about extra mailboxes or domains. */
export function handleSizeAddonEvent(
  db: DatabaseSync,
  eventType: string,
  e: {
    productId: string;
    customerId: string;
    subscriptionId: string;
    metadata: Record<string, unknown>;
    units: number | null;
    periodEnd: string | null;
    scheduledCancel: boolean;
  }
): { handled: boolean } | null {
  ensureTable(db);
  const row = e.subscriptionId
    ? (db.prepare("SELECT org_id, kind, units, status FROM org_size_addons WHERE subscription_id = ?").get(e.subscriptionId) as
        | { org_id: string; kind: SizeAddonKind; units: number; status: string }
        | undefined)
    : undefined;
  const kind =
    row?.kind || SIZE_ADDON_KINDS.find((k) => e.metadata.kind === k || (e.productId && e.productId === getSizeAddonProductId(k)));
  if (!kind) return null;
  if (!e.subscriptionId) return { handled: false };

  const orgId =
    row?.org_id || (typeof e.metadata.orgId === "string" ? e.metadata.orgId : "") || orgOfCustomer(db, e.customerId);
  if (!orgId || orgId === FREE_ORG_ID || !db.prepare("SELECT id FROM organisations WHERE id = ?").get(orgId)) {
    console.error(`[Zinq Billing] extra ${kind} paid without a team: ${e.subscriptionId}`);
    return { handled: false };
  }
  // Creem never revives an ended subscription, so a late retry must not either.
  if (row && ENDED.includes(row.status)) return { handled: true };

  let status = row?.status || "active";
  let cancelAtPeriodEnd = e.scheduledCancel;
  if (GRANT.includes(eventType)) status = "active";
  else if (eventType === "subscription.scheduled_cancel") cancelAtPeriodEnd = true;
  else if (/^subscription\.(canceled|expired|unpaid|paused|past_due)$/.test(eventType)) status = eventType.split(".")[1];
  else return { handled: false };

  const units = Math.max(1, Math.floor(e.units || Number(row?.units) || Number(e.metadata.units) || 1));
  db.prepare(
    `INSERT INTO org_size_addons (subscription_id, org_id, kind, units, status, current_period_end, cancel_at_period_end, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (subscription_id) DO UPDATE SET
       units = excluded.units,
       status = excluded.status,
       current_period_end = COALESCE(excluded.current_period_end, org_size_addons.current_period_end),
       cancel_at_period_end = excluded.cancel_at_period_end,
       updated_at = excluded.updated_at`
  ).run(e.subscriptionId, orgId, kind, units, status, e.periodEnd, cancelAtPeriodEnd ? 1 : 0, nowText());
  applySizeLimits(db, orgId);
  if (!row || row.status !== status || Number(row.units) !== units) {
    recordAuditEvent(db, {
      orgId,
      action: `billing.${kind}.changed`,
      target: `${units * SIZE_ADDONS[kind].step} ${kind}`,
      metadata: { eventType, status, subscriptionId: e.subscriptionId },
    });
  }
  return { handled: true };
}

export async function createSizeAddonCheckout(input: {
  kind: SizeAddonKind;
  orgId: string;
  units: number;
  customerEmail: string;
  successUrl: string;
}): Promise<string> {
  const productId = getSizeAddonProductId(input.kind);
  if (!productId) throw new Error(`Extra ${input.kind} are not available yet`);
  const data = await creemPost<{ checkout_url?: string }>("/v1/checkouts", {
    product_id: productId,
    units: input.units,
    success_url: input.successUrl,
    request_id: `${input.kind}:${input.orgId}:${Date.now()}`,
    customer: { email: input.customerEmail },
    metadata: { kind: input.kind, orgId: input.orgId, units: input.units },
  });
  if (!data.checkout_url) throw new Error("Creem response missing checkout_url");
  return data.checkout_url;
}

/** Changes how many units are paid for. Creem charges or credits the difference now. */
export async function changeSizeAddon(
  db: DatabaseSync,
  orgId: string,
  kind: SizeAddonKind,
  addon: SizeAddon,
  units: number
): Promise<void> {
  await changeCreemUnits(addon.subscriptionId, units, getSizeAddonProductId(kind));
  db.prepare("UPDATE org_size_addons SET units = ?, updated_at = ? WHERE subscription_id = ?").run(units, nowText(), addon.subscriptionId);
  applySizeLimits(db, orgId);
}

/** Stops the renewal. The extra stays until the paid month ends. */
export async function cancelSizeAddonAtPeriodEnd(db: DatabaseSync, addon: SizeAddon): Promise<void> {
  await cancelCreemAtPeriodEnd(addon.subscriptionId);
  db.prepare("UPDATE org_size_addons SET cancel_at_period_end = 1, updated_at = ? WHERE subscription_id = ?").run(
    nowText(),
    addon.subscriptionId
  );
}

/** Cancels a team's add-ons now, all of them or one kind. Throws if Creem refuses. */
export async function endSizeAddons(db: DatabaseSync, orgId: string, kind?: SizeAddonKind): Promise<void> {
  ensureTable(db);
  const rows = (
    db
      .prepare("SELECT subscription_id, kind FROM org_size_addons WHERE org_id = ? AND status NOT IN ('canceled', 'expired')")
      .all(orgId) as Array<{ subscription_id: string; kind: SizeAddonKind }>
  ).filter((r) => !kind || r.kind === kind);
  for (const r of rows) {
    await cancelCreemSubscription(r.subscription_id);
    db.prepare("UPDATE org_size_addons SET status = 'canceled', updated_at = ? WHERE subscription_id = ?").run(nowText(), r.subscription_id);
  }
  if (rows.length) applySizeLimits(db, orgId);
}

export function canBuySizeAddon(db: DatabaseSync, orgId: string, kind: SizeAddonKind): boolean {
  const org = db.prepare("SELECT plan_id FROM organisations WHERE id = ?").get(orgId) as { plan_id: string } | undefined;
  return Boolean(org && SIZE_ADDONS[kind].plans.has(org.plan_id)) && getOrgBillingAccess(db, orgId).state === "active";
}

/** Nobody keeps paying for an add-on after their plan ended or moved to one that doesn't need it. */
export async function sweepSizeAddons(db: DatabaseSync): Promise<{ ended: number }> {
  ensureTable(db);
  const rows = db
    .prepare(
      `SELECT DISTINCT a.org_id, a.kind, o.plan_id FROM org_size_addons a
       JOIN organisations o ON o.id = a.org_id WHERE a.status NOT IN ('canceled', 'expired')`
    )
    .all() as Array<{ org_id: string; kind: SizeAddonKind; plan_id: string }>;
  let ended = 0;
  for (const r of rows) {
    if (SIZE_ADDONS[r.kind]?.plans.has(r.plan_id) && getOrgBillingAccess(db, r.org_id).state !== "canceled") continue;
    try {
      await endSizeAddons(db, r.org_id, r.kind);
      ended++;
    } catch (err) {
      console.error(`[Zinq Billing] could not end extra ${r.kind}, will retry:`, err);
    }
  }
  return { ended };
}

/**
 * Why this person can't email outside addresses because an add-on ended while
 * the team still uses it, or null. The newest mailboxes, and mailboxes on the
 * newest domains, are the ones over the limit. They keep receiving, and nothing
 * is deleted. Teams that never had the add-on are not affected.
 */
export function endedAddonSendBlock(db: DatabaseSync, userId: string): string | null {
  ensureTable(db);
  const user = db
    .prepare(
      `SELECT u.org_id, u.domain_id, o.max_mailboxes, o.max_domains FROM users u
       JOIN organisations o ON o.id = u.org_id WHERE u.id = ?`
    )
    .get(userId) as { org_id: string; domain_id: string; max_mailboxes: number | string; max_domains: number | string } | undefined;
  if (!user) return null;
  const ended = new Set(
    (
      db.prepare(`SELECT DISTINCT kind FROM org_size_addons WHERE org_id = ? AND status NOT IN ${LIVE}`).all(user.org_id) as Array<{
        kind: string;
      }>
    ).map((r) => r.kind)
  );
  const over = (ids: Array<{ id: string }>, id: string, max: number) => max > 0 && ids.findIndex((r) => r.id === id) >= max;
  if (ended.has("mailboxes")) {
    const ids = db
      .prepare("SELECT id FROM users WHERE org_id = ? ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at, id")
      .all(user.org_id) as Array<{ id: string }>;
    if (over(ids, userId, Number(user.max_mailboxes))) {
      return `This mailbox can receive but not send outside your team: your organisation has ${ids.length} mailboxes and pays for ${Number(user.max_mailboxes)}. An owner can add mailboxes under Admin > Billing, or remove some.`;
    }
  }
  if (ended.has("domains")) {
    const ids = db.prepare("SELECT id FROM domains WHERE org_id = ? ORDER BY created_at, id").all(user.org_id) as Array<{ id: string }>;
    if (over(ids, user.domain_id, Number(user.max_domains))) {
      return `This mailbox can receive but not send outside your team: your organisation has ${ids.length} domains and pays for ${Number(user.max_domains)}. An owner can add domains under Admin > Billing, or remove some.`;
    }
  }
  return null;
}
