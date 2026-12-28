import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { dkimSign, sealMessage } from "mailauth";

import {
  cleanExternalSvg,
  isEnforcingDmarc,
  lookupBimiLogoUrl,
  organisationalDomain,
  parseBimiRecord,
} from "../src/lib/mail/bimi";
import { bundledLogoSvg } from "../src/lib/mail/brand-logos";
import { iconPixelSize, isIconSharpEnough } from "../src/lib/mail/icon-size";
import { iconLinksFromHtml, logoSiteFor } from "../src/lib/mail/site-icon";
import { verifyStoredMail } from "../src/lib/mail/stored-auth";
import { dedupeThreadMessages } from "../src/lib/mail/thread-dedupe";

test("BIMI record: reads the https logo URL only", () => {
  assert.equal(
    parseBimiRecord("v=BIMI1; l=https://brand.example/logo.svg; a=https://brand.example/vmc.pem"),
    "https://brand.example/logo.svg"
  );
  assert.equal(parseBimiRecord("v=BIMI1; l=http://brand.example/logo.svg"), "");
  assert.equal(parseBimiRecord("v=BIMI1; l="), "");
  assert.equal(parseBimiRecord("v=spf1 l=https://x.example/a.svg"), "");
});

test("DMARC: only quarantine/reject at 100% counts as enforcing", () => {
  assert.equal(isEnforcingDmarc("v=DMARC1; p=reject"), true);
  assert.equal(isEnforcingDmarc("v=DMARC1; p=quarantine; pct=100"), true);
  assert.equal(isEnforcingDmarc("v=DMARC1; p=quarantine; pct=50"), false);
  assert.equal(isEnforcingDmarc("v=DMARC1; p=none"), false);
  assert.equal(isEnforcingDmarc("v=DMARC1; p=reject; sp=none", true), false);
  assert.equal(isEnforcingDmarc("v=DMARC1; p=reject", true), true);
  assert.equal(isEnforcingDmarc("p=reject"), false);
});

test("organisational domain uses the public suffix list", () => {
  assert.equal(organisationalDomain("mail.shop.co.uk"), "shop.co.uk");
  assert.equal(organisationalDomain("news.brand.com"), "brand.com");
});

test("external SVG: plain logos pass, anything active is refused", () => {
  const good =
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 10 10"><title>Brand</title><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="10" height="10"/><use href="#g"/></svg>';
  assert.equal(cleanExternalSvg(good), good);
  const bad = [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"></svg>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<svg><image href="https://tracker.example/p.png"/></svg>',
    '<svg><use xlink:href="https://evil.example/x.svg#a"/></svg>',
    '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
    '<svg><style>@import url(https://evil.example/a.css);</style></svg>',
    '<svg><rect style="fill:url(https://evil.example/x)"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>',
    '<html><svg/></html>',
    "<svg>" + "a".repeat(40 * 1024) + "</svg>",
  ];
  for (const svg of bad) assert.equal(cleanExternalSvg(svg), null, svg.slice(0, 60));
});

test("BIMI lookup needs an enforcing DMARC policy, falls back to the parent domain", async () => {
  const zone: Record<string, string[]> = {
    "_dmarc.strict.example": ["v=DMARC1; p=reject"],
    "default._bimi.strict.example": ["v=BIMI1; l=https://strict.example/logo.svg"],
    "_dmarc.loose.example": ["v=DMARC1; p=none"],
    "default._bimi.loose.example": ["v=BIMI1; l=https://loose.example/logo.svg"],
    "_dmarc.parent.example": ["v=DMARC1; p=quarantine; sp=reject"],
    "default._bimi.parent.example": ["v=BIMI1; l=https://parent.example/logo.svg"],
  };
  const original = dns.promises.resolveTxt;
  (dns.promises as { resolveTxt: unknown }).resolveTxt = async (name: string) => {
    if (zone[name]) return zone[name].map((r) => [r]);
    throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  };
  try {
    assert.equal(await lookupBimiLogoUrl("strict.example"), "https://strict.example/logo.svg");
    assert.equal(await lookupBimiLogoUrl("loose.example"), "");
    assert.equal(await lookupBimiLogoUrl("news.parent.example"), "https://parent.example/logo.svg");
    assert.equal(await lookupBimiLogoUrl("nothing.example"), "");
  } finally {
    (dns.promises as { resolveTxt: unknown }).resolveTxt = original;
  }
});

test("icon size: tiny favicons are skipped, big icons kept", () => {
  const png = (w: number, h: number) => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(b.buffer);
    dv.setUint32(16, w);
    dv.setUint32(20, h);
    return b;
  };
  assert.deepEqual(iconPixelSize(png(180, 180)), { width: 180, height: 180 });
  assert.equal(isIconSharpEnough(png(180, 180)), true);
  assert.equal(isIconSharpEnough(png(32, 32)), false);
  // ICO with 16 and 32 px entries only
  const ico = new Uint8Array(6 + 32);
  ico.set([0, 0, 1, 0, 2, 0], 0);
  ico[6] = 16; ico[7] = 16; ico[22] = 32; ico[23] = 32;
  assert.equal(isIconSharpEnough(ico), false);
  ico[22] = 0; ico[23] = 0; // 0 means 256
  assert.equal(isIconSharpEnough(ico), true);
  assert.equal(isIconSharpEnough(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), false);
});

