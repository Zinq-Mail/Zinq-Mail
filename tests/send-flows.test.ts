import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-send-flows-"));
process.env.ZINQ_DB_PATH = path.join(tmpDir, "zinq.db");
process.env.ZINQ_MAIL_DIR = path.join(tmpDir, "mail");
process.env.ZINQ_STORAGE_DIR = path.join(tmpDir, "storage");
process.env.ZINQ_VAPID_PATH = path.join(tmpDir, "vapid.json");
process.env.ZINQ_JWT_SECRET = "test-secret-key-for-send-flows";

/* eslint-disable @typescript-eslint/no-require-imports */
const { getDb } = require("../src/lib/db") as typeof import("../src/lib/db");
const oq = require("../src/lib/mail/outbound-queue") as typeof import("../src/lib/mail/outbound-queue");
const sched = require("../src/lib/mail/scheduler") as typeof import("../src/lib/mail/scheduler");

test("send: Bcc header is removed from a mail app's message", () => {
  const raw = Buffer.from(
    "From: a@x.test\r\nTo: b@y.test\r\nBcc: secret@z.test,\r\n other@z.test\r\nSubject: Hi\r\n\r\nBcc: body stays\r\n"
  );
  const out = oq.stripBccHeader(raw).toString();
  assert.ok(!/^bcc:/im.test(out.split("\r\n\r\n")[0]));
  assert.ok(!out.includes("other@z.test"));
  assert.ok(out.includes("Bcc: body stays"));
});

