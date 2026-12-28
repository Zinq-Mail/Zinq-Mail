import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { classifySignature, scanRawMessage, type ClamAvScanResult } from "../src/lib/mail/clamav";
import { decideFromRspamd, platformAbuseReason, rspamdHeaders } from "../src/lib/mail/spam";
import { learnFromMove, learnKindForMove, rspamdControllerUrl } from "../src/lib/mail/spam-learn";
import {
  extractLinks,
  getLinkLists,
  LISTED_LINK_POINTS,
  LISTED_SITE_POINTS,
  matchLinks,
  parseLinkLists,
  refreshLinkLists,
} from "../src/lib/mail/link-lists";
import { isSpamTrap, pruneTrappedMail, saveTrappedMail } from "../src/lib/mail/spam-traps";
import { isFromPlatformSender } from "../src/lib/mail/platform-senders";
import { getBlobStorage } from "../src/lib/storage/blob";
import { assessMessageRisk } from "../src/lib/mail/phishing";

test("ClamAV signatures: malware is refused, spam lists and locked archives are not", () => {
  assert.equal(classifySignature("Win.Test.EICAR_HDB-1"), "malware");
  assert.equal(classifySignature("Sanesecurity.Foxhole.Zip_fs123.UNOFFICIAL"), "malware");
  assert.equal(classifySignature("Sanesecurity.Malware.12345.Zip.UNOFFICIAL"), "malware");
  assert.equal(classifySignature("winnow.malware.dll.123.UNOFFICIAL"), "malware");
  assert.equal(classifySignature("Sanesecurity.Junk.54321.UNOFFICIAL"), "spam");
  assert.equal(classifySignature("Sanesecurity.Scam.4.UNOFFICIAL"), "spam");
  assert.equal(classifySignature("Heuristics.Phishing.Email.SpoofedDomain"), "spam");
  assert.equal(classifySignature("Heuristics.Encrypted.Zip"), "encrypted");
});

test("scanRawMessage delivers spam-pattern and encrypted hits as flags, blocks malware", async () => {
  const scanner = async (b: Buffer): Promise<ClamAvScanResult> => {
    const s = b.toString();
    if (s.includes("JUNK")) return { clean: false, status: "infected", signature: "Sanesecurity.Junk.1.UNOFFICIAL" };
    if (s.includes("LOCKED")) return { clean: false, status: "infected", signature: "Heuristics.Encrypted.Zip" };
    if (s.includes("EICAR")) return { clean: false, status: "infected", signature: "Win.Test.EICAR_HDB-1" };
    return { clean: true, status: "clean" };
  };
  const spam = await scanRawMessage(Buffer.from("JUNK body"), [], scanner);
  assert.equal(spam.clean, true);
  assert.deepEqual(spam.flags?.map((f) => f.category), ["spam"]);

  const locked = await scanRawMessage(Buffer.from("LOCKED"), [{ filename: "invoice.zip", content: Buffer.from("LOCKED") }], scanner);
  assert.equal(locked.clean, true);
  assert.equal(locked.flags?.length, 1, "same signature in message and attachment counted once");
  assert.equal(locked.flags?.[0].category, "encrypted");

  // Spam pattern in the body must not hide real malware in an attachment.
  const mixed = await scanRawMessage(Buffer.from("JUNK"), [{ filename: "a.exe", content: Buffer.from("EICAR") }], scanner);
  assert.equal(mixed.clean, false);
});

test("rspamd: envelope headers and actions", () => {
  assert.deepEqual(rspamdHeaders({ ip: "::ffff:1.2.3.4", helo: "mx.example", mailFrom: "a@example.com", rcptTo: ["b@zinq.test"] }), {
    IP: "1.2.3.4",
    Helo: "mx.example",
    From: "a@example.com",
    Rcpt: "b@zinq.test",
  });
  assert.equal(decideFromRspamd({ score: 2, action: "no action" })?.isSpam, false);
  assert.equal(decideFromRspamd({ score: 7, action: "add header" })?.isSpam, true);
  const rej = decideFromRspamd({ score: 18, action: "reject" });
  assert.equal(rej?.reject, true);
  assert.equal(decideFromRspamd({ action: "no action" }), null);

  const withSyms = decideFromRspamd({
    score: 6.52,
    action: "add header",
    symbols: {
      R_SPF_ALLOW: { score: -0.2 },
      MIME_HTML_ONLY: { score: 0.2 },
      BAYES_SPAM: { score: 3.7 },
      ZERO_INFO: { score: 0 },
    },
  });
  assert.deepEqual(withSyms?.reasons, [
    "rspamd:add header",
    "BAYES_SPAM(3.70)",
    "MIME_HTML_ONLY(0.20)",
  ]);
});