test("thread: the same email saved twice shows once", () => {
  const thread = [
    { id: "a", message_id_header: "<1@x>", created_at: "2026-12-07 04:36:00", from_email: "p@x", text_body: "Hi" },
    { id: "b", message_id_header: "<2@y>", created_at: "2026-12-07 13:39:00", from_email: "me@y", text_body: "Thanks" },
    { id: "c", message_id_header: "<2@Y>", created_at: "2026-12-07 13:39:01", from_email: "me@y", text_body: "Thanks" },
    { id: "d", message_id_header: "", created_at: "2026-12-07 14:00:10", from_email: "me@y", text_body: "Again" },
    { id: "e", message_id_header: "", created_at: "2026-12-07 14:00:40", from_email: "me@y", text_body: "Again" },
    { id: "f", message_id_header: "", created_at: "2026-12-07 15:00:00", from_email: "me@y", text_body: "Different" },
  ];
  assert.deepEqual(dedupeThreadMessages(thread).map((m) => m.id), ["a", "b", "d", "f"]);
  // The copy the person opened is the one kept.
  assert.deepEqual(dedupeThreadMessages(thread, "c").map((m) => m.id), ["a", "c", "d", "f"]);
});

test("home page icons: touch icons first, then large ones; tiny and non-https ones are skipped", () => {
  const html = `<head>
    <link rel="stylesheet" href="/a.css">
    <link rel="shortcut icon" href="/plain.ico">
    <link rel="icon" sizes="16x16" href="/16.png">
    <link rel=icon sizes=192x192 href=/192.png>
    <link rel="icon" type="image/svg+xml" href="/logo.svg">
    <link href='//cdn.brand.example/touch.png?a=1&amp;b=2' rel='apple-touch-icon' sizes='180x180'>
    <link rel="icon" href="http://brand.example/insecure.png">
    <link rel="icon" href="data:image/png;base64,AAAA">
    <link rel="mask-icon" href="/mask.svg">
  </head>`;
  assert.deepEqual(iconLinksFromHtml(html, "https://www.brand.example/en/"), [
    "https://cdn.brand.example/touch.png?a=1&b=2",
    "https://www.brand.example/192.png",
    "https://www.brand.example/logo.svg",
    "https://www.brand.example/plain.ico",
  ]);
  assert.deepEqual(iconLinksFromHtml("<html></html>", "https://brand.example/"), []);
  // A hostile page must not tie up the server.
  const started = Date.now();
  iconLinksFromHtml("<link ".repeat(80_000), "https://brand.example/");
  assert.ok(Date.now() - started < 2000);
});

test("bundled logos are safe SVGs, and only for the exact company domain", () => {
  for (const domain of ["github.com", "google.com", "etsy.com", "medium.com", "npmjs.com", "stackoverflow.email"]) {
    const svg = bundledLogoSvg(domain);
    assert.ok(svg && cleanExternalSvg(svg) === svg, domain);
  }
  for (const domain of ["github.io", "g00gle.com", "etsy.com.example", "constructor", ""]) {
    assert.equal(bundledLogoSvg(domain), null, domain);
  }
  assert.equal(logoSiteFor("facebookmail.com"), "facebook.com");
  assert.equal(logoSiteFor("brand.example"), "brand.example");
});

const seal = generateKeyPairSync("rsa", { modulusLength: 2048 });
const DNS_KEY = `v=DKIM1; k=rsa; p=${seal.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`;
const PRIVATE_KEY = seal.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SENT = new Date("2026-10-23T10:00:00Z");

/** DNS with a DMARC record for brand.example and signing keys for the names given. */
const dnsWith = (...keys: string[]) =>
  (async (name: string, type: string) => {
    if (type === "TXT" && name === "_dmarc.brand.example") return [["v=DMARC1; p=reject"]];
    if (type === "TXT" && keys.includes(name)) return [[DNS_KEY]];
    throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  }) as never;

const email = (from: string, extra = "") =>
  Buffer.from(
    `${extra}From: Brand <${from}>\r\nTo: me@example.com\r\nSubject: Hello\r\nDate: ${SENT.toUTCString()}\r\nMessage-ID: <1@brand.example>\r\n\r\nHi there\r\n`
  );

async function signed(raw: Buffer, domain: string, expires?: Date): Promise<Buffer> {
  const { signatures } = await dkimSign(raw, {
    signTime: SENT,
    ...(expires ? { expires } : {}),
    signatureData: [{ signingDomain: domain, selector: "s1", privateKey: PRIVATE_KEY }],
  });
  return Buffer.concat([Buffer.from(signatures), raw]);
}

