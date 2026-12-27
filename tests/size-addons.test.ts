import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/lib/migrations";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { handleCreemWebhookEvent } from "../src/lib/cloud/creem";
import { canAddDomainInOrg, canCreateMailboxInOrg, checkAndRecordOutboundSend, ZINQ_PLANS } from "../src/lib/cloud/plans";
import { paidItemFromUrl, paymentHasArrived } from "../src/lib/cloud/payment-return";
import { planTooSmallReason } from "../src/lib/cloud/storage-limits";
import {
  canBuySizeAddon,
  changeSizeAddon,
  extraSize,
  getSizeAddon,
  SIZE_ADDONS,
  sweepSizeAddons,
  type SizeAddonKind,
} from "../src/lib/cloud/size-addons";

process.env.ZINQ_EDITION = "cloud";
process.env.CREEM_API_KEY = "creem_test_x";
process.env.CREEM_PRODUCT_MAILBOXES_MONTHLY = "prod_mbx";
process.env.CREEM_PRODUCT_DOMAINS_MONTHLY = "prod_dom";
process.env.CREEM_PRODUCT_STORAGE_MONTHLY = "prod_storage";
process.env.CREEM_PRODUCT_SOLO_MONTHLY = "prod_solo_m";
process.env.CREEM_PRODUCT_TEAM_MONTHLY = "prod_team_m";
process.env.CREEM_PRODUCT_BUSINESS_MONTHLY = "prod_biz_m";

function setup(product = "prod_solo_m") {
  const db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  db.exec(`CREATE TABLE IF NOT EXISTS personal_plans (
    user_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'inactive', creem_customer_id TEXT,
    creem_subscription_id TEXT, current_period_end TEXT, cancel_at_period_end INTEGER NOT NULL DEFAULT 0, updated_at TEXT
  )`);
  db.prepare("INSERT INTO organisations (id, name, slug) VALUES ('org-s', 'S', 's')").run();
  plan(db, product);
  return db;
}
function plan(db: DatabaseSync, product: string, eventType = "subscription.paid") {
  handleCreemWebhookEvent(db, {
    eventType,
    object: { id: "sub_plan", object: "subscription", product, customer: "cust_1", metadata: { orgId: "org-s" } },
  });
}
function addon(db: DatabaseSync, kind: SizeAddonKind, eventType: string, units?: number, metadata: Record<string, string> = { kind, orgId: "org-s" }, customer = "cust_1") {
  return handleCreemWebhookEvent(db, {
    eventType,
    object: {
      id: `sub_${kind}`,
      object: "subscription",
      product: { id: kind === "mailboxes" ? "prod_mbx" : "prod_dom" },
      customer: { id: customer },
      items: units ? [{ units }] : undefined,
      metadata,
      current_period_end_date: "2027-01-27T00:00:00.000Z",
    },
  });
}
const org = (db: DatabaseSync) => ({
  ...(db.prepare("SELECT plan_id AS plan, billing_status AS state, max_mailboxes AS m, max_domains AS d, creem_subscription_id AS sub FROM organisations WHERE id = 'org-s'").get() as object),
});
function people(db: DatabaseSync, n: number) {
  db.prepare("INSERT OR IGNORE INTO domains (id, name, dkim_public_key, dkim_private_key, org_id, created_at) VALUES ('d1', 'one.com', 'x', 'x', 'org-s', '2026-01-01 00:00:00')").run();
  for (let i = 1; i <= n; i++) {
    db.prepare("INSERT INTO users (id, email, name, password_hash, domain_id, role, org_id, created_at) VALUES (?, ?, 'U', 'x', 'd1', ?, 'org-s', ?)").run(
      `u${i}`, `u${i}@one.com`, i === n ? "owner" : "member", `2026-01-0${i} 00:00:00`
    );
  }
}

