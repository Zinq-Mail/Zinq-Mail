import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-billing-contact-test-"));
process.env.ZINQ_DB_PATH = path.join(tmpDir, "zinq.db");
process.env.CREEM_API_KEY = "creem_test_x";

import { getDb } from "../src/lib/db";
import { billingCodeKey, billingContactFor, changeBillingContact, provenAddresses } from "../src/lib/cloud/billing-contact";
import { getOrgContact, issueSignupCode, saveOrgContact, verifySignupCode } from "../src/lib/cloud/signup-verify";
import { saveUserPreferences } from "../src/lib/settings/preferences";

const db = getDb();
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let status = 200;
globalThis.fetch = (async (url: string, init: RequestInit) => {
  calls.push({ url, method: init.method || "GET", body: JSON.parse(String(init.body)) });
  return new Response("{}", { status });
}) as typeof fetch;

function org(id: string, customerId = "") {
  db.prepare("INSERT INTO organisations (id, name, slug, creem_customer_id) VALUES (?, ?, ?, ?)").run(id, id, id, customerId);
  saveOrgContact(db, id, "old@example.test");
  calls = [];
  status = 200;
}

const owner = { id: "u-bc", email: "contact@team.test" };
db.prepare("INSERT INTO domains (id, name, dkim_public_key, dkim_private_key) VALUES ('d-bc', 'team.test', 'x', 'x')").run();
db.prepare("INSERT INTO users (id, email, name, password_hash, domain_id, role) VALUES (?, ?, 'Owner', 'x', 'd-bc', 'owner')").run(owner.id, owner.email);

test("recovery email is offered, never copied on its own", () => {
  org("bc-1");
  saveUserPreferences(db, owner.id, { recoveryEmail: "boss@example.test" });
  assert.deepEqual(billingContactFor(db, "bc-1", owner), { email: "old@example.test", suggestion: "boss@example.test" });
  assert.deepEqual(provenAddresses(db, owner), ["contact@team.test", "boss@example.test"]);
});

test("a team that never paid: the new address is what checkout uses", async () => {
  org("bc-2");
  assert.deepEqual(await changeBillingContact(db, "bc-2", "Boss@Example.test"), { receiptsMoved: true });
  assert.equal(getOrgContact(db, "bc-2"), "boss@example.test");
  assert.equal(calls.length, 0);
  assert.equal(billingContactFor(db, "bc-2", owner).suggestion, null);
});

test("a paying team: the address at Creem changes too", async () => {
  org("bc-3", "cust_3");
  assert.deepEqual(await changeBillingContact(db, "bc-3", "new@example.test"), { receiptsMoved: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.match(calls[0].url, /\/v1\/customers$/);
  assert.deepEqual(calls[0].body, { customer_id: "cust_3", email: "new@example.test" });
});

test("a customer shared with another team is left alone", async () => {
  org("bc-4", "cust_shared");
  org("bc-5", "cust_shared");
  assert.deepEqual(await changeBillingContact(db, "bc-5", "new@example.test"), { receiptsMoved: false });
  assert.equal(calls.length, 0);
  assert.equal(getOrgContact(db, "bc-5"), "new@example.test");
  assert.equal(getOrgContact(db, "bc-4"), "old@example.test");
});

test("Creem refuses the address: saved here, and the owner is told", async () => {
  org("bc-6", "cust_6");
  status = 409;
  assert.deepEqual(await changeBillingContact(db, "bc-6", "taken@example.test"), { receiptsMoved: false });
  assert.equal(getOrgContact(db, "bc-6"), "taken@example.test");
});

test("a code for one team does not work for another", () => {
  const r = issueSignupCode(db, billingCodeKey("bc-1", "x@example.test")) as { code: string };
  assert.equal(verifySignupCode(db, billingCodeKey("bc-2", "x@example.test"), r.code), false);
  assert.equal(verifySignupCode(db, billingCodeKey("bc-1", "x@example.test"), r.code), true);
});