async function sealedBy(raw: Buffer, sealer: string, found: string): Promise<Buffer> {
  const headers = await sealMessage(raw, {
    signingDomain: sealer,
    selector: "arc",
    privateKey: PRIVATE_KEY,
    authResults: `mx.${sealer}; ${found}`,
    cv: "none",
  });
  return Buffer.concat([Buffer.from(headers), raw]);
}

test("imported mail: the sender's own signature proves it, also after it expired", async () => {
  const dns = dnsWith("s1._domainkey.brand.example", "s1._domainkey.other.example");
  const good = await signed(email("news@brand.example"), "brand.example", new Date("2026-10-30T10:00:00Z"));
  assert.equal(await verifyStoredMail(good, SENT, "mybox.example", dns), "pass");
  // Changed after signing, signed by someone else, or not signed at all.
  assert.equal(await verifyStoredMail(Buffer.from(good.toString().replace("Hi there", "Pay here")), SENT, "mybox.example", dns), "none");
  assert.equal(await verifyStoredMail(await signed(email("news@brand.example"), "other.example"), SENT, "mybox.example", dns), "none");
  assert.equal(await verifyStoredMail(email("news@brand.example"), SENT, "mybox.example", dns), "none");
  // A written claim proves nothing.
  const claim = "Authentication-Results: mx.hostinger.io; dkim=pass; dmarc=pass header.from=brand.example\r\n";
  assert.equal(await verifyStoredMail(email("news@brand.example", claim), SENT, "mybox.example", dns), "none");
});

test("imported mail: a seal by the mailbox's own domain counts when the sender changed keys, a stranger's never", async () => {
  const dns = dnsWith("arc._domainkey.mybox.example", "arc._domainkey.evil.example");
  const pass = "dmarc=pass header.from=brand.example";
  const raw = email("news@mail.brand.example");
  assert.equal(await verifyStoredMail(await sealedBy(raw, "mybox.example", pass), SENT, "mybox.example", dns), "pass");
  assert.equal(await verifyStoredMail(await sealedBy(raw, "evil.example", pass), SENT, "mybox.example", dns), "none");
  assert.equal(await verifyStoredMail(await sealedBy(raw, "mybox.example", "dmarc=fail header.from=brand.example"), SENT, "mybox.example", dns), "none");
  assert.equal(await verifyStoredMail(await sealedBy(email("news@notbrand.example"), "mybox.example", pass), SENT, "mybox.example", dns), "none");
  const forged = (await sealedBy(raw, "mybox.example", "dmarc=fail header.from=brand.example")).toString().replace("dmarc=fail", "dmarc=pass");
  assert.equal(await verifyStoredMail(Buffer.from(forged), SENT, "mybox.example", dns), "none");
});

test("imported mail is checked once in the background, received and sent mail is left alone", async () => {
  process.env.ZINQ_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zinq-logos-")), "zinq.db");
  const { getDb } = await import("../src/lib/db");
  const { verifyPendingStoredMail } = await import("../src/lib/mail/stored-auth");
  const db = getDb();
  db.exec("PRAGMA foreign_keys=OFF");
  const add = (id: string, folder: string, key: string, dmarc = "none") =>
    db
      .prepare(
        `INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, subject, snippet, text_body, html_body, message_id_header, raw_storage_key, auth_dmarc, created_at)
         VALUES (?, 'u1', ?, ?, 'news@brand.example', 'Brand', '[]', 's', '', '', '', ?, ?, ?, '2026-10-23 10:00:00')`
      )
      .run(id, id, folder, `<${id}@t>`, key, dmarc);
  add("real", "inbox", "raw/real.eml");
  add("fake", "inbox", "raw/fake.eml");
  add("gone", "inbox", "raw/gone.eml");
  add("sent", "sent", "raw/fake.eml");
  add("failed", "inbox", "raw/real.eml", "fail");
  add("sealed", "inbox", "raw/real.eml.zk");
  const files: Record<string, Buffer> = {
    "raw/real.eml": await signed(email("news@brand.example"), "brand.example"),
    "raw/fake.eml": email("news@brand.example"),
  };
  const opts = { blob: { get: async (key: string) => files[key] ?? null }, resolver: dnsWith("s1._domainkey.brand.example") };
  assert.deepEqual(await verifyPendingStoredMail(db, opts), { checked: 3, passed: 1 });
  assert.deepEqual(await verifyPendingStoredMail(db, opts), { checked: 0, passed: 0 });
  const verdicts = db.prepare("SELECT id, auth_dmarc FROM messages ORDER BY id").all() as Array<{ id: string; auth_dmarc: string }>;
  assert.deepEqual(
    Object.fromEntries(verdicts.map((v) => [v.id, v.auth_dmarc])),
    { failed: "fail", fake: "none", gone: "none", real: "pass", sealed: "none", sent: "none" }
  );
});
