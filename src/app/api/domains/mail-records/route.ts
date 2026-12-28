import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser, isAdminRole } from "@/lib/auth";
import { getErrorT } from "@/lib/i18n-errors";
import { buildRecommendedDnsRecords } from "@/lib/mail/dkim";
import { checkDomainMx } from "@/lib/mail/dns-check";
import { summarizeDns, type RecordState } from "@/lib/mail/domain-setup";

/**
 * Where mail for each confirmed domain goes right now, by domain id. Kept apart
 * from the domain list so slow DNS answers never hold up the admin page.
 */
export async function GET() {
  const tErr = await getErrorT();
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: tErr("unauthorized") }, { status: 401 });
  }
  if (!isAdminRole(user.role)) {
    return NextResponse.json({ error: tErr("forbidden") }, { status: 403 });
  }

  const domains = getDb()
    .prepare("SELECT id, name, dkim_selector, dkim_public_key FROM domains WHERE org_id = ? AND verified = 1")
    .all(user.org_id || "org-default") as Array<{
    id: string;
    name: string;
    dkim_selector: string;
    dkim_public_key: string;
  }>;

  const entries = await Promise.all(
    domains.map(async (d): Promise<[string, RecordState]> => {
      const records = buildRecommendedDnsRecords(d.name, d.dkim_selector, d.dkim_public_key);
      const mx = summarizeDns({ mx: await checkDomainMx(d.name) }, records, d.dkim_selector).find((s) => s.id === "mx");
      return [d.id, mx?.state ?? "unknown"];
    })
  );

  return NextResponse.json({ mx: Object.fromEntries(entries) });
}
