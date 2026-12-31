import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-imap-structure-"));
process.env.ZINQ_DB_PATH = path.join(tmpDir, "zinq.db");
process.env.ZINQ_STORAGE_DIR = path.join(tmpDir, "storage");
process.env.ZINQ_DEFAULT_DOMAIN = "example.com";

import { getDb } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth";
import { findMimeSection, formatBodyStructure, parseMimeStructure } from "../src/lib/mail/mime-structure";
import { createImapServer } from "../src/server/imap";

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const crlf = (lines: string[]) => lines.join("\r\n");

const ALTERNATIVE = crlf([
  "From: Launch Llama <hi@example.org>",
  "Subject: Finish your order",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="--_NmP-d24a-Part_1"',
  "",
  "----_NmP-d24a-Part_1",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Finish =E2=80=A2 order=",
  " now",
  "----_NmP-d24a-Part_1",
  "Content-Type: text/html; charset=utf-8",
  "Content-Transfer-Encoding: 7bit",
  "",
  "<p>Finish</p>",
  "----_NmP-d24a-Part_1--",
  "",
]);

const NESTED = crlf([
  "Subject: Files",
  "Content-Type: multipart/mixed; boundary=out",
  "",
  "--out",
  "Content-Type: multipart/alternative; boundary=out-in",
  "",
  "--out-in",
  "",
  "plain",
  "--out-in",
  "Content-Type: text/html",
  "",
  "<b>html</b>",
  "--out-in--",
  "--out",
  'Content-Type: application/pdf; name="a \\"b\\".pdf"',
  "Content-Transfer-Encoding: base64",
  'Content-Disposition: attachment; filename="a.pdf"',
  "",
  "AAAA",
  "--out",
  "Content-Type: message/rfc822",
  "",
  'From: "Eve" <eve@example.org>',
  "Subject: Inner",
  "",
  "inner body",
  "--out--",
]);

const section = (text: string, name: string) => {
  const raw = Buffer.from(text);
  return findMimeSection(raw, parseMimeStructure(raw), name);
};

test("structure of a plain + HTML email names both parts, their encoding and size", () => {
  const raw = Buffer.from(ALTERNATIVE);
  const root = parseMimeStructure(raw);
  assert.equal(
    formatBodyStructure(raw, root, false),
    '(("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "QUOTED-PRINTABLE" 29 2)' +
      '("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" 13 1) "ALTERNATIVE")'
  );
  assert.match(formatBodyStructure(raw, root, true), /"ALTERNATIVE" \("BOUNDARY" "--_NmP-d24a-Part_1"\) NIL NIL NIL\)$/);
});

test("numbered sections return only that part", () => {
  assert.equal(section(ALTERNATIVE, "1")?.body.toString(), "Finish =E2=80=A2 order=\r\n now");
  assert.equal(section(ALTERNATIVE, "2")?.body.toString(), "<p>Finish</p>");
  assert.match(section(ALTERNATIVE, "1.MIME")!.headers.toString(), /^Content-Type: text\/plain[^]*quoted-printable\r\n\r\n$/);
  assert.equal(section(ALTERNATIVE, "3"), null);

  assert.equal(section(NESTED, "1.1")?.body.toString(), "plain");
  assert.equal(section(NESTED, "1.2")?.body.toString(), "<b>html</b>");
  assert.equal(section(NESTED, "2")?.body.toString(), "AAAA");
  assert.equal(section(NESTED, "3.HEADER")?.headers.toString(), 'From: "Eve" <eve@example.org>\r\nSubject: Inner\r\n\r\n');
  assert.equal(section(NESTED, "3.1")?.body.toString(), "inner body");
  assert.equal(section(NESTED, "2.HEADER"), null);

  const structure = formatBodyStructure(Buffer.from(NESTED), parseMimeStructure(Buffer.from(NESTED)), true);
  assert.ok(structure.includes('("ATTACHMENT" ("FILENAME" "a.pdf"))'));
  assert.ok(structure.includes('"a \\"b\\".pdf"'));
  assert.ok(structure.includes('(("Eve" NIL "eve" "example.org"))'));
});

