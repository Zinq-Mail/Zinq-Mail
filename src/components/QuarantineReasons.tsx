"use client";

import { useTranslations } from "next-intl";
import { quarantineReasons } from "@/lib/mail/quarantine-reasons";

/** Plain-word reasons a message is held, one per line. */
export function QuarantineReasons({ item }: { item: { kind: string; reason: string } }) {
  const t = useTranslations("quarantine");
  return (
    <>
      {quarantineReasons(item).map((code) => (
        <span key={code} className="block">{t(code)}</span>
      ))}
    </>
  );
}
