import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { QUARANTINE_REASONS, quarantineReasons } from "../src/lib/mail/quarantine-reasons";
import { decideFromRspamd } from "../src/lib/mail/spam";

const spam = (reason: string) => quarantineReasons({ kind: "spam", reason });

test("a forged sender on spam lists gets both reasons", () => {
  const verdict = decideFromRspamd({
    score: 17,
    action: "reject",
    required_score: 15,
    symbols: {
      RBL_SPAMHAUS_XBL: { score: 4 },
      DMARC_POLICY_REJECT: { score: 2 },
      R_SPF_FAIL: { score: 1 },
      MIME_HTML_ONLY: { score: 0.2 },
    },
  });
  assert.deepEqual(spam(verdict!.reasons.join(", ")), ["unverifiedSender", "reportedServer"]);
});

test("a reported website comes first, whoever listed it", () => {
  assert.deepEqual(spam("rspamd:reject, DBL_PHISH(7.50), HFILTER_HOSTNAME_UNKNOWN(2.50)"), ["reportedLink"]);
  assert.deepEqual(spam("rspamd:reject, R_DKIM_REJECT(1.00), phishing-link:bad.example"), ["reportedLink", "unverifiedSender"]);
});

test("weak rules and brand new websites are not given as the reason", () => {
  assert.deepEqual(spam("rspamd:reject, DMARC_POLICY_SOFTFAIL(0.10), SEM_URIBL_FRESH15(3.00)"), ["likelySpam"]);
});

test("viruses, files, brands, built-in rules and unknown reasons", () => {
  assert.deepEqual(quarantineReasons({ kind: "virus", reason: "Win.Test.EICAR_HDB-1" }), ["virus"]);
  assert.deepEqual(spam("DMARC failed, Dangerous attachment (a, b.exe)"), ["riskyFile", "unverifiedSender"]);
  assert.deepEqual(spam("platform-abuse:fake-meta-partner"), ["fakeBrand"]);
  assert.deepEqual(spam("Flagged as high-confidence spam"), ["likelySpam"]);
  assert.deepEqual(spam(""), ["likelySpam"]);
});

test("every reason has its text in every language", () => {
  for (const file of fs.readdirSync("messages").filter((f) => /^[a-z]+\.json$/.test(f))) {
    const texts = JSON.parse(fs.readFileSync(`messages/${file}`, "utf8")).quarantine || {};
    for (const code of QUARANTINE_REASONS) assert.ok(texts[code], `${file}: ${code}`);
  }
});
