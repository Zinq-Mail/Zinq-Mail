// Extra mailboxes and domains end-to-end against a running instance with fake Creem (scripts/smoke/fake-services.mjs).
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { signupProof } from "./signup-helper.mjs";

const BASE = process.argv[2] || "http://localhost:3005";
const SECRET = process.env.CREEM_WEBHOOK_SECRET || "whsec_test";
const require = createRequire(new URL("../../package.json", import.meta.url).pathname);
const pg = require("pg");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || "postgresql://zinq:zinq@127.0.0.1:55432/zinq_test" });
await db.connect();

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(ok ? "ok  " : "FAIL", name, "-", detail);
};
async function req(cookie, method, path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const set = r.headers.get("set-cookie");
  const data = await r.json().catch(() => null);
  return { status: r.status, data, cookie: set && /zinq_session=/.test(set) ? set.split(";")[0] : cookie };
}
const stamp = Date.now();
let n = 0;
function webhook(eventType, object) {
  const raw = JSON.stringify({ id: `evt_sz_${stamp}_${++n}`, eventType, object });
  return req("", "POST", "/api/webhooks/creem", raw, { "creem-signature": crypto.createHmac("sha256", SECRET).update(raw).digest("hex") });
}
const signup = await req("", "POST", "/api/cloud/signup", { verifiedToken: await signupProof(BASE), orgName: "Size Co", domainName: `size${stamp}.com`, ownerName: "Size Owner", username: "owner", password: "Owner-pass-123", planId: "solo" });
const c = signup.cookie;
const orgId = signup.data?.org?.id;
const org = async () => (await db.query("select plan_id, billing_status, max_mailboxes as m, max_domains as d, creem_subscription_id as sub from organisations where id=$1", [orgId])).rows[0];
const billing = async () => (await req(c, "GET", "/api/cloud/billing")).data;
const info = async (kind) => (await billing()).sizeAddons.find((a) => a.kind === kind);
const post = (kind, units, cookie = c) => req(cookie, "POST", "/api/cloud/billing/addons", { kind, units });
const product = { mailboxes: "prod_mbx", domains: "prod_dom" };
const pay = (kind, type, units) => webhook(type, { id: `sub_${kind}_${stamp}`, object: "subscription", product: { id: product[kind] }, customer: { id: `cust_${stamp}` }, items: [{ units }], metadata: { kind, orgId }, current_period_end_date: "2027-01-27T00:00:00.000Z" });
const plan = (type, p) => webhook(type, { id: `sub_plan_${stamp}`, object: "subscription", product: { id: p }, customer: { id: `cust_${stamp}` }, metadata: { orgId } });

check("not offered during the trial", (await info("mailboxes")).available === false && (await post("mailboxes", 1)).status === 400, signup.status);
await plan("subscription.paid", "prod_solo_m");
check("both offered on a paid Solo plan", (await info("mailboxes")).available && (await info("domains")).available, "");

const buy = await post("mailboxes", 1);
const log = fs.readFileSync("/tmp/fake.log", "utf8");
check("buying opens Creem checkout for the right product and team", Boolean(buy.data?.checkoutUrl) && log.split("\n").some((l) => l.includes('"product_id":"prod_mbx"') && l.includes(orgId) && l.includes('"units":1')), JSON.stringify(buy.data));
await pay("mailboxes", "subscription.active", 1);
await pay("mailboxes", "subscription.paid", 1);
await pay("domains", "subscription.paid", 1);
let o = await org();
check("5 mailboxes and 1 domain added once, plan untouched", o.m == 8 && o.d == 2 && o.plan_id === "solo" && o.sub === `sub_plan_${stamp}`, JSON.stringify(o));

const dom = (await db.query("select id from domains where org_id=$1", [orgId])).rows[0];
const made = [];
for (let i = 1; i <= 8; i++) made.push((await req(c, "POST", "/api/admin/users", { name: `P${i}`, username: `p${i}`, domainId: dom.id, password: "Mem-pass-1234" })).status);
check("8 mailboxes fit, the 9th is refused", made.slice(0, 7).every((s) => s < 300) && made[7] >= 400, made.join(","));
const mc = (await req("", "POST", "/api/auth/login", { email: `p7@size${stamp}.com`, password: "Mem-pass-1234" })).cookie;
check("members can't change add-ons", (await post("mailboxes", 2, mc)).status === 403, "403");

check("changing to 10 extra", (await post("mailboxes", 2)).data?.changed && (await org()).m == 13, (await org()).m);
check("back to 5 extra still fits 8 people", (await post("mailboxes", 1)).data?.changed && (await org()).m == 8, (await org()).m);
check("too many is refused", (await post("mailboxes", 21)).status === 400, "400");

const stop = await post("mailboxes", 0);
check("stopping keeps them until the month ends", stop.data?.canceled && (await info("mailboxes")).current.cancelAtPeriodEnd && (await org()).m == 8, JSON.stringify(stop.data));
const send = async () => (await req(mc, "POST", "/api/messages", { to: ["someone@example.net"], subject: "hi", textBody: "hi", text: "hi" }));
const before = await send();
await pay("mailboxes", "subscription.canceled", 1);
o = await org();
check("after the end only the plan's mailboxes are left", o.m == 3 && o.billing_status === "active" && o.plan_id === "solo", JSON.stringify(o));
const people = Number((await db.query("select count(*) as n from users where org_id=$1", [orgId])).rows[0].n);
check("no mailbox was deleted", people === 8, people);
const after = await send();
check("sending outside is stopped for the newest mailbox only once the add-on has ended", before.status < 300 && !/can receive but not send/.test(JSON.stringify(before.data)) && /can receive but not send/.test(JSON.stringify(after.data)), `${before.status} ${JSON.stringify(before.data).slice(0, 160)} | ${after.status} ${JSON.stringify(after.data).slice(0, 260)}`);

await plan("subscription.update", "prod_biz_m");
o = await org();
check("Business has unlimited domains and no domain add-on", o.d == -1 && !(await info("domains")).available && (await post("domains", 2)).status === 400, JSON.stringify(o));
if (process.env.PRINT_COOKIE) {
  await plan("subscription.update", "prod_solo_m");
  fs.writeFileSync(process.env.PRINT_COOKIE, c);
}
await db.end();
process.exit(failed ? 1 : 0);
