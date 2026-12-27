import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { privatePageMetadata } from "@/lib/marketing/seo";

// A secret link from a booking email: keep it out of search results.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return privatePageMetadata(t("yourBookingTitle"));
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
