/**
 * Why a message is held, in terms its owner can act on. The stored reason is
 * the filter's own wording ("rspamd:reject, DBL_PHISH(7.50)"), so it is read
 * here instead of being shown; mail held before this existed works too.
 * The codes are keys in the "quarantine" part of messages/*.json.
 */
export const QUARANTINE_REASONS = [
  "virus",
  "reportedLink",
  "fakeBrand",
  "misleadingLink",
  "riskyFile",
  "unverifiedSender",
  "reportedServer",
  "knownSpam",
  "lockedFile",
  "likelySpam",
] as const;

export type QuarantineReason = (typeof QUARANTINE_REASONS)[number];

/** A filter rule below this score is a hint, not a reason to hold mail. */
const MIN_RULE_SCORE = 1;
const MAX_REASONS = 2;

const RULES: Array<[RegExp, QuarantineReason]> = [
  // Brand new websites are listed by SEM_URIBL_FRESH15: new, not reported.
  [/^(DBL_|PH_SURBL|MW_SURBL|ABUSE_SURBL|CRACKED_SURBL|RSPAMD_URIBL|RSPAMD_EMAILBL|MSBL_EBL|SEM_URIBL$|URIBL_|PHISHED_|HACKED_WP_PHISHING)/, "reportedLink"],
  [/^PHISHING$/, "misleadingLink"],
  [/^(MIME_BAD_ATTACHMENT|MIME_BAD_EXTENSION|MIME_DOUBLE_BAD_EXTENSION|MIME_EXE_|MIME_OBFUSCATED_ARCHIVE|PDF_SUSPICIOUS)/, "riskyFile"],
  [/^(DMARC_POLICY_|R_SPF_FAIL|R_DKIM_REJECT|AUTH_NA$|VIOLATED_DIRECT_SPF)/, "unverifiedSender"],
  [/^(RBL_|RECEIVED_SPAMHAUS|RECEIVED_BLOCKLISTDE|BSNREP_)/, "reportedServer"],
  [/^(BAYES_SPAM|FUZZY_DENIED|FUZZY_PROB)$/, "knownSpam"],
  [/^MIME_ENCRYPTED_ARCHIVE$/, "lockedFile"],
];

const NOTES: Array<[RegExp, QuarantineReason]> = [
  [/^phishing-(link|site):/, "reportedLink"],
  [/^platform-abuse:/, "fakeBrand"],
  [/^Dangerous attachment/, "riskyFile"],
  [/^(DMARC|SPF|DKIM) failed$/, "unverifiedSender"],
  [/^clamav:/, "knownSpam"],
  [/^encrypted-attachment:/, "lockedFile"],
];

/** The one or two clearest reasons, most serious first. Never empty. */
export function quarantineReasons(item: { kind: string; reason: string }): QuarantineReason[] {
  if (item.kind === "virus") return ["virus"];
  const found = new Set<QuarantineReason>();
  for (const part of item.reason.split(", ")) {
    const rule = /^([A-Z][A-Z0-9_]*)\((\d+(?:\.\d+)?)\)$/.exec(part);
    const hit = rule
      ? Number(rule[2]) >= MIN_RULE_SCORE && RULES.find(([rx]) => rx.test(rule[1]))
      : NOTES.find(([rx]) => rx.test(part));
    if (hit) found.add(hit[1]);
  }
  const reasons = QUARANTINE_REASONS.filter((r) => found.has(r)).slice(0, MAX_REASONS);
  return reasons.length ? reasons : ["likelySpam"];
}