test("Size add-ons: a payment raises only its own limit and leaves the plan alone", () => {
  const db = setup();
  assert.equal(addon(db, "mailboxes", "subscription.paid", 1).orgId, undefined, "no plan emails");
  addon(db, "mailboxes", "subscription.active", 1);
  assert.deepEqual(org(db), { plan: "solo", state: "active", m: 8, d: 1, sub: "sub_plan" });
  addon(db, "domains", "subscription.paid", 2);
  assert.deepEqual(org(db), { plan: "solo", state: "active", m: 8, d: 3, sub: "sub_plan" });
  addon(db, "domains", "subscription.canceled");
  assert.deepEqual(org(db), { plan: "solo", state: "active", m: 8, d: 1, sub: "sub_plan" });
  addon(db, "domains", "subscription.paid", 2);
  assert.equal(extraSize(db, "org-s").domains, 0, "a late retry can't bring it back");
});

test("Size add-ons: the raised limits are what mailbox and domain creation check", () => {
  const db = setup();
  people(db, 3);
  assert.equal(canCreateMailboxInOrg(db, "org-s").allowed, false);
  assert.equal(canAddDomainInOrg(db, "org-s").allowed, false);
  addon(db, "mailboxes", "subscription.paid", 1);
  addon(db, "domains", "subscription.paid", 1);
  assert.equal(canCreateMailboxInOrg(db, "org-s", 5).allowed, true);
  assert.equal(canCreateMailboxInOrg(db, "org-s", 6).allowed, false);
  assert.equal(canAddDomainInOrg(db, "org-s").allowed, true);
});

test("Size add-ons: stay through a plan change, a failed payment and a scheduled end", () => {
  const db = setup();
  addon(db, "mailboxes", "subscription.paid", 2);
  addon(db, "domains", "subscription.paid", 1);
  plan(db, "prod_team_m");
  assert.deepEqual(org(db), { plan: "team", state: "active", m: 25, d: 4, sub: "sub_plan" });
  addon(db, "mailboxes", "subscription.past_due");
  addon(db, "mailboxes", "subscription.scheduled_cancel");
  assert.equal(getSizeAddon(db, "org-s", "mailboxes")?.cancelAtPeriodEnd, true);
  assert.deepEqual(org(db), { plan: "team", state: "active", m: 25, d: 4, sub: "sub_plan" });
  plan(db, "prod_biz_m");
  assert.deepEqual(org(db), { plan: "business", state: "active", m: 60, d: -1, sub: "sub_plan" });
});

test("Size add-ons: domains are sold only where they are limited", () => {
  const db = setup("prod_team_m");
  assert.equal(canBuySizeAddon(db, "org-s", "domains"), true);
  plan(db, "prod_biz_m");
  assert.equal(canBuySizeAddon(db, "org-s", "domains"), false);
  assert.equal(canBuySizeAddon(db, "org-s", "mailboxes"), true);
});

test("Size add-ons: the sweep ends what the plan no longer needs, and everything when the plan ends", async () => {
  const db = setup();
  addon(db, "mailboxes", "subscription.paid", 1);
  addon(db, "domains", "subscription.paid", 1);
  const real = globalThis.fetch;
  const urls: string[] = [];
  let status = 200;
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return new Response("{}", { status });
  }) as typeof fetch;
  try {
    assert.equal((await sweepSizeAddons(db)).ended, 0);
    plan(db, "prod_biz_m");
    status = 500;
    assert.equal((await sweepSizeAddons(db)).ended, 0);
    assert.ok(getSizeAddon(db, "org-s", "domains"), "kept for a retry when Creem fails");
    status = 200;
    urls.length = 0;
    assert.equal((await sweepSizeAddons(db)).ended, 1);
    assert.deepEqual(urls.map((u) => u.split("/subscriptions/")[1]), ["sub_domains/cancel"]);
    assert.ok(getSizeAddon(db, "org-s", "mailboxes"));
    plan(db, "prod_biz_m", "subscription.canceled");
    assert.equal((await sweepSizeAddons(db)).ended, 1);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(extraSize(db, "org-s"), { mailboxes: 0, domains: 0 });
});

test("Size add-ons: changing the number calls Creem and moves the limit", async () => {
  const db = setup();
  addon(db, "mailboxes", "subscription.paid", 1);
  const bodies: unknown[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ items: [{ id: "i1", price_id: "p1" }] }), { status: 200 });
  }) as typeof fetch;
  try {
    await changeSizeAddon(db, "org-s", "mailboxes", getSizeAddon(db, "org-s", "mailboxes")!, 3);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(bodies, [{ items: [{ id: "i1", price_id: "p1", units: 3 }], update_behavior: "proration-charge-immediately" }]);
  assert.equal((org(db) as { m: number }).m, 18);
});