test("learning: which folder moves teach the filter", () => {
  assert.equal(learnKindForMove("inbox", "spam"), "spam");
  assert.equal(learnKindForMove("archive", "spam"), "spam");
  assert.equal(learnKindForMove("spam", "inbox"), "ham");
  assert.equal(learnKindForMove("spam", "trash"), null);
  assert.equal(learnKindForMove("inbox", "archive"), null);
  process.env.ZINQ_RSPAMD_URL = "http://rspamd:11333";
  assert.equal(rspamdControllerUrl(), "http://rspamd:11334");
  delete process.env.ZINQ_RSPAMD_URL;
  assert.equal(rspamdControllerUrl(), "");
});

test("learning: encrypted zero-knowledge copies are never sent to the filter", async () => {
  const storageDir = await mkdtemp(path.join(tmpdir(), "zinq-learn-"));
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response("{}");
  }) as typeof fetch;
  process.env.ZINQ_RSPAMD_URL = "http://rspamd:11333";
  process.env.ZINQ_STORAGE_DIR = storageDir;
  try {
    await getBlobStorage().put("raw/learn-a.eml", Buffer.from("Subject: a\r\n\r\nhi"), "message/rfc822");
    await getBlobStorage().put("raw/learn-a.eml.zk", Buffer.from("sealed"), "application/pgp-encrypted");
    learnFromMove("raw/learn-a.eml.zk", "spam", "inbox");
    learnFromMove("raw/learn-a.eml", "spam", "inbox");
    for (let i = 0; i < 50 && calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(calls, ["http://rspamd:11334/learnham"]);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.ZINQ_RSPAMD_URL;
    delete process.env.ZINQ_STORAGE_DIR;
    await rm(storageDir, { recursive: true, force: true });
  }
});

test("password-protected attachment shows a warning", () => {
  const r = assessMessageRisk({
    fromEmail: "a@partner.example",
    fromName: "A",
    authSpf: "pass",
    authDkim: "pass",
    authDmarc: "pass",
    folder: "inbox",
    ownDomains: ["zinq.test"],
    spamReasons: ["rspamd:no action", "encrypted-attachment:invoice.zip"],
  });
  assert.equal(r.level, "caution");
  assert.match(r.reasons[0], /invoice\.zip is password-protected/);
});

test("scams sent through Apple TestFlight and Facebook Business are caught, real ones pass", () => {
  const ok = { dkim: "pass", dmarc: "pass" } as const;
  const flight = (subject: string, auth: { dkim: "pass" | "none"; dmarc: "pass" | "none" } = ok) =>
    platformAbuseReason({ fromEmail: "testflight_no_reply@email.apple.com", subject, textBody: "", htmlBody: "", auth });
  for (const s of [
    "Growth Frontier has invited you to test Meta AI Ads.",
    "Ads Business Services Network has invited you to test Meta Ads Intelligence.",
    "AdsGPT AdPerformance OpCo, LLC has invited you to test OpenAI AdsGPT Manager.",
    "GPTAds Advertising Platform OpCo, LLC has invited you to test OpenAI OpenAds Optimizer.",
  ]) assert.equal(flight(s), "platform-abuse:fake-ads-app-invite", s);
  for (const s of [
    "Acme Studio has invited you to test Acme Notes.",
    "Acme Studio has invited you to test Ad Blocker Pro.",
    "Acme Studio has invited you to test Meta Quest Companion.",
    "OpenAI OpCo, LLC has invited you to test ChatGPT Ads.",
    "Meta Platforms, Inc. has invited you to test Meta Ads Manager.",
    "Acme Notes 1.2 for iOS is now available to test.",
  ]) assert.equal(flight(s), null, s);
  assert.equal(flight("Growth Frontier has invited you to test Meta AI Ads.", { dkim: "none", dmarc: "none" }), null);

  const partner = (name: string) =>
    platformAbuseReason({
      fromEmail: "noreply@business.facebook.com",
      subject: "You've received a Business Manager partner request",
      textBody: `Meta\nHi,\n\n${name} is not part of or affiliated with Meta. Only approve requests and invitations from people and businesses you know and trust. Meta will never ask for passwords.`,
      htmlBody: "",
      auth: ok,
    });
  assert.equal(partner("Agency Partner Program is Meta's partner network, any other Program"), "platform-abuse:fake-meta-partner");
  assert.equal(partner("Meta Affiliate Partner Program for Ad Credit Rewards, any other Program"), "platform-abuse:fake-meta-partner");
  assert.equal(partner("Bright Side Agency"), null);
});

