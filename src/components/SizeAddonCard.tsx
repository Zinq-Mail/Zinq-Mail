"use client";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import { Globe, Loader2, Minus, Plus, Users } from "lucide-react";
import { sendRequest } from "@/lib/client-request";
import { AddonStoppedText, CancelledPill } from "./AddonStopped";
import type { SizeAddonKind } from "@/lib/cloud/size-addons";

export interface SizeAddonInfo {
  kind: SizeAddonKind;
  available: boolean;
  current: { units: number; status: string; periodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
  /** How many one unit adds, and what it costs a month. */
  step: number;
  priceUsd: number;
  maxUnits: number;
}

/** The next plan up, to point out when it is the better deal. */
export interface BiggerPlan {
  name: string;
  priceUsd: number;
  size: number;
}

/** Extra mailboxes or extra domains, sold on top of the plan. */
export function SizeAddonCard({
  addon,
  used,
  limit,
  planPriceUsd,
  biggerPlan,
  onNotify,
  onChanged,
}: {
  addon: SizeAddonInfo;
  used: number;
  limit: number;
  planPriceUsd: number;
  biggerPlan: BiggerPlan | null;
  onNotify: (msg: string) => void;
  onChanged: () => void;
}) {
  const t = useTranslations("billing");
  const { kind, step, priceUsd, current } = addon;
  const isMailboxes = kind === "mailboxes";
  const [units, setUnits] = useState(current?.units || 1);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState("");
  if (!addon.available && !current) return null;

  const paid = current?.units || 0;
  const ending = Boolean(current?.cancelAtPeriodEnd);
  // While a failed payment is being retried, "you won't be charged again" could be wrong.
  const stopped = ending && current?.status === "active";
  const planLimit = limit - paid * step;
  const overAfterEnd = Math.max(0, used - planLimit);
  const nextLimit = planLimit + units * step;
  const tooFew = units < paid && used > nextLimit;
  const planIsCheaper =
    biggerPlan && planPriceUsd + units * priceUsd >= biggerPlan.priceUsd && (biggerPlan.size < 0 || biggerPlan.size >= nextLimit);
  const Icon = isMailboxes ? Users : Globe;

  async function save(next: number) {
    setBusy(true);
    setError("");
    try {
      const res = await sendRequest("/api/cloud/billing/addons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, units: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("couldNotChangeAddon"));
      if (data.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
        return;
      }
      onNotify(
        next === 0
          ? isMailboxes
            ? t("extraMailboxesWontRenew")
            : t("extraDomainsWontRenew")
          : isMailboxes
            ? t("roomForMailboxes", { count: planLimit + next * step })
            : t("roomForDomains", { count: planLimit + next * step })
      );
      setConfirmStop(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("somethingWentWrong"));
    } finally {
      setBusy(false);
    }
  }

  const stepButton =
    "grid h-9 w-9 place-items-center rounded-full border border-[var(--env-card-border)] hover:bg-[var(--env-row-hover)] disabled:opacity-40";
  const overWarning =
    overAfterEnd > 0
      ? isMailboxes
        ? t("overAfterEndMailboxes", { count: overAfterEnd })
        : t("overAfterEndDomains", { count: overAfterEnd })
      : "";

  return (
    <div className="rounded-2xl border border-[var(--env-card-border)] bg-[var(--env-card-bg)] p-5">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <Icon className="h-4 w-4" strokeWidth={1.75} />{" "}
        {isMailboxes ? t("extraMailboxesTitle") : t("extraDomainsTitle")}
        {stopped && <CancelledPill />}
      </h2>
      <p className="mt-1 text-sm text-[var(--env-muted)]">
        {isMailboxes ? t("teamUsesMailboxes", { used, limit }) : t("teamUsesDomains", { used, limit })}{" "}
        {stopped
          ? t("includesExtraOnly", { extra: String(paid * step) })
          : paid > 0
          ? t("includesExtraSizeMonthly", { extra: paid * step, price: paid * priceUsd })
          : step === 1
            ? t("addOneSizeMonthly", { price: priceUsd })
            : t("addManySizeMonthly", { count: step, price: priceUsd })}
      </p>

      {ending ? (
        <p className="mt-3 text-sm">
          {stopped ? (
            <AddonStoppedText periodEnd={current?.periodEnd ?? null} />
          ) : current?.periodEnd
            ? isMailboxes
              ? t("extraMailboxesEndOn", { date: current.periodEnd.slice(0, 10) })
              : t("extraDomainsEndOn", { date: current.periodEnd.slice(0, 10) })
            : isMailboxes
              ? t("extraMailboxesEndWhenOver")
              : t("extraDomainsEndWhenOver")}
          {overWarning ? ` ${overWarning}` : ""}
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={stepButton}
            aria-label={isMailboxes ? t("fewerMailboxes") : t("fewerDomains")}
            disabled={busy || units <= 1}
            onClick={() => setUnits(units - 1)}
          >
            <Minus className="h-4 w-4" />
          </button>
          <div className="min-w-24 text-center" aria-live="polite">
            <div className="text-sm font-semibold tabular-nums">
              {isMailboxes ? t("plusMailboxesCount", { count: units * step }) : t("plusDomainsCount", { count: units * step })}
            </div>
            <div className="text-xs tabular-nums text-[var(--env-muted)]">
              {t("sizeAddonPricePerMo", { price: units * priceUsd })}
            </div>
          </div>
          <button
            type="button"
            className={stepButton}
            aria-label={isMailboxes ? t("moreMailboxes") : t("moreDomains")}
            disabled={busy || units >= addon.maxUnits}
            onClick={() => setUnits(units + 1)}
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={busy || !addon.available || units === paid || tooFew}
            onClick={() => void save(units)}
            className="inline-flex items-center gap-2 rounded-xl bg-[var(--env-accent)] px-4 py-2 text-sm font-semibold text-[var(--env-on-accent)] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {paid
              ? isMailboxes
                ? t("changeMailboxes")
                : t("changeDomains")
              : isMailboxes
                ? t("addMailboxes")
                : t("addDomains")}
          </button>
          {paid > 0 && !confirmStop && (
            <button type="button" disabled={busy} onClick={() => setConfirmStop(true)} className="text-sm underline text-[var(--env-muted)]">
              {isMailboxes ? t("stopExtraMailboxes") : t("stopExtraDomains")}
            </button>
          )}
        </div>
      )}

      {!ending && planIsCheaper && (
        <p className="mt-3 text-sm">
          {biggerPlan.size < 0
            ? isMailboxes
              ? t("betterDealUnlimitedMailboxes", { name: biggerPlan.name, price: biggerPlan.priceUsd })
              : t("betterDealUnlimitedDomains", { name: biggerPlan.name, price: biggerPlan.priceUsd })
            : isMailboxes
              ? t("betterDealMailboxes", { name: biggerPlan.name, price: biggerPlan.priceUsd, count: biggerPlan.size })
              : t("betterDealDomains", { name: biggerPlan.name, price: biggerPlan.priceUsd, count: biggerPlan.size })}
        </p>
      )}
      {!ending && tooFew && (
        <p className="mt-3 text-sm font-medium text-red-600">
          {isMailboxes
            ? t("tooFewMailboxes", { count: used, remove: used - nextLimit })
            : t("tooFewDomains", { count: used, remove: used - nextLimit })}
        </p>
      )}
      {confirmStop && !ending && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span>
            {t("keepAddonUntilEnd")}
            {overWarning ? ` ${overWarning}` : ""}
          </span>
          <button type="button" disabled={busy} onClick={() => void save(0)} className="font-semibold text-red-600 underline">
            {t("stopShort")}
          </button>
          <button type="button" onClick={() => setConfirmStop(false)} className="underline">
            {t("keepShort")}
          </button>
        </div>
      )}
      {limit > 0 && used > limit && (
        <p className="mt-3 text-sm font-medium text-red-600">
          {isMailboxes
            ? t("overLimitMailboxes", { over: used - limit })
            : t("overLimitDomains", { over: used - limit })}
        </p>
      )}
      {error && <p className="mt-3 text-sm font-medium text-red-600">{error}</p>}
    </div>
  );
}