test("single-part, broken and cut-off emails still get a usable structure", () => {
  const single = "Content-Type: text/html\nContent-Transfer-Encoding: quoted-printable\n\n<p>a=3Db</p>";
  assert.equal(section(single, "1")?.body.toString(), "<p>a=3Db</p>");
  assert.match(formatBodyStructure(Buffer.from(single), parseMimeStructure(Buffer.from(single)), false), /^\("TEXT" "HTML" .*"QUOTED-PRINTABLE" 12 1\)$/);

  for (const broken of ["", "Subject: x", "Content-Type: multipart/mixed\r\n\r\nhi", "Content-Type: multipart/mixed; boundary=a\r\n\r\nhi", "Content-Type: nonsense\r\n\r\nhi"]) {
    assert.match(formatBodyStructure(Buffer.from(broken), parseMimeStructure(Buffer.from(broken)), false), /^\("TEXT" "PLAIN" /);
  }
  assert.equal(section(ALTERNATIVE.slice(0, ALTERNATIVE.indexOf("</p>")), "2")?.body.toString(), "<p>Finish");
});

async function imapCommands(port: number, commands: string[]): Promise<string> {
  const socket = net.createConnection({ host: "127.0.0.1", port });
  let out = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => (out += chunk));
  try {
    for (const [i, command] of commands.entries()) {
      socket.write(`t${i} ${command}\r\n`);
      const done = new RegExp(`^t${i} (OK|NO|BAD) `, "m");
      const start = Date.now();
      while (!done.test(out)) {
        if (Date.now() - start > 5000) throw new Error(`timeout: ${command}\n${out}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    return out;
  } finally {
    socket.destroy();
  }
}

test("IMAP: mail apps get the real structure and the single part they ask for", async () => {
  const db = getDb();
  const domain = db.prepare("SELECT id, org_id FROM domains LIMIT 1").get() as { id: string; org_id: string } | undefined;
  if (!domain) db.prepare("INSERT INTO domains (id, name, dkim_selector, dkim_public_key, dkim_private_key, verified, org_id) VALUES ('d1', 'example.com', 'z', '', '', 1, 'org-default')").run();
  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, domain_id, org_id, role, status) VALUES ('u1', 'ann@example.com', 'Ann', ?, ?, ?, 'owner', 'active')"
  ).run(await hashPassword("SecretPass123!"), domain?.id || "d1", domain?.org_id || "org-default");

  const server = createImapServer({ secure: false, tls: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const out = await imapCommands((server.address() as net.AddressInfo).port, [
      'LOGIN "ann@example.com" "SecretPass123!"',
      `APPEND INBOX {${ALTERNATIVE.length}+}\r\n${ALTERNATIVE}`,
      "SELECT INBOX",
      "FETCH * (ENVELOPE BODYSTRUCTURE)",
      "FETCH * (BODY.PEEK[1] BODY.PEEK[2]<3.6> BODY.PEEK[7] BODY.PEEK[HEADER])",
    ]);
    assert.match(out, /BODYSTRUCTURE \(\("TEXT" "PLAIN" .*"QUOTED-PRINTABLE" 29 2 .*"ALTERNATIVE"/);
    assert.match(out, /ENVELOPE \("\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d \+0000"/);
    assert.ok(out.includes("BODY[1] {29}\r\nFinish =E2=80=A2 order=\r\n now"));
    assert.ok(out.includes("BODY[2]<3> {6}\r\nFinish"));
    assert.ok(out.includes("BODY[7] NIL"));
    assert.match(out, /Part_1"\r\n\r\n\)/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a sent email without a stored copy is rebuilt with the same bytes every time", async () => {
  const { getRawMessageBuffer } = await import("../src/lib/mail/imap-store");
  const { getBlobStorage } = await import("../src/lib/storage/blob");
  const row = {
    id: "m-1", folder: "sent", subject: "Hi", from_email: "ann@example.com", from_name: "Ann",
    to_emails: '["bob@example.com"]', cc_emails: "[]", bcc_emails: "[]", text_body: "hello", html_body: "<p>hello</p>",
    created_at: "2026-12-31 07:00:00",
  } as unknown as Parameters<typeof getRawMessageBuffer>[2];
  const first = await getRawMessageBuffer(getDb(), getBlobStorage(), row);
  const second = await getRawMessageBuffer(getDb(), getBlobStorage(), row);
  assert.equal(first.toString(), second.toString());
});

test("IMAP: moved mail gets its own number, old duplicates are repaired, big fetches stay in order", async () => {
  const db = getDb();
  const { ensureMailbox } = await import("../src/lib/mail/imap-store");
  const { archiveAllFromSender } = await import("../src/lib/mail/subscriptions");
  const { id: user } = db.prepare("SELECT id FROM users WHERE email = 'ann@example.com'").get() as { id: string };
  const add = (id: string, folder: string, uid: number, from = "x@example.org") =>
    db
      .prepare(
        `INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, subject, snippet, text_body, html_body, imap_uid)
         VALUES (?, ?, ?, ?, ?, '', '[]', ?, '', ?, '', ?)`
      )
      .run(id, user, id, folder, from, `s-${id}`, `body ${id}`, uid);
  const uidOf = (id: string) => (db.prepare("SELECT imap_uid FROM messages WHERE id = ?").get(id) as { imap_uid: number }).imap_uid;

  // Two emails share number 63, and the folder's counter is behind.
  add("a1", "archive", 3);
  add("a2", "archive", 63);
  add("a3", "archive", 63);
  // Archiving in webmail must not carry the inbox number over.
  add("m1", "inbox", 903, "news@example.org");
  assert.equal(archiveAllFromSender(db, user, "news@example.org"), 1);
  assert.equal(uidOf("m1"), 0);

  for (let i = 0; i < 30; i += 1) add(`t${i}`, "trash", i + 1);

  const server = createImapServer({ secure: false, tls: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const out = await imapCommands((server.address() as net.AddressInfo).port, [
      'LOGIN "ann@example.com" "SecretPass123!"',
      "SELECT Archive",
      "SELECT Trash",
      "FETCH 1:* (RFC822.SIZE BODY.PEEK[1])",
    ]);
    const got = [...out.matchAll(/\r\nbody t(\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(got, Array.from({ length: 30 }, (_, i) => i));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const uids = ["a1", "a2", "a3", "m1"].map(uidOf);
  assert.equal(new Set(uids).size, 4);
  assert.equal(uids[0], 3);
  assert.ok(uids.slice(2).every((uid) => uid >= 63) && uids[3] > 63, String(uids));
  assert.ok(ensureMailbox(db, user, "archive").next_uid > Math.max(...uids));
});
