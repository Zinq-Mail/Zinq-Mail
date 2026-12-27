import type { DatabaseSync } from "node:sqlite";
import { arc, dkimVerify, dmarc } from "mailauth";
import { getBlobStorage, type BlobStorage } from "../storage/blob";

type Resolver = NonNullable<Parameters<typeof dkimVerify>[1]>["resolver"];

/** "retry" means the sender's DNS didn't answer, so nothing is known yet. */
export type StoredVerdict = "pass" | "none" | "retry";

/**
 * Whether a stored email really came from the domain in its From line, worked
 * out after delivery. Used for imported mail, which never went through our own
 * checks on arrival.
 *
 * First the sender's own DKIM signature, checked against the key in their DNS.
 * Many senders replace that key every few months, so older mail can fail. Then
 * the old provider's ARC seal counts: a signed note of what they found on
 * arrival. Anyone can make a seal, so only one signed with the key of the
 * mailbox's own domain (`mailboxDomain`) is believed, which is how hosts like
 * Hostinger sign it. The plain Authentication-Results header is ignored, because
 * anyone can write one. SPF can't be checked afterwards, so a miss is "none"
 * (unknown), never "fail".
 *
 * A signature's expiry date is compared with the day the email was sent, not
 * with today: an old signature still proves who wrote it.
 */
export async function verifyStoredMail(
  raw: Buffer,
  sentAt: Date,
  mailboxDomain: string,
  resolver?: Resolver
): Promise<StoredVerdict> {
  const checked = await dkimVerify(raw, {
    // An hour of slack for a sender whose clock runs ahead.
    curTime: new Date(sentAt.getTime() + 60 * 60 * 1000),
    resolver,
  });
  const results = checked.results || [];
  const unanswered = results.some((r) => r.status.result === "temperror");
  // A signature over only part of the body (l=) leaves room for added text.
  const passing = results.filter((r) => r.status.result === "pass" && !r.status.underSized);
  if (passing.length > 0) {
    const verdict = await dmarc({
      headerFrom: checked.headerFrom || "",
      fromFields: checked.fromFields,
      fromSyntax: checked.fromSyntax,
      spfDomains: [],
      dkimDomains: passing.map((r) => ({ id: r.id, domain: r.signingDomain || "", aligned: r.status.aligned })),
      resolver,
    });
    const result = verdict ? verdict.status?.result : "none";
    if (result === "pass") return "pass";
    if (result === "temperror") return "retry";
  }
  if (await sealedAsAuthentic(checked, mailboxDomain.toLowerCase(), resolver)) return "pass";
  return unanswered ? "retry" : "none";
}

/** An intact seal by the mailbox's own domain says this From domain passed DMARC on arrival. */
async function sealedAsAuthentic(
  checked: Awaited<ReturnType<typeof dkimVerify>>,
  mailboxDomain: string,
  resolver?: Resolver
): Promise<boolean> {
  const from = [checked.headerFrom || []].flat();
  if (!checked.arc || checked.fromFields !== 1 || from.length !== 1) return false;
  const fromDomain = from[0].slice(from[0].lastIndexOf("@") + 1).toLowerCase();

  const sealed = await arc(checked.arc, { resolver });
  if (sealed.status.result !== "pass" || !sealed.signature) return false;
  const newest = sealed.chain?.at(-1);
  const sealer = String(newest?.["arc-seal"]?.parsed?.d?.value || "").toLowerCase();
  if (!sealer || sealer !== mailboxDomain || sealed.signature.signingDomain?.toLowerCase() !== sealer) return false;

  const found = sealed.authenticationResults?.dmarc;
  const provenDomain = typeof found?.header?.from === "string" ? found.header.from.toLowerCase() : "";
  // Providers name either the exact domain or the company domain above it.
  return (
    found?.result === "pass" &&
    provenDomain.includes(".") &&
    (fromDomain === provenDomain || fromDomain.endsWith(`.${provenDomain}`))
  );
}

const MAX_TRIES = 3;
const PARALLEL = 6;

/**
 * Checks stored mail that has no verdict yet, newest first, and marks what is
 * proven, so imported mail gets sender logos like mail we received ourselves.
 * Runs in the worker to keep imports and the website fast. Stops starting new
 * checks after `budgetMs`; the next round goes on from there.
 */
export async function verifyPendingStoredMail(
  db: DatabaseSync,
  opts: { limit?: number; budgetMs?: number; blob?: Pick<BlobStorage, "get">; resolver?: Resolver } = {}
): Promise<{ checked: number; passed: number }> {
  const rows = db
    .prepare(
      `SELECT id, raw_storage_key, created_at, (SELECT email FROM users WHERE users.id = messages.user_id) AS mailbox
       FROM messages
       WHERE auth_rechecks < 3 AND auth_spf = 'none' AND auth_dkim = 'none' AND auth_dmarc = 'none'
         AND raw_storage_key <> '' AND raw_storage_key NOT LIKE '%.zk' AND folder NOT IN ('sent', 'drafts')
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(opts.limit ?? 60) as Array<{ id: string; raw_storage_key: string; created_at: string; mailbox: string | null }>;
  if (rows.length === 0) return { checked: 0, passed: 0 };

  const blob = opts.blob ?? getBlobStorage();
  const stopAt = Date.now() + (opts.budgetMs ?? 8000);
  const markPassed = db.prepare(
    `UPDATE messages SET auth_dkim = 'pass', auth_dmarc = 'pass', auth_rechecks = ${MAX_TRIES}
     WHERE id = ? AND auth_dmarc = 'none'`
  );
  const markTried = db.prepare("UPDATE messages SET auth_rechecks = auth_rechecks + ? WHERE id = ?");
  let next = 0;
  let checked = 0;
  let passed = 0;

  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (next < rows.length && Date.now() < stopAt) {
        const row = rows[next++];
        let verdict: StoredVerdict = "retry";
        try {
          const raw = await blob.get(row.raw_storage_key);
          const sentAt = new Date(`${String(row.created_at).slice(0, 19).replace(" ", "T")}Z`);
          const mailboxDomain = String(row.mailbox || "").split("@").pop() || "";
          verdict = raw ? await verifyStoredMail(raw, sentAt, mailboxDomain, opts.resolver) : "none";
        } catch {
          // Storage hiccup or an email too broken to read: tried again, then left alone.
        }
        if (verdict === "pass") {
          markPassed.run(row.id);
          passed++;
        } else {
          markTried.run(verdict === "retry" ? 1 : MAX_TRIES, row.id);
        }
        checked++;
      }
    })
  );
  return { checked, passed };
}
