import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { privatePageMetadata } from "@/lib/marketing/seo";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("calendar");
  return privatePageMetadata(t("bookingPage"));
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
