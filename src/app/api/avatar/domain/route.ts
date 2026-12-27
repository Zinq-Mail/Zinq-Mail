import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getOrgBranding } from "@/lib/branding";
import { findSenderLogo } from "@/lib/mail/sender-logo";

interface CachedIcon {
  body: Uint8Array | null;
  contentType: string;
  expiresAt: number;
}

const ICON_CACHE = new Map<string, CachedIcon>();
const MAX_CACHE_SIZE = 500;
const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 6 * 60 * 60 * 1000;

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function isBlockedDomain(domain: string): boolean {
  if (!DOMAIN_RE.test(domain)) return true;
  if (
    domain.endsWith(".local") ||
    domain.endsWith(".internal") ||
    domain.endsWith(".localhost") ||
    domain.endsWith(".arpa") ||
    domain === "localhost"
  ) {
    return true;
  }
  return false;
}

function setCache(domain: string, entry: CachedIcon) {
  if (ICON_CACHE.size >= MAX_CACHE_SIZE) {
    const oldest = ICON_CACHE.keys().next().value;
    if (oldest) ICON_CACHE.delete(oldest);
  }
  ICON_CACHE.set(domain, entry);
}

const SVG_HEADERS = {
  "Content-Type": "image/svg+xml; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  "X-Content-Type-Options": "nosniff",
};

function logoResponse(body: Uint8Array, contentType: string): NextResponse {
  const headers =
    contentType === "image/svg+xml"
      ? SVG_HEADERS
      : { "Content-Type": contentType, "X-Content-Type-Options": "nosniff" };
  return new NextResponse(Buffer.from(body), {
    status: 200,
    headers: { ...headers, "Cache-Control": "private, max-age=86400" },
  });
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return new NextResponse(null, { status: 401 });
  }

  const rawDomain = (req.nextUrl.searchParams.get("domain") || "")
    .trim()
    .toLowerCase();
  if (!rawDomain || isBlockedDomain(rawDomain)) {
    return new NextResponse(null, { status: 404 });
  }

  // Check local org BIMI SVG first
  const db = getDb();
  const domainRow = db
    .prepare("SELECT org_id FROM domains WHERE lower(name) = ? AND verified = 1")
    .get(rawDomain) as { org_id?: string } | undefined;
  if (domainRow?.org_id) {
    const branding = getOrgBranding(db, domainRow.org_id);
    if (branding.bimiSvg) {
      return new NextResponse(branding.bimiSvg, {
        status: 200,
        headers: { ...SVG_HEADERS, "Cache-Control": "private, max-age=3600" },
      });
    }
  }

  const cached = ICON_CACHE.get(rawDomain);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.body
      ? logoResponse(cached.body, cached.contentType)
      : new NextResponse(null, { status: 404 });
  }

  const logo = await findSenderLogo(rawDomain);
  setCache(rawDomain, {
    body: logo?.body ?? null,
    contentType: logo?.contentType ?? "",
    expiresAt: Date.now() + (logo ? HIT_TTL_MS : MISS_TTL_MS),
  });
  return logo ? logoResponse(logo.body, logo.contentType) : new NextResponse(null, { status: 404 });
}
