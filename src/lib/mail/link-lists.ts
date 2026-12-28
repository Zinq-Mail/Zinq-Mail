import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Checks the links in incoming mail against the public Phishing.Database lists
 * (https://github.com/Phishing-Database/Phishing.Database, MIT licence).
 *
 * The worker downloads the lists into data/link-lists and the mail server reads
 * its own copy, so no link or address from anyone's mail leaves the server.
 * A match only adds spam points, fewer for a listed site than for an exact
 * page because the site list has more mistakes in it. The lists contain mistakes, so a match alone
 * never puts a message in Spam.
 */

const BASE_URL = "https://phish.co.za/latest";
const DOMAINS_FILE = "phishing-domains-ACTIVE.txt";
const LINKS_FILE = "phishing-links-ACTIVE.txt";
const STATE_FILE = "state.json";

/** Below the Spam limit (6) on purpose: other signs are needed as well. */
export const LISTED_SITE_POINTS = 2;
export const LISTED_LINK_POINTS = 4;

const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MIN_ENTRIES: Record<string, number> = { [DOMAINS_FILE]: 50_000, [LINKS_FILE]: 5_000 };
const REFRESH_MS = 6 * 60 * 60 * 1000;
const MAX_LINKS_PER_MESSAGE = 300;

/**
 * Real services that appear on the list because someone once abused a page on
 * them. The site itself never counts; a listed page on it still does.
 */
const SHARED_SITES = new Set([
  "123formbuilder.com", "123pan.cn", "4everland.io", "abload.de", "adobe.com", "amazon.ie", "amazonlogistics.eu",
  "amazonaws.com", "angelfire.com", "apkpure.com", "apple.com", "ardupilot.org", "arweave.net", "asurion.com",
  "banrisul.com.br", "bio.link", "biolinky.co", "bit.do", "bit.ly", "blogspot.com", "calendly.com", "canva.com",
  "ccm.net", "come.to", "cutt.us", "docs.google.com", "drive.google.com", "dropbox.com", "dweb.link", "facebook.com",
  "ffm.to", "filesusr.com", "forms.gle", "forms.office.com", "genspark.ai", "geocities.ws", "getpocket.com", "gg.gg",
  "github.com", "github.io", "google.com", "graph.org", "hoo.be", "idola.net.id", "infura-ipfs.io", "instagram.com",
  "iol.ie", "is.gd", "kpfu.ru", "link.space", "linkedin.com", "linklist.bio", "linktr.ee", "lnkd.in", "link.sbstck.com",
  "lynk.id", "mailchi.mp", "mercadolibre.cl", "mercadolibre.com.ar", "mercadolibre.com.uy", "mez.ink", "microsoft.com",
  "miricanvas.com", "msha.ke", "mssg.me", "name.com", "netlify.app", "nflxvideo.net", "nftstorage.link",
  "notion.site", "nxcli.io", "office.com", "opinionstage.com", "outlook.com", "pages.dev", "paypal.com", "plesk.page",
  "rekonise.com", "sites.google.com", "storage.googleapis.com", "t.co", "t.me", "telegra.ph", "tinyurl.com",
  "unbouncepages.com", "unstoppabledomains.com", "vercel.app", "wa.me", "web.app", "weebly.com", "whatsapp.com",
  "wixsite.com", "wordpress.com", "workers.dev", "x.com", "youtube.com", "zinq.im", "zinqmail.app", "zinqmail.com",
]);

export interface LinkLists {
  sites: Set<string>;
  links: Set<string>;
}

export interface LinkListMatch {
  kind: "site" | "link";
  host: string;
}

/** On when the spam filter is set up, unless ZINQ_LINK_LISTS=off. */
export function linkListsEnabled(): boolean {
  const flag = (process.env.ZINQ_LINK_LISTS || "").trim().toLowerCase();
  if (["off", "false", "0"].includes(flag)) return false;
  return Boolean(flag || (process.env.ZINQ_RSPAMD_URL || "").trim());
}

export function linkListsDir(): string {
  return process.env.ZINQ_LINK_LISTS_DIR || path.join(process.cwd(), "data", "link-lists");
}

function bareHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

/** One spelling per address: no scheme, "www.", fragment or closing slash. */
function linkParts(value: string): { host: string; page: string; query: string } | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = bareHost(url.hostname);
    if (!host.includes(".") && !host.includes(":")) return null;
    return { host, page: url.pathname.replace(/\/+$/, ""), query: url.search };
  } catch {
    return null;
  }
}

export function parseLinkLists(domainsText: string, linksText: string): LinkLists {
  const sites = new Set<string>();
  const links = new Set<string>();
  const addSite = (host: string) => {
    if (host.includes(".") && !SHARED_SITES.has(host)) sites.add(host);
  };
  for (const line of domainsText.split("\n")) {
    const host = bareHost(line.trim());
    if (host && !host.startsWith("#")) addSite(host);
  }
  for (const line of linksText.split("\n")) {
    const parts = linkParts(line.trim());
    if (!parts) continue;
    if (!parts.page && !parts.query) addSite(parts.host);
    else links.add(parts.host + parts.page + parts.query);
  }
  return { sites, links };
}

