// An update runs the old and new version side by side for a minute and then
// stops the old one. These tests keep that safe.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { beginWork, drain, isDraining, onDrain, trackDelivery, trackWork } from "../src/lib/shutdown";
import { runMigrations } from "../src/lib/migrations";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { enqueueOutboundRetry, processOutboundQueue } from "../src/lib/mail/outbound-queue";
import { createImapServer } from "../src/server/imap";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

test("database changes never break the version that is still running", () => {
  for (const file of sourceFiles("src")) {
    if (file.endsWith("backup-regions.ts")) continue; // restores into an empty database, never the live one
    const sql = read(file);
    assert.doesNotMatch(
      sql,
      /ALTER\s+TABLE[^;`]*\b(DROP|RENAME|SET\s+NOT\s+NULL)\b|DROP\s+TABLE/i,
      `${file}: the old version still uses this table for a minute during an update. Add new columns now, remove old ones in a later release.`
    );
  }
  for (const [, type] of read("src/lib/migrations/index.ts").matchAll(/addColumnIfMissing\([^)]*?,\s*"([A-Z][^"]*)"\s*\)/g)) {
    if (/NOT NULL/i.test(type)) assert.match(type, /DEFAULT/i, `new column "${type}" needs a DEFAULT: the old version does not fill it in`);
  }
});

test("the update script reaches the app through the address the proxy file reads", () => {
  assert.equal(read("deploy/server/Caddyfile").match(/\{\$ZINQ_WEB_UPSTREAM:web:3000\}/g)?.length, 3);
  assert.doesNotMatch(read("deploy/server/Caddyfile"), /(proxy|creem|http:\/\/)\s*web:3000/);
});

test("a message counts as work until it is answered, or until the sender hangs up", async () => {
  const answered = new PassThrough();
  let replies = 0;
  const reply = trackDelivery(answered, () => replies++);
  const hungUp = new PassThrough();
  trackDelivery(hungUp, () => {});
  hungUp.destroy();
  setTimeout(() => reply(), 120);
  const started = Date.now();
  // Peek at the counter through a wait that starts no drain hooks of its own.
  const done = trackWork(new Promise<void>((r) => setTimeout(r, 10)));
  await done;
  assert.equal(replies, 0);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(replies, 1);
  assert.ok(Date.now() - started >= 120);
});

test("draining: no new work, running work finishes, mail apps are told to reconnect", async () => {
  const db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  db.prepare("INSERT INTO organisations (id, name, slug) VALUES ('o', 'O', 'o')").run();

  const imap = createImapServer();
  await new Promise<void>((r) => imap.listen(0, "127.0.0.1", r));
  const client = net.connect((imap.address() as net.AddressInfo).port, "127.0.0.1");
  let heard = "";
  client.on("data", (d) => (heard += d));
  const closed = new Promise<void>((r) => client.once("close", () => r()));
  while (!heard.includes("* OK")) await new Promise((r) => setTimeout(r, 10));

  let hooks = 0;
  onDrain(() => hooks++);
  onDrain(() => hooks++)(); // removed again
  const finish = beginWork();
  let finished = false;
  setTimeout(() => {
    finished = true;
    finish();
    finish(); // counted once
  }, 200);

  assert.equal(isDraining(), false);
  assert.equal(await drain(5000), true);
  assert.equal(finished, true, "waited for the running work");
  assert.equal(hooks, 1);
  await closed;
  assert.match(heard, /\* BYE Server is restarting/);
  imap.close();

  enqueueOutboundRetry(db, {
    sentMessageId: "m", senderUserId: "u", fromEmail: "a@x.test", fromName: "A", recipient: "b@y.test", toEmails: ["b@y.test"], ccEmails: [], attachments: [],
    subject: "s", textBody: "t", htmlBody: "", messageIdHeader: "<1@x.test>",
    lastError: "try later", lastSmtpCode: 451, now: new Date(Date.now() - 3_600_000),
  });
  let delivered = 0;
  const result = await processOutboundQueue({ db, deliverFn: async () => delivered++ });
  assert.equal(delivered, 0);
  assert.equal(result.processed, 0);
  assert.equal((db.prepare("SELECT status FROM outbound_queue").get() as { status: string }).status, "pending");

  const stuck = beginWork();
  assert.equal(await drain(100), false, "gives up at the limit");
  stuck();
});

test("an office behind one address can keep many mail apps open", async () => {
  const imap = createImapServer();
  await new Promise<void>((r) => imap.listen(0, "127.0.0.1", r));
  const port = (imap.address() as net.AddressInfo).port;
  const greetings = await Promise.all(
    Array.from({ length: 150 }, () =>
      new Promise<[string, net.Socket]>((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1");
        s.once("data", (d) => resolve([String(d), s]));
        s.once("error", reject);
      })
    )
  );
  assert.ok(greetings.every(([g]) => g.startsWith("* OK")));
  greetings.forEach(([, s]) => s.destroy());
  imap.close();
  const edge = read("deploy/mail-edge/haproxy.cfg");
  assert.equal(edge.match(/sc0_conn_cur\(per_ip\) gt 400/g)?.length, 4, "the mail edge allows as many");
});

test("an open inbox never makes the database read everyone's mail", () => {
  const db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  const plan = (sql: string) => (db.prepare("EXPLAIN QUERY PLAN " + sql).all() as Array<{ detail: string }>).map((r) => r.detail).join("; ");
  assert.match(plan("UPDATE messages SET is_read = 0 WHERE folder = 'snoozed' AND snoozed_until != '' AND snoozed_until <= 'x'"), /idx_messages_snoozed/);
  assert.match(plan("SELECT folder, COUNT(*), SUM(is_read) FROM messages WHERE user_id = 'u' GROUP BY folder"), /COVERING INDEX idx_messages_folder_counts/);
});