test("send: outside recipients see every To/Cc person, never Bcc, plus References", async () => {
  process.env.MAILGUN_API_KEY = "key-test";
  const realFetch = globalThis.fetch;
  let mime = "";
  const envelope: string[] = [];
  globalThis.fetch = (async (_url: string, init: { body: FormData }) => {
    for (const v of init.body.getAll("to")) envelope.push(String(v));
    mime = await (init.body.get("message") as Blob).text();
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    await oq.deliverViaTransport({
      fromEmail: "me@zinq.test",
      fromName: "Me",
      recipients: ["out@gmail.test"],
      to: ["out@gmail.test", "colleague@zinq.test"],
      cc: ["boss@zinq.test"],
      bcc: ["hidden@gmail.test"],
      subject: "Plan",
      textBody: "Hello",
      htmlBody: "<p>Hello</p>",
      messageIdHeader: "<m2@zinq.test>",
      inReplyTo: "<m1@zinq.test>",
      attachments: [],
    });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.MAILGUN_API_KEY;
  }
  assert.deepEqual(envelope, ["out@gmail.test"]);
  const head = mime.split("\r\n\r\n")[0];
  assert.match(head, /^To: .*colleague@zinq\.test/m);
  assert.match(head, /^Cc: .*boss@zinq\.test/m);
  assert.match(head, /^References: <m1@zinq\.test>/m);
  assert.ok(!mime.includes("hidden@gmail.test"));
});

test("send: a queued send that fails goes back to Drafts with a notice", async () => {
  const db = getDb();
  const domain = db.prepare("SELECT id, org_id, name FROM domains LIMIT 1").get() as {
    id: string;
    org_id: string;
    name: string;
  };
  const userId = crypto.randomUUID();
  const email = `sam-${userId.slice(0, 8)}@${domain.name}`;
  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, domain_id, org_id, role)
     VALUES (?, ?, 'Sam', 'hash', ?, ?, 'member')`
  ).run(userId, email, domain.id, domain.org_id);
  const s = sched.scheduleOutgoingMessage({
    userId,
    fromEmail: email,
    fromName: "Sam",
    to: ["friend@example.test"],
    cc: [],
    bcc: [],
    subject: "Holiday photos",
    textBody: "See [image: cat.png] attached",
    htmlBody: '<p>See <img data-zinq-img="2" src="data:image/png;base64,iVBORw0KGgo=" alt="cat.png" style="max-width:100%;height:auto" /> attached</p>',
    attachments: [{ filename: "run.exe", contentType: "application/octet-stream", size: 3, contentBase64: "AAAA" }],
    sendAt: new Date(Date.now() - 1000).toISOString(),
    kind: "undo",
  });
  await sched.processDueScheduledMessages(5);
  const draft = db
    .prepare("SELECT id, subject, text_body FROM messages WHERE user_id = ? AND folder = 'drafts'")
    .get(userId) as { id: string; subject: string; text_body: string } | undefined;
  assert.equal(draft?.subject, "Holiday photos");
  assert.equal(draft?.text_body, "See ![cat.png](zinq-img:2) attached", "the picture is back in its place");
  const files = db.prepare("SELECT filename FROM attachments WHERE message_id = ? ORDER BY filename").all(draft!.id) as Array<{ filename: string }>;
  assert.deepEqual(files.map((f) => f.filename), ["run.exe", "zinq-inline-2.png"]);
  const notice = db
    .prepare("SELECT subject FROM messages WHERE user_id = ? AND folder = 'inbox'")
    .get(userId) as { subject: string } | undefined;
  assert.ok(notice, "sender is told in their inbox");
  assert.equal(db.prepare("SELECT 1 FROM scheduled_messages WHERE id = ?").get(s.id), undefined);
});

test("send: an email cut off by a crash goes back to Drafts once and is never sent again by itself", async () => {
  const db = getDb();
  const domain = db.prepare("SELECT id, org_id, name FROM domains LIMIT 1").get() as { id: string; org_id: string; name: string };
  const userId = crypto.randomUUID();
  const email = `cut-${userId.slice(0, 8)}@${domain.name}`;
  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, domain_id, org_id, role) VALUES (?, ?, 'Cut', 'hash', ?, ?, 'member')`
  ).run(userId, email, domain.id, domain.org_id);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const queue = (subject: string, sendAt: string, claimedAt: string) => {
    const { id } = sched.scheduleOutgoingMessage({
      userId, fromEmail: email, fromName: "Cut", to: [email], cc: [], bcc: [],
      subject, textBody: "Hello", htmlBody: "", attachments: [], sendAt, kind: "scheduled",
    });
    db.prepare("UPDATE scheduled_messages SET status = 'sending', claimed_at = ? WHERE id = ?").run(claimedAt, id);
    return id;
  };
  const before = queue("Before it left", ago(45), ago(44));
  const during = queue("While it left", ago(45), ago(44));
  const running = queue("Still going", ago(45), ago(2)); // was late, but started just now
  db.prepare(
    `INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, cc_emails, bcc_emails, subject, snippet, text_body, html_body, is_read, is_starred)
     VALUES (?, ?, 't', 'sent', ?, 'Cut', ?, '[]', '[]', 'While it left', '', 'Hello', '', 1, 0)`
  ).run(crypto.randomUUID(), userId, email, JSON.stringify([email]));

  assert.equal(await sched.processDueScheduledMessages(5), 0, "nothing is sent");
  await sched.processDueScheduledMessages(5);
  const list = (folder: string) =>
    db.prepare("SELECT subject, text_body FROM messages WHERE user_id = ? AND folder = ? ORDER BY subject").all(userId, folder) as Array<{ subject: string; text_body: string }>;
  assert.deepEqual(list("drafts").map((m) => m.subject), ["Before it left", "While it left"]);
  const notices = list("inbox").map((m) => m.text_body);
  assert.equal(notices.length, 2);
  assert.equal(notices.filter((n) => /Check your Sent folder/.test(n)).length, 1, "warned only where it may have gone out");
  const left = (id: string) => db.prepare("SELECT status FROM scheduled_messages WHERE id = ?").get(id) as { status: string } | undefined;
  assert.equal(left(before), undefined);
  assert.equal(left(during), undefined);
  assert.equal(left(running)?.status, "sending", "a send that is still running is left alone");
});