/** Web addresses a reader could open: link targets in the HTML and addresses in the text. */
export function extractLinks(textBody: string, htmlBody: string): string[] {
  const found = new Set<string>();
  for (const [tag] of htmlBody.matchAll(/<(?:a|area|form)\s[^<>]*/gi)) {
    const m = /\s(?:href|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i.exec(tag);
    const value = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim().replace(/&amp;|&#38;|&#x26;/gi, "&");
    if (/^https?:\/\//i.test(value)) found.add(value);
    if (found.size >= MAX_LINKS_PER_MESSAGE) return Array.from(found);
  }
  // Bounded length: a hostile message must not keep the server busy.
  for (const [value] of textBody.matchAll(/https?:\/\/[^\s<>"')\]]{1,2000}/gi)) {
    let end = value.length;
    while (".,;:!?".includes(value[end - 1])) end--;
    found.add(value.slice(0, end));
    if (found.size >= MAX_LINKS_PER_MESSAGE) break;
  }
  return Array.from(found);
}

/** The strongest match among the links, or null. */
export function matchLinks(urls: string[], lists: LinkLists): LinkListMatch | null {
  let site: LinkListMatch | null = null;
  for (const url of urls) {
    const parts = linkParts(url);
    if (!parts) continue;
    if (parts.page || parts.query) {
      const page = parts.host + parts.page;
      // Phishing links often carry the victim's address after "?".
      if (lists.links.has(page + parts.query) || (parts.page && lists.links.has(page))) {
        return { kind: "link", host: parts.host };
      }
    }
    if (!site && lists.sites.has(parts.host)) site = { kind: "site", host: parts.host };
  }
  return site;
}

let cached: { stamp: string; lists: LinkLists } | null = null;
let checkedAt = 0;
let loading: Promise<LinkLists | null> | null = null;

async function loadFromDisk(): Promise<LinkLists | null> {
  const files = [DOMAINS_FILE, LINKS_FILE].map((name) => path.join(linkListsDir(), name));
  try {
    const stats = await Promise.all(files.map((file) => fs.stat(file)));
    const stamp = stats.map((s) => `${s.mtimeMs}:${s.size}`).join("|");
    if (cached?.stamp !== stamp) {
      const [domains, links] = await Promise.all(files.map((file) => fs.readFile(file, "utf8")));
      cached = { stamp, lists: parseLinkLists(domains, links) };
    }
  } catch (err) {
    // Not downloaded yet: mail is checked without the lists.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[Zinq Spam] link lists not readable: ${(err as Error).message}`);
    }
  }
  return cached?.lists ?? null;
}

/** The lists on disk, re-read within a minute of a new download. */
export async function getLinkLists(now = Date.now()): Promise<LinkLists | null> {
  if (!linkListsEnabled()) return null;
  if (checkedAt && now - checkedAt < 60_000 && !loading) return cached?.lists ?? null;
  if (!loading) {
    loading = loadFromDisk().finally(() => {
      checkedAt = now;
      loading = null;
    });
  }
  return loading;
}

interface RefreshState {
  checkedAt?: number;
  etags?: Record<string, string>;
}

function countEntries(text: string): number {
  return text.split("\n").filter((line) => line.trim().includes(".")).length;
}

/**
 * Downloads the lists when the last check is six hours old. A download that
 * looks cut short or wrong is thrown away and the previous copy stays in use.
 */
export async function refreshLinkLists(
  options: { fetchImpl?: typeof fetch; now?: number } = {}
): Promise<"skipped" | "unchanged" | "updated"> {
  if (!linkListsEnabled()) return "skipped";
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const dir = linkListsDir();
  const statePath = path.join(dir, STATE_FILE);
  let state: RefreshState = {};
  try {
    state = JSON.parse(await fs.readFile(statePath, "utf8")) as RefreshState;
  } catch {
    // First run.
  }
  if (state.checkedAt && now - state.checkedAt < REFRESH_MS) return "skipped";

  await fs.mkdir(dir, { recursive: true });
  const etags = { ...state.etags };
  const saveState = () => fs.writeFile(statePath, JSON.stringify({ checkedAt: now, etags }));
  // Saved first, so a failing download is not repeated on every restart.
  await saveState();

  let updated = false;
  for (const name of [DOMAINS_FILE, LINKS_FILE]) {
    const file = path.join(dir, name);
    const previous = await fs.readFile(file, "utf8").catch(() => null);
    try {
      const res = await fetchImpl(`${BASE_URL}/${name}`, {
        headers: previous !== null && etags[name] ? { "If-None-Match": etags[name] } : {},
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status === 304) continue;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get("content-length") || 0) > MAX_FILE_BYTES) throw new Error("file too large");
      const text = await res.text();
      if (text.length > MAX_FILE_BYTES) throw new Error("file too large");
      const entries = countEntries(text);
      const least = Math.max(MIN_ENTRIES[name], previous === null ? 0 : countEntries(previous) / 2);
      if (/^\s*</.test(text) || entries < least) throw new Error(`only ${entries} entries`);
      await fs.writeFile(`${file}.new`, text);
      await fs.rename(`${file}.new`, file);
      const etag = res.headers.get("etag");
      if (etag) etags[name] = etag;
      else delete etags[name];
      updated = true;
    } catch (err) {
      console.warn(`[Zinq Spam] ${name} not updated, keeping the last copy: ${(err as Error).message}`);
    }
  }
  await saveState();
  return updated ? "updated" : "unchanged";
}
