import { isSafePublicUrl } from "../ssrf";
import { cleanExternalSvg, fetchBimiSvg, lookupBimiLogoUrl, organisationalDomain } from "./bimi";
import { bundledLogoSvg } from "./brand-logos";
import { isIconSharpEnough } from "./icon-size";
import { iconLinksFromHtml, logoSiteFor, MAX_PAGE_BYTES } from "./site-icon";

export interface SenderLogo {
  body: Uint8Array;
  contentType: string;
}

const MAX_ICON_BYTES = 256 * 1024;
const TIMEOUT_MS = 2500;
const PAGE_TIMEOUT_MS = 4000;

function svgLogo(svg: string): SenderLogo {
  return { body: new TextEncoder().encode(svg), contentType: "image/svg+xml" };
}

/** Follows a few redirects, and only to other public https hosts. */
async function safeFetch(
  url: string,
  signal: AbortSignal,
  maxRedirects: number
): Promise<{ res: Response; url: string } | null> {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!current.startsWith("https://") || !(await isSafePublicUrl(current))) return null;
    const res = await fetch(current, {
      signal,
      headers: { "User-Agent": "ZinqMail-AvatarCache/1.0" },
      redirect: "manual",
    });
    if (res.status < 300 || res.status >= 400) return { res, url: current };
    const loc = res.headers.get("location");
    await res.body?.cancel();
    if (!loc) return null;
    current = new URL(loc, current).toString();
  }
  return null;
}

/** Reads at most `max` bytes, then stops the download. `whole` is false when there was more. */
async function readUpTo(res: Response, max: number): Promise<{ bytes: Uint8Array; whole: boolean }> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader && total <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const whole = total <= max;
  if (!whole) await reader?.cancel();
  return { bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, max)), whole };
}

/** `allowSvg` is for icons a site names itself; they pass the same strict check as BIMI logos. */
async function fetchIcon(url: string, allowSvg = false): Promise<SenderLogo | null> {
  try {
    const got = await safeFetch(url, AbortSignal.timeout(TIMEOUT_MS), 1);
    if (!got || !got.res.ok) return null;
    const contentType = (got.res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const svg = contentType.includes("svg");
    if (!contentType.startsWith("image/") || (svg && !allowSvg)) return null;
    const { bytes, whole } = await readUpTo(got.res, MAX_ICON_BYTES);
    if (!whole || bytes.byteLength === 0) return null;
    if (svg) {
      const clean = cleanExternalSvg(Buffer.from(bytes).toString("utf8"));
      return clean ? svgLogo(clean) : null;
    }
    // A 16/32 px favicon looks blurry as an avatar; initials look cleaner.
    return isIconSharpEnough(bytes) ? { body: bytes, contentType } : null;
  } catch {
    return null;
  }
}

/** Asks for all of them at once and returns the first good one in the given order. */
async function firstIcon(urls: string[], allowSvg = false): Promise<SenderLogo | null> {
  const icons = await Promise.all(urls.map((url) => fetchIcon(url, allowSvg)));
  return icons.find((icon) => icon !== null) ?? null;
}

async function iconFromHomePage(site: string): Promise<SenderLogo | null> {
  const pages = site.startsWith("www.") ? [`https://${site}/`] : [`https://${site}/`, `https://www.${site}/`];
  for (const page of pages) {
    try {
      const got = await safeFetch(page, AbortSignal.timeout(PAGE_TIMEOUT_MS), 3);
      if (!got || !got.res.ok || !(got.res.headers.get("content-type") || "").includes("html")) continue;
      const { bytes } = await readUpTo(got.res, MAX_PAGE_BYTES);
      const icon = await firstIcon(iconLinksFromHtml(Buffer.from(bytes).toString("utf8"), got.url), true);
      if (icon) return icon;
    } catch {
      // Try the next address.
    }
  }
  return null;
}

/**
 * A sender domain's logo: their own BIMI logo (only when their DMARC policy is
 * enforcing), then one we ship, then the icon on their website.
 */
export async function findSenderLogo(domain: string): Promise<SenderLogo | null> {
  const bimiUrl = await lookupBimiLogoUrl(domain);
  const bimi = bimiUrl ? await fetchBimiSvg(bimiUrl) : null;
  if (bimi) return svgLogo(bimi);

  const root = organisationalDomain(domain);
  const site = logoSiteFor(root);
  const bundled = bundledLogoSvg(site);
  if (bundled) return svgLogo(bundled);

  const hosts = [...new Set([domain, site])];
  const wellKnown = await firstIcon(
    hosts.flatMap((host) => [
      `https://${host}/apple-touch-icon.png`,
      `https://${host}/apple-touch-icon-precomposed.png`,
      `https://${host}/favicon.ico`,
    ])
  );
  return wellKnown ?? iconFromHomePage(site);
}