test("send: a reply carries the whole References chain", async () => {
  const db = getDb();
  const { sendEmail } = require("../src/lib/mail/sender") as typeof import("../src/lib/mail/sender");
  const domain = db.prepare("SELECT id, org_id, name FROM domains LIMIT 1").get() as {
    id: string;
    org_id: string;
    name: string;
  };
  const userId = crypto.randomUUID();
  const email = `ref-${userId.slice(0, 8)}@${domain.name}`;
  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, domain_id, org_id, role)
     VALUES (?, ?, 'Ref', 'hash', ?, ?, 'member')`
  ).run(userId, email, domain.id, domain.org_id);
  db.prepare(
    `INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, cc_emails, bcc_emails,
      subject, snippet, text_body, html_body, is_read, is_starred, message_id_header, references_header)
     VALUES (?, ?, 't1', 'inbox', 'x@out.test', 'X', '[]', '[]', '[]', 'Hi', '', '', '', 1, 0, '<b@out.test>', '<a@out.test>')`
  ).run(crypto.randomUUID(), userId);
  const res = await sendEmail({
    senderUserId: userId,
    fromEmail: email,
    fromName: "Ref",
    to: [email],
    subject: "Re: Hi",
    textBody: "Thanks",
    htmlBody: "",
    inReplyTo: "<b@out.test>",
    threadId: "t1",
  });
  const row = db.prepare("SELECT references_header FROM messages WHERE id = ?").get(res.messageId) as {
    references_header: string;
  };
  assert.equal(row.references_header, "<a@out.test> <b@out.test>");
});

test("reply: the quote keeps the original email's links and layout", () => {
  const q = require("../src/lib/mail/quote") as typeof import("../src/lib/mail/quote");
  const html = q.buildReplyHtml({
    fromName: "Ann",
    fromEmail: "ann@out.test",
    subject: "Hi",
    textBody: "See site",
    htmlBody: '<p>See <a href="https://example.com">site</a></p>',
    dateText: "Dec 20",
  });
  assert.match(html, /wrote:/);
  assert.match(html, /<blockquote[^>]*>[\s\S]*href="https:\/\/example\.com"/);
  const body = `Thanks!${q.buildReplyBody({ fromName: "Ann", fromEmail: "ann@out.test", subject: "Hi", textBody: "See site", dateText: "Dec 20" })}`;
  const quoted = body.slice(7);
  const out = q.composeForwardHtml(body, { quotedText: quoted, html });
  assert.ok(out?.startsWith("Thanks!"));
  assert.ok(out?.includes("example.com"));
});

test("compose: pictures in the message become embedded images", async () => {
  const q = require("../src/lib/mail/quote") as typeof import("../src/lib/mail/quote");
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const body = `Look:\n${q.inlineImageToken("cat.png", 1)}\nBye`;
  const html = q.applyInlineImagesHtml(q.composeTextToHtml(body), new Map([[1, { contentType: "image/png", contentBase64: png }]]));
  assert.match(html, /<img data-zinq-img="\d+" src="data:image\/png;base64,/);
  assert.equal(q.inlineImagesAsText(body), "Look:\n[image: cat.png]\nBye");
  assert.ok(!q.applyInlineImagesHtml(q.composeTextToHtml(body), new Map()).includes("zinq-img"));

  process.env.MAILGUN_API_KEY = "key-test";
  const realFetch = globalThis.fetch;
  let mime = "";
  globalThis.fetch = (async (_url: string, init: { body: FormData }) => {
    mime = await (init.body.get("message") as Blob).text();
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    await oq.deliverViaTransport({
      fromEmail: "me@zinq.test",
      fromName: "Me",
      recipients: ["out@gmail.test"],
      to: ["out@gmail.test"],
      cc: [],
      bcc: [],
      subject: "Pic",
      textBody: "Look",
      htmlBody: html,
      messageIdHeader: "<p1@zinq.test>",
      attachments: [],
    });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.MAILGUN_API_KEY;
  }
  assert.ok(!mime.includes("data:image/png"));
  assert.match(mime, /src=(3D)?"cid:/);
  assert.match(mime, /Content-ID: </i);
});

test("send: a mail app's message with two senders is rebuilt, not passed on", () => {
  const { hasSingleSenderIdentity } = require("../src/lib/mail/sender") as typeof import("../src/lib/mail/sender");
  assert.equal(hasSingleSenderIdentity(Buffer.from("From: a@x.test\r\nTo: b@y.test\r\n\r\nhi")), true);
  assert.equal(hasSingleSenderIdentity(Buffer.from("From: a@x.test\r\nFrom: ceo@bank.test\r\n\r\nhi")), false);
  assert.equal(hasSingleSenderIdentity(Buffer.from("From: a@x.test\r\nSender: ceo@bank.test\r\n\r\nhi")), false);
});

test("protected mail: opens only with the password, locks after ten wrong tries", async () => {
  const pm = require("../src/lib/mail/protected-mail") as typeof import("../src/lib/mail/protected-mail");
  const { getBlobStorage } = require("../src/lib/storage/blob") as typeof import("../src/lib/storage/blob");
  const db = getDb();
  const blob = getBlobStorage();
  const made = await pm.createProtectedMessage(db, blob, {
    userId: "u-protect",
    password: "correct horse",
    hint: "our song",
    days: 7,
    content: {
      subject: "Contract",
      fromEmail: "me@zinq.test",
      fromName: "Me",
      text: "Secret terms",
      html: "<p>Secret terms</p>",
      attachments: [{ filename: "c.pdf", contentType: "application/pdf", contentBase64: "JVBERg==" }],
    },
  });
  const stored = await blob.get(`protected/u-protect/${made.id}`);
  assert.ok(stored && !stored.toString("latin1").includes("Secret terms"), "stored encrypted");
  assert.equal(pm.getProtectedInfo(db, made.token)?.hint, "our song");
  const ok = await pm.openProtectedMessage(db, blob, made.token, "correct horse");
  assert.ok(ok.ok && ok.content.text === "Secret terms" && ok.content.attachments.length === 1);
  let last: Awaited<ReturnType<typeof pm.openProtectedMessage>> | undefined;
  for (let i = 0; i < 10; i++) last = await pm.openProtectedMessage(db, blob, made.token, "wrong guess");
  assert.ok(last && !last.ok && last.reason === "locked");
  const lockedRight = await pm.openProtectedMessage(db, blob, made.token, "correct horse");
  assert.ok(!lockedRight.ok && lockedRight.reason === "locked");
  const later = await pm.openProtectedMessage(db, blob, made.token, "correct horse", new Date(Date.now() + 2 * 3600_000));
  assert.ok(later.ok);
  assert.equal(await pm.cleanupProtectedMessages(db, blob, new Date(Date.now() + 8 * 86400_000)), 1);
  assert.equal(pm.getProtectedInfo(db, made.token), null);
});

test("protected mail: people outside Zinq get only the notice, no content or files", async () => {
  process.env.MAILGUN_API_KEY = "key-test";
  const { sendEmail } = require("../src/lib/mail/sender") as typeof import("../src/lib/mail/sender");
  const db = getDb();
  const domain = db.prepare("SELECT id, org_id, name FROM domains LIMIT 1").get() as {
    id: string;
    org_id: string;
    name: string;
  };
  const userId = crypto.randomUUID();
  const email = `pro-${userId.slice(0, 8)}@${domain.name}`;
  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, domain_id, org_id, role)
     VALUES (?, ?, 'Pro', 'hash', ?, ?, 'member')`
  ).run(userId, email, domain.id, domain.org_id);
  const realFetch = globalThis.fetch;
  let mime = "";
  globalThis.fetch = (async (_url: string, init: { body: FormData }) => {
    mime = await (init.body.get("message") as Blob).text();
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    await sendEmail({
      senderUserId: userId,
      fromEmail: email,
      fromName: "Pro",
      to: ["client@outside.test"],
      subject: "Contract",
      textBody: "Secret terms",
      htmlBody: "<p>Secret terms</p>",
      attachments: [{ filename: "c.pdf", contentType: "application/pdf", size: 4, contentBase64: "JVBERg==" }],
      protectedNotice: { text: "Open it here: https://x/s/abc", html: "<p>Open it here</p>" },
    });
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.MAILGUN_API_KEY;
  }
  assert.ok(mime.includes("Open it here"));
  assert.ok(!mime.includes("Secret terms"));
  assert.ok(!mime.includes("c.pdf"));
  const sent = db.prepare("SELECT text_body FROM messages WHERE user_id = ? AND folder = 'sent'").get(userId) as {
    text_body: string;
  };
  assert.equal(sent.text_body.startsWith("Secret terms"), true, "your Sent copy keeps the real email");
});