test("Spam button never teaches the filter mail from shared platform senders", () => {
  const raw = (from: string) => Buffer.from(`Subject: Hi\r\nFrom: ${from}\r\nTo: a@example.com\r\n\r\nFrom: testflight_no_reply@email.apple.com`);
  assert.equal(isFromPlatformSender(raw('"Growth Frontier via TestFlight"\r\n <testflight_no_reply@email.apple.com>')), true);
  assert.equal(isFromPlatformSender(raw("noreply@business.facebook.com")), true);
  assert.equal(isFromPlatformSender(raw("Apple <no_reply@email.apple.com>")), false);
});

const lists = parseLinkLists(
  "bad-bank.example\nWWW.Fake-Login.example\ntelegra.ph\nsites.google.com\n",
  "https://telegra.ph/ABJ-08-10\nhttp://hacked.example/wp/login.php?id=7\nhttp://lone.example/\nnot a link\n"
);

test("phishing lists: listed pages and sites match, shared services and other pages do not", () => {
  assert.deepEqual(matchLinks(["https://bad-bank.example/verify"], lists), { kind: "site", host: "bad-bank.example" });
  assert.deepEqual(matchLinks(["http://fake-login.example"], lists), { kind: "site", host: "fake-login.example" });
  assert.deepEqual(matchLinks(["https://lone.example/anything"], lists), { kind: "site", host: "lone.example" });
  assert.deepEqual(matchLinks(["https://telegra.ph/ABJ-08-10/?email=me#top"], lists), { kind: "link", host: "telegra.ph" });
  assert.deepEqual(matchLinks(["http://www.hacked.example/wp/login.php?id=7"], lists), { kind: "link", host: "hacked.example" });
  for (const ok of [
    "https://telegra.ph/My-holiday",
    "https://sites.google.com/view/team",
    "http://hacked.example/",
    "http://hacked.example/wp/login.php?id=8",
    "https://notbad-bank.example/",
    "https://bad-bank.example.org/",
    "mailto:me@bad-bank.example",
    "https://",
  ]) {
    assert.equal(matchLinks([ok], lists), null, ok);
  }
});

test("phishing lists: links are read from HTML and text", () => {
  assert.deepEqual(
    extractLinks(
      "See https://a.example/x. Or (https://b.example/y)",
      '<a class="b" href="https://c.example/?a=1&amp;b=2">x</a><img src="https://img.example/1.png"><a href=\'mailto:a@b.c\'>m</a><form action=https://d.example/post>'
    ).sort(),
    ["https://a.example/x", "https://b.example/y", "https://c.example/?a=1&b=2", "https://d.example/post"]
  );
});

