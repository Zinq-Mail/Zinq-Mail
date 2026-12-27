"use client";

import React, { useState } from "react";
import { Globe, Loader2, Minus, Plus, Users } from "lucide-react";
import { sendRequest } from "@/lib/client-request";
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

function count(kind: SizeAddonKind, n: number) {
  return `${n} ${n === 1 ? (kind === "mailboxes" ? "mailbox" : "domain") : kind}`;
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
  const { kind, step, priceUsd, current } = addon;
  const [units, setUnits] = useState(current?.units || 1);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState("");
  if (!addon.available && !current) return null;

  const paid = current?.units || 0;
  const ending = Boolean(current?.cancelAtPeriodEnd);
  const planLimit = limit - paid * step;
  const overAfterEnd = Math.max(0, used - planLimit);
  const nextLimit = planLimit + units * step;
  const tooFew = units < paid && used > nextLimit;
  const planIsCheaper =
    biggerPlan && planPriceUsd + units * priceUsd >= biggerPlan.priceUsd && (biggerPlan.size < 0 || biggerPlan.size >= nextLimit);
  const Icon = kind === "mailboxes" ? Users : Globe;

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
      if (!res.ok) throw new Error(data.error || "Could not change your add-on");
      if (data.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
        return;
      }
      onNotify(next === 0 ? `Extra ${kind} won't renew.` : `You now have room for ${count(kind, planLimit + next * step)}.`);
      setConfirmStop(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const stepButton =
    "grid h-9 w-9 place-items-center rounded-full border border-[var(--env-card-border)] hover:bg-[var(--env-row-hover)] disabled:opacity-40";
  const overWarning =
    overAfterEnd > 0
      ? ` You have ${count(kind, overAfterEnd)} more than your plan includes. Remove ${overAfterEnd === 1 ? "it" : "them"} before then, or the newest ${kind} can only receive mail from outside, not send it.`
      : "";

  return (
    <div className="rounded-2xl border border-[var(--env-card-border)] bg-[var(--env-card-bg)] p-5">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <Icon className="h-4 w-4" strokeWidth={1.75} /> Extra {kind}
      </h2>
      <p className="mt-1 text-sm text-[var(--env-muted)]">
        Your team uses {used} of {count(kind, limit)}.{" "}
        {paid > 0
          ? `That includes ${paid * step} extra for $${paid * priceUsd} a month.`
          : step === 1
            ? `Add one for $${priceUsd} a month, without changing your plan.`
            : `Add ${step} for $${priceUsd} a month, without changing your plan.`}
      </p>

      {ending ? (
        <p className="mt-3 text-sm">
          Extra {kind} end{current?.periodEnd ? ` on ${current.periodEnd.slice(0, 10)}` : " when the paid month is over"}.{overWarning}
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className={stepButton} aria-label={`Fewer ${kind}`} disabled={busy || units <= 1} onClick={() => setUnits(units - 1)}>
            <Minus className="h-4 w-4" />
          </button>
          <div className="min-w-24 text-center" aria-live="polite">
            <div className="text-sm font-semibold tabular-nums">+{count(kind, units * step)}</div>
            <div className="text-xs tabular-nums text-[var(--env-muted)]">${units * priceUsd}/mo</div>
          </div>
          <button type="button" className={stepButton} aria-label={`More ${kind}`} disabled={busy || units >= addon.maxUnits} onClick={() => setUnits(units + 1)}>
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={busy || !addon.available || units === paid || tooFew}
            onClick={() => void save(units)}
            className="inline-flex items-center gap-2 rounded-xl bg-[var(--env-accent)] px-4 py-2 text-sm font-semibold text-[var(--env-on-accent)] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {paid ? `Change ${kind}` : `Add ${kind}`}
          </button>
          {paid > 0 && !confirmStop && (
            <button type="button" disabled={busy} onClick={() => setConfirmStop(true)} className="text-sm underline text-[var(--env-muted)]">
              Stop extra {kind}
            </button>
          )}
        </div>
      )}

      {!ending && planIsCheaper && (
        <p className="mt-3 text-sm">
          {biggerPlan.name} is the better deal: ${biggerPlan.priceUsd} a month
          {biggerPlan.size < 0 ? ` with unlimited ${kind}` : ` for up to ${count(kind, biggerPlan.size)}`}.
        </p>
      )}
      {!ending && tooFew && (
        <p className="mt-3 text-sm font-medium text-red-600">
          You have {count(kind, used)}. Remove {used - nextLimit} before choosing this.
        </p>
      )}
      {confirmStop && !ending && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span>You keep them until the paid month ends.{overWarning}</span>
          <button type="button" disabled={busy} onClick={() => void save(0)} className="font-semibold text-red-600 underline">
            Stop
          </button>
          <button type="button" onClick={() => setConfirmStop(false)} className="underline">
            Keep
          </button>
        </div>
      )}
      {limit > 0 && used > limit && (
        <p className="mt-3 text-sm font-medium text-red-600">
          You are {used - limit} over your limit. Add {kind}, remove some or pick a bigger plan.
        </p>
      )}
      {error && <p className="mt-3 text-sm font-medium text-red-600">{error}</p>}
    </div>
  );
}