test("Size add-ons: a direct Creem payment goes to the customer's team, and never to a guess", () => {
  const db = setup();
  assert.equal(addon(db, "mailboxes", "subscription.paid", 1, {}, "cust_other").handled, false);
  assert.equal((org(db) as { m: number }).m, 3);
  assert.equal(addon(db, "mailboxes", "subscription.paid", 1, {}).handled, true);
  assert.equal((org(db) as { m: number }).m, 8);
});

test("Size add-ons: after the extra ends, only the newest mailboxes over the limit stop sending outside", () => {
  const db = setup();
  people(db, 5);
  assert.equal(checkAndRecordOutboundSend(db, "u4", 1).allowed, true, "a team that never had the add-on is not touched");
  addon(db, "mailboxes", "subscription.paid", 1);
  assert.equal(checkAndRecordOutboundSend(db, "u4", 1).allowed, true);
  addon(db, "mailboxes", "subscription.canceled");
  const can = (id: string) => checkAndRecordOutboundSend(db, id, 1).allowed;
  assert.deepEqual(["u1", "u2", "u3", "u4", "u5"].map(can), [true, true, false, false, true], "the owner (u5) always counts first");
  assert.match(checkAndRecordOutboundSend(db, "u4", 1).reason || "", /5 mailboxes and pays for 3/);
  db.prepare("DELETE FROM users WHERE id IN ('u1', 'u2')").run();
  assert.equal(can("u4"), true, "fits again");
});

test("Size add-ons: after extra domains end, mailboxes on the newest domain stop sending outside", () => {
  const db = setup();
  people(db, 2);
  addon(db, "domains", "subscription.paid", 1);
  db.prepare("INSERT INTO domains (id, name, dkim_public_key, dkim_private_key, org_id, created_at) VALUES ('d2', 'two.com', 'x', 'x', 'org-s', '2026-02-01 00:00:00')").run();
  db.prepare("UPDATE users SET domain_id = 'd2' WHERE id = 'u1'").run();
  assert.equal(checkAndRecordOutboundSend(db, "u1", 1).allowed, true);
  addon(db, "domains", "subscription.canceled");
  assert.equal(checkAndRecordOutboundSend(db, "u1", 1).allowed, false);
  assert.equal(checkAndRecordOutboundSend(db, "u2", 1).allowed, true);
});

test("Size add-ons: count when checking if a smaller plan fits", () => {
  const usage = { mailboxCount: 7, domainCount: 2, pooledUsedBytes: 0 };
  assert.match(planTooSmallReason(usage, ZINQ_PLANS.solo, 0) || "", /Solo allows 3/);
  assert.match(planTooSmallReason(usage, ZINQ_PLANS.solo, 0, { mailboxes: 5, domains: 0 }) || "", /2 domains; Solo allows 1/);
  assert.equal(planTooSmallReason(usage, ZINQ_PLANS.solo, 0, { mailboxes: 5, domains: 1 }), null);
});

test("Size add-ons: matching the next plan's mailboxes always costs more than the next plan", () => {
  const { step, priceUsd } = SIZE_ADDONS.mailboxes;
  for (const [small, big] of [["solo", "team"], ["team", "business"], ["business", "scale"]] as const) {
    const units = Math.ceil((ZINQ_PLANS[big].maxMailboxes - ZINQ_PLANS[small].maxMailboxes) / step);
    assert.ok(ZINQ_PLANS[small].monthlyPriceUsd + units * priceUsd > ZINQ_PLANS[big].monthlyPriceUsd, `${small} monthly`);
    assert.ok(ZINQ_PLANS[small].yearlyPriceUsd + units * priceUsd > ZINQ_PLANS[big].yearlyPriceUsd, `${small} yearly`);
  }
});

test("Size add-ons: back from checkout, the page waits for the right add-on", () => {
  assert.equal(paidItemFromUrl("?billing=mailboxes-success"), "mailboxes");
  const info = { access: { state: "active" }, sizeAddons: [{ kind: "domains", current: {} }, { kind: "mailboxes", current: null }] };
  assert.equal(paymentHasArrived("mailboxes", info), false);
  assert.equal(paymentHasArrived("domains", info), true);
});