test("phishing lists: a match alone never reaches the Spam limit", () => {
  assert.ok(LISTED_LINK_POINTS < 6 && LISTED_SITE_POINTS < LISTED_LINK_POINTS);
  const base = { fromEmail: "a@shop.example", fromName: "Shop", authDkim: "pass", ownDomains: [] };
  const link = assessMessageRisk({ ...base, spamReasons: ["rspamd:no action", "phishing-link:telegra.ph"] });
  assert.equal(link.level, "danger");
  assert.match(link.reasons[0], /telegra\.ph/);
  assert.equal(assessMessageRisk({ ...base, spamReasons: ["phishing-site:bad-bank.example"] }).level, "none");
  assert.equal(assessMessageRisk({ ...base, spamReasons: ["rspamd:no action"] }).level, "none");
});

test("phishing lists: a bad download keeps the last good copy", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "zinq-lists-"));
  process.env.ZINQ_LINK_LISTS_DIR = dir;
  process.env.ZINQ_LINK_LISTS = "on";
  const warn = console.warn;
  console.warn = () => {};
  const hour = 60 * 60 * 1000;
  const start = Date.now();
  const domains = Array.from({ length: 60_000 }, (_, i) => `d${i}.example`).join("\n");
  const links = Array.from({ length: 6_000 }, (_, i) => `http://l${i}.example/p`).join("\n");
  const sent: Array<string | null> = [];
  const answer = (make: (url: string) => Response) =>
    (async (url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("if-none-match"));
      return make(String(url));
    }) as unknown as typeof fetch;
  const good = answer((url) => new Response(url.includes("domains") ? domains : links, { headers: { etag: '"v1"' } }));
  try {
    assert.equal(await getLinkLists(start), null);
    assert.equal(await refreshLinkLists({ fetchImpl: good, now: start }), "updated");
    assert.equal(await refreshLinkLists({ fetchImpl: good, now: start + hour }), "skipped");
    assert.equal(sent.length, 2);
    assert.equal((await getLinkLists(start + 2 * hour))?.sites.has("d5.example"), true);

    const bad = [
      answer(() => new Response("<html>Too many requests</html>")),
      answer(() => new Response("only.example\n")),
      answer(() => new Response("", { status: 429 })),
      answer(() => new Response(null, { status: 304 })),
      answer(() => {
        throw new Error("no network");
      }),
    ];
    let at = start;
    for (const fetchImpl of bad) {
      at += 7 * hour;
      assert.equal(await refreshLinkLists({ fetchImpl, now: at }), "unchanged");
      assert.equal((await getLinkLists(at))?.sites.size, 60_000);
    }
    assert.equal(sent.at(-1), '"v1"');

    process.env.ZINQ_LINK_LISTS = "off";
    assert.equal(await getLinkLists(at + hour), null);
    assert.equal(await refreshLinkLists({ fetchImpl: good, now: at + 9 * hour }), "skipped");
  } finally {
    console.warn = warn;
    delete process.env.ZINQ_LINK_LISTS_DIR;
    delete process.env.ZINQ_LINK_LISTS;
    await rm(dir, { recursive: true, force: true });
  }
});

test("spam traps keep one copy per message for 30 days", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "zinq-traps-"));
  process.env.ZINQ_SPAM_TRAP_DIR = dir;
  process.env.ZINQ_SPAM_TRAPS = "Trap.One@zinq.test, , nonsense";
  const day = 24 * 60 * 60 * 1000;
  try {
    assert.equal(isSpamTrap("trap.one@ZINQ.test"), true);
    assert.equal(isSpamTrap("nonsense"), false);
    assert.equal(isSpamTrap("someone@zinq.test"), false);
    const now = Date.now();
    assert.equal(await saveTrappedMail(Buffer.from("Subject: a\r\n\r\nspam"), now), true);
    assert.equal(await saveTrappedMail(Buffer.from("Subject: a\r\n\r\nspam"), now + 1), false);
    assert.equal(await saveTrappedMail(Buffer.alloc(2 * 1024 * 1024, 65), now), false);
    assert.equal(await pruneTrappedMail(now + 29 * day), 0);
    assert.equal(await pruneTrappedMail(now + 31 * day), 1);
  } finally {
    delete process.env.ZINQ_SPAM_TRAP_DIR;
    delete process.env.ZINQ_SPAM_TRAPS;
    await rm(dir, { recursive: true, force: true });
  }
});
