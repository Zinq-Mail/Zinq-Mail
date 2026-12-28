import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-open-limits-test-"));
process.env.ZINQ_DB_PATH = path.join(tmpDir, "zinq.db");
process.env.ZINQ_STORAGE_DIR = path.join(tmpDir, "storage");

import { NextRequest } from "next/server";
import { simpleParser } from "mailparser";
import { getDb } from "../src/lib/db";
import { POST as reportError } from "../src/app/api/monitoring/errors/route";
import { POST as registerClient } from "../src/app/api/oauth/register/route";

function post(url: string, ip: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}
const rows = () => (getDb().prepare("SELECT COUNT(*) AS n FROM error_events").get() as { n: number }).n;

test("error reports: a normal one is stored, a huge or broken one is not", async () => {
  assert.equal((await reportError(post("/api/monitoring/errors", "10.0.0.1", { message: "boom" }))).status, 201);
  assert.equal(rows(), 1);
  const huge = { message: "boom", context: { filler: "x".repeat(20_000) } };
  assert.equal((await reportError(post("/api/monitoring/errors", "10.0.0.1", huge))).status, 413);
  assert.equal((await reportError(post("/api/monitoring/errors", "10.0.0.1", {}))).status, 400);
  assert.equal(rows(), 1);
});

test("error reports: one address is stopped, another still gets through", async () => {
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await reportError(post("/api/monitoring/errors", "10.0.0.2", { message: "x" }))).status;
  assert.equal(last, 429);
  assert.equal((await reportError(post("/api/monitoring/errors", "10.0.0.3", { message: "x" }))).status, 201);
});

test("app registration works and is limited per address", async () => {
  const body = { client_name: "Test", redirect_uris: ["https://example.com/cb"] };
  assert.equal((await registerClient(post("/api/oauth/register", "10.0.1.1", body))).status, 201);
  let last = 0;
  for (let i = 0; i < 100; i++) last = (await registerClient(post("/api/oauth/register", "10.0.1.1", body))).status;
  assert.equal(last, 429);
});

test("a deeply nested email is read quickly", async () => {
  const depth = 20_000;
  const html = `${"<div>".repeat(depth)}hello${"</div>".repeat(depth)}`;
  const started = Date.now();
  const mail = await simpleParser(`From: a@example.com\r\nTo: b@example.com\r\nSubject: deep\r\nContent-Type: text/html\r\n\r\n${html}`);
  assert.match(String(mail.html), /hello/);
  assert.ok(Date.now() - started < 5000);
});
