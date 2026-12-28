"use client";

import React from "react";
import { useLocale, useTranslations } from "next-intl";
import { showDay } from "@/lib/date-display";

/** Next to an add-on's name once it is cancelled but still paid for. */
export function CancelledPill() {
  const t = useTranslations("billing");
  return (
    <span className="rounded-full bg-[var(--env-row-hover)] px-2.5 py-0.5 text-xs font-semibold text-[var(--env-text)]">
      {t("stateCanceled")}
    </span>
  );
}

/** Says that a cancelled add-on costs nothing more, and until when it stays. */
export function AddonStoppedText({ periodEnd }: { periodEnd: string | null }) {
  const t = useTranslations("billing");
  const locale = useLocale();
  const end = periodEnd ? new Date(periodEnd) : null;
  return end && !Number.isNaN(end.getTime())
    ? t("addonStoppedUntil", { date: showDay(end, { day: "numeric", month: "long", year: "numeric" }, locale) })
    : t("addonStoppedNoDate");
}