test("contact groups: one name fills in everyone, only for its owner", () => {
  const cg = require("../src/lib/contact-groups") as typeof import("../src/lib/contact-groups");
  const db = getDb();
  const g = cg.saveContactGroup(db, "owner-1", { name: "Team", emails: ["A@x.test", "b@x.test", "not-an-email", "a@x.test"] });
  assert.deepEqual(g?.emails, ["a@x.test", "b@x.test"]);
  assert.equal(cg.listContactGroups(db, "owner-1", "tea")[0]?.emails.length, 2);
  assert.equal(cg.listContactGroups(db, "someone-else", "tea").length, 0);
  assert.equal(cg.saveContactGroup(db, "someone-else", { id: g!.id, name: "Mine", emails: [] }), null);
  assert.equal(cg.deleteContactGroup(db, "someone-else", g!.id), false);
  assert.equal(cg.deleteContactGroup(db, "owner-1", g!.id), true);
});

test("visual editor: what you see turns back into the same message text", () => {
  const vc = require("../src/lib/mail/visual-compose") as typeof import("../src/lib/mail/visual-compose");
  type N = import("../src/lib/mail/visual-compose").EditorNode;
  const txt = (t: string): N => ({ nodeType: 3, nodeName: "#text", textContent: t, childNodes: [] });
  const el = (name: string, kids: N[], attrs: Record<string, string> = {}): N => ({
    nodeType: 1,
    nodeName: name,
    textContent: null,
    childNodes: kids,
    getAttribute: (a: string) => attrs[a] ?? null,
  });
  const root = el("DIV", [
    txt("Hi "),
    el("B", [txt("Sam")]),
    txt(","),
    el("DIV", [txt("See "), el("A", [txt("the plan")], { href: "https://x.test/p" }), txt(" and "), el("I", [txt("soon")])]),
    el("UL", [el("LI", [txt("one")]), el("LI", [txt("two")])]),
    el("DIV", [el("IMG", [], { "data-zinq-img": "3", alt: "cat.png" })]),
    el("BLOCKQUOTE", [txt("old line")]),
  ]);
  assert.equal(
    vc.editorDomToText(root),
    "Hi **Sam**,\nSee [the plan](https://x.test/p) and _soon_\n• one\n• two\n![cat.png](zinq-img:3)\n> old line"
  );
  const html = vc.textToEditorHtml("Hi **Sam**\n![cat.png](zinq-img:3)", new Map([[3, { contentType: "image/png", contentBase64: "AAAA" }]]));
  assert.match(html, /<strong>Sam<\/strong>/);
  assert.match(html, /data-zinq-img="3"[^>]*src="data:image\/png;base64,AAAA"/);
});

