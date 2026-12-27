import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { privatePageMetadata } from "@/lib/marketing/seo";
import { requireOrgAdminPage } from "@/lib/page-guards";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("webmail");
  return privatePageMetadata(t("adminConsole"));
}

export const dynamic = "force-dynamic";

export default async function Layout({ children }: { children: React.ReactNode }) {
  await requireOrgAdminPage();
  return children;
}
