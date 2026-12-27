/**
 * Finds a sender's logo on their own website: which domain to look at, and
 * which icons that site's home page offers. No network and no server imports
 * here, so the rules can be tested on their own.
 */

/**
 * Domains some services only send mail from, and the service's real site.
 * Add a pair only when the same company owns both and customers can't send from
 * the first one (a help desk's or mail service's shared domain is not a match).
 */
const SENDING_DOMAINS: Record<string, string> = {
  "facebookmail.com": "facebook.com",
  "metamail.com": "meta.com",
  "redditmail.com": "reddit.com",
  "amazonaws.com": "aws.amazon.com",
  "supabase.io": "supabase.com",
  "intercom.io": "intercom.com",
  "docusign.net": "docusign.com",
};

/** The site to take a logo from, given the sender's organisational domain. */
export function logoSiteFor(organisationalDomain: string): string {
  return SENDING_DOMAINS[organisationalDomain] || organisationalDomain;
}

/** Only the start of a page is read; icons are declared in its head. */
export const MAX_PAGE_BYTES = 512 * 1024;
const MAX_LINKS = 6;

function attribute(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/&amp;/g, "&").trim();
}

/**
 * The https icon links in a home page, best first: Apple touch icons (square
 * and meant to fill their space), then larger icons, then SVG, then unsized.
 */
export function iconLinksFromHtml(html: string, pageUrl: string): string[] {
  const found: { url: string; score: number }[] = [];
  let base = pageUrl;
  const baseTag = /<base\b[^<>]{0,2000}>/i.exec(html);
  if (baseTag) {
    try {
      base = new URL(attribute(baseTag[0], "href"), pageUrl).toString();
    } catch {
      // A broken <base> is ignored, as browsers do.
    }
  }
  for (const [tag] of html.matchAll(/<link\b[^<>]{0,2000}>/gi)) {
    const rel = attribute(tag, "rel").toLowerCase().split(/\s+/);
    const apple = rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed");
    if (!apple && !rel.includes("icon")) continue;
    const href = attribute(tag, "href");
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.protocol !== "https:") continue;
    const size = Math.max(0, ...[...attribute(tag, "sizes").matchAll(/(\d{1,4})x\d{1,4}/gi)].map((m) => Number(m[1])));
    // A declared small size is not worth a download.
    if (size > 0 && size < 64) continue;
    const svg = url.pathname.toLowerCase().endsWith(".svg") || attribute(tag, "type").includes("svg");
    const score = apple ? 10000 + size : size > 0 ? 1000 + size : svg ? 500 : 0;
    found.push({ url: url.toString(), score });
  }
  found.sort((a, b) => b.score - a.score);
  return [...new Set(found.map((f) => f.url))].slice(0, MAX_LINKS);
}