test("draft keeps in-text pictures as zinq-inline files and gets them back", async () => {
  const { inlineImageToken, inlineImagesToDraftFiles, splitDraftFiles } = await import("../src/lib/mail/quote");
  const images = new Map([
    [1, { contentType: "image/png", contentBase64: "iVBORw0KGgo=" }],
    [2, { contentType: "image/jpeg", contentBase64: "/9j/4AAQ" }],
  ]);
  const body = `Hi\n${inlineImageToken("cat.png", 1)}\nbye`;
  const files = inlineImagesToDraftFiles(body, images);
  assert.deepEqual(files.map((f) => f.filename), ["zinq-inline-1.png"]);
  const back = splitDraftFiles([...files, { filename: "report.pdf", contentType: "application/pdf", contentBase64: "JVBE" }]);
  assert.deepEqual(back.files.map((f) => f.filename), ["report.pdf"]);
  assert.equal(back.images.get(1)?.contentBase64, "iVBORw0KGgo=");
});

test("snooze: a due email comes back to the inbox and open inboxes are told", () => {
  const db = getDb();
  const { mailEvents } = require("../src/lib/mail/imap-store") as typeof import("../src/lib/mail/imap-store");
  const user = db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string };
  const add = (until: string) => {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO messages (id, user_id, thread_id, folder, from_email, to_emails, subject, is_read, snoozed_until)
       VALUES (?, ?, 't', 'snoozed', 'a@x.test', '[]', 'Later', 1, ?)`
    ).run(id, user.id, until);
    return id;
  };
  const due = add(new Date(Date.now() - 1000).toISOString());
  const later = add(new Date(Date.now() + 3_600_000).toISOString());
  let told = 0;
  const heard = () => told++;
  mailEvents.on(`mailbox:${user.id}:*`, heard);
  assert.equal(sched.unsnoozeDueMessages(), 1);
  assert.equal(sched.unsnoozeDueMessages(), 0);
  mailEvents.off(`mailbox:${user.id}:*`, heard);
  assert.equal(told, 1);
  const folder = (id: string) => (db.prepare("SELECT folder FROM messages WHERE id = ?").get(id) as { folder: string }).folder;
  assert.equal(folder(due), "inbox");
  assert.equal(folder(later), "snoozed");
});
