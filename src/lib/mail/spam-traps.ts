import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Spam traps: addresses no person uses, hidden on the website for address
 * harvesters to find. What arrives is kept as examples of current spam and is
 * never delivered to a mailbox.
 *
 * Nothing here teaches the spam filter. Anyone can sign a trap address up for a
 * real newsletter, and the filter's learning is shared by every mailbox, so a
 * person looks through the examples first.
 */

const KEEP_DAYS = 30;
const MAX_FILES = 1000;
const MAX_BYTES = 1024 * 1024;

/** Addresses from ZINQ_SPAM_TRAPS, separated by commas. */
export function spamTrapAddresses(): string[] {
  return (process.env.ZINQ_SPAM_TRAPS || "")
    .split(",")
    .map((address) => address.trim().toLowerCase())
    .filter((address) => /^[^@\s]+@[^@\s]+$/.test(address));
}

export function isSpamTrap(address: string): boolean {
  return spamTrapAddresses().includes(address.trim().toLowerCase());
}

export function spamTrapDir(): string {
  return process.env.ZINQ_SPAM_TRAP_DIR || path.join(process.cwd(), "data", "spam-traps");
}

async function trapFiles(dir: string): Promise<string[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.filter((name) => /^\d+-[a-f0-9]+\.eml$/.test(name));
}

/** Keeps one copy per message. Returns false when it was not kept. */
export async function saveTrappedMail(raw: Buffer, now = Date.now()): Promise<boolean> {
  if (!raw.length || raw.length > MAX_BYTES) return false;
  const dir = spamTrapDir();
  await fs.mkdir(dir, { recursive: true });
  const files = await trapFiles(dir);
  if (files.length >= MAX_FILES) return false;
  const id = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24);
  if (files.some((name) => name.endsWith(`-${id}.eml`))) return false;
  await fs.writeFile(path.join(dir, `${now}-${id}.eml`), raw, { mode: 0o600 });
  return true;
}

/** Deletes examples older than 30 days. */
export async function pruneTrappedMail(now = Date.now()): Promise<number> {
  const dir = spamTrapDir();
  let deleted = 0;
  for (const name of await trapFiles(dir)) {
    if (now - Number(name.split("-")[0]) <= KEEP_DAYS * 24 * 60 * 60 * 1000) continue;
    await fs.rm(path.join(dir, name), { force: true });
    deleted++;
  }
  return deleted;
}
