// Billing email end-to-end against a running instance with fake Creem and Mailgun (fake-services.mjs).
import crypto from "node:crypto";
import fs from "node:fs";
import { signupProof } from "./signup-helper.mjs";

const BASE = process.argv[2] || "http://localhost:3005";
const SECRET = process.env.CREEM_WEBHOOK_SECRET || "whsec_test";
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(ok ? "ok  " : "FAIL", name, "-", detail);
};
const log = () => fs.readFileSync("/tmp/fake.log", "utf8");
async function req(cookie, method, path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const set = r.headers.get("set-cookie");
  return { status: r.status, data: await r.json().catch(() => null), cookie: set && /zinq_session=/.test(set) ? set.split(";")[0] : cookie };
}
async function codeFor(email) {
  for (let i = 0; i < 20; i++) {
    const line = log().split("\n").reverse().find((l) => l.includes(`to=${email}`) && /subject=\d{6} /.test(l));
    if (line) return line.match(/subject=(\d{6}) /)[1];
    await new Promise((r) => setTimeout(r, 250));
  }
  return "";
}
const stamp = Date.now();
const old = `old${stamp}@contact.test`;
const recovery = `boss${stamp}@contact.test`;
const third = `accounts${stamp}@contact.test`;
const signup = await req("", "POST", "/api/cloud/signup", { verifiedToken: await signupProof(BASE, old), orgName: "Bill Co", domainName: `bill${stamp}.com`, ownerName: "Bill Owner", username: "owner", password: "Owner-pass-123", planId: "solo" });
const c = signup.cookie;
const orgId = signup.data?.org?.id;
const contact = async () => (await req(c, "GET", "/api/cloud/billing")).data.billingContact;
const checkout = async () => {
  await req(c, "POST", "/api/cloud/billing/checkout", { planId: "solo", billing: "monthly" });
  return JSON.parse(log().split("\n").filter((l) => l.startsWith("CREEM checkout")).pop().slice(15)).customer.email;
};

check("starts as the sign-up address", (await contact()).email === old, signup.status);
await req(c, "POST", "/api/settings/recovery-email", { email: recovery });
await req(c, "PUT", "/api/settings/recovery-email", { email: recovery, code: await codeFor(recovery) });
const offered = await contact();
check("a new recovery email is offered, not copied", offered.email === old && offered.suggestion === recovery, JSON.stringify(offered));
check("checkout still uses the billing email", (await checkout()) === old);
const one = await req(c, "PUT", "/api/cloud/billing/contact", { email: recovery });
check("one click uses the recovery email", one.status === 200 && one.data.receiptsMoved, JSON.stringify(one.data));
check("checkout now opens with it", (await checkout()) === recovery);

check("any other address needs a code", (await req(c, "PUT", "/api/cloud/billing/contact", { email: third })).status === 400);
await req(c, "POST", "/api/cloud/billing/contact", { email: third });
const raw = JSON.stringify({ id: `evt_be_${stamp}`, eventType: "subscription.paid", object: { id: `sub_be_${stamp}`, object: "subscription", product: { id: "prod_solo_m" }, customer: { id: `cust_be_${stamp}` }, metadata: { orgId } } });
await req("", "POST", "/api/webhooks/creem", raw, { "creem-signature": crypto.createHmac("sha256", SECRET).update(raw).digest("hex") });
const paid = await req(c, "PUT", "/api/cloud/billing/contact", { email: third, code: await codeFor(third) });
check("with the code it is saved", paid.data?.email === third && paid.data.receiptsMoved, JSON.stringify(paid.data));
check("a paying team's address changes at Creem", log().includes(`{"customer_id":"cust_be_${stamp}","email":"${third}"}`));
check("signed out is refused", (await req("", "PUT", "/api/cloud/billing/contact", { email: third })).status === 403);

console.log(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
