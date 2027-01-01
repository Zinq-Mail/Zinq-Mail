"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Check, Minus } from "lucide-react";
import {
  Notice,
  SectionHeader,
  SettingCard,
  SettingRow,
  StatusPill,
  buttonClass,
  fieldClass,
} from "./SettingsUi";
import { sendRequest } from "@/lib/client-request";

interface PersonalPlanInfo {
  tier: "free" | "personal";
  status?: string;
  priceYearlyUsd?: number;
  priceMonthlyUsd: number;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canManage: boolean;
  aliases: string[];
  checkoutReady: boolean;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SectionPersonalPlan({
  storageUsedBytes,
  storageQuotaBytes,
}: {
  storageUsedBytes: number;
  storageQuotaBytes: number;
}) {
  const router = useRouter();
  const [info, setInfo] = useState<PersonalPlanInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [orgName, setOrgName] = useState("");
  const [orgBusy, setOrgBusy] = useState(false);
  const [orgError, setOrgError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/free/personal", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active) return;
        if (d?.tier) setInfo(d as PersonalPlanInfo);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function personalAction(action: "checkout" | "portal") {
    setBusy(true);
    setError("");
    const res = await sendRequest("/api/free/personal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok && data?.url) {
      window.open(data.url, "_self");
      return;
    }
    setError(data?.error || "Something went wrong.");
  }

  async function createOrg(e: React.FormEvent) {
    e.preventDefault();
    setOrgBusy(true);
    setOrgError("");
    const res = await sendRequest("/api/cloud/create-org", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgName, planId: "solo" }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      router.push("/admin");
      router.refresh();
      return;
    }
    setOrgBusy(false);
    setOrgError(data?.error || "Could not create the organization.");
  }

  const yearlyUsd = info?.priceYearlyUsd ?? 24;
  const monthlyEquivalent = (yearlyUsd / 12).toFixed(yearlyUsd % 12 === 0 ? 0 : 2);
  const pct = storageQuotaBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / storageQuotaBytes) * 100)) : 0;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Plan & billing"
        description="Manage your plan, storage, and billing details."
      />

      <SettingCard
        title="Your plan"
        description="Active subscription and mailbox storage."
      >
        <SettingRow label="Plan">
          {loading ? (
            <div className="h-6 w-24 rounded-full bg-[var(--env-row-hover)] animate-pulse" />
          ) : (
            <StatusPill tone={info?.tier === "personal" ? (info.cancelAtPeriodEnd ? "warn" : "ok") : "neutral"}>
              {info?.tier === "personal"
                ? info.cancelAtPeriodEnd
                  ? `Personal (cancels ${info.periodEnd?.slice(0, 10) || "soon"})`
                  : `Personal ($${yearlyUsd}/year)`
                : "Free plan"}
            </StatusPill>
          )}
        </SettingRow>
        <div className="py-3.5 space-y-2">
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span className="font-medium">Mailbox storage</span>
            <span className="tabular-nums text-[var(--env-muted)]">
              {formatBytes(storageUsedBytes)} of {formatBytes(storageQuotaBytes)} ({pct}%)
            </span>
          </div>
          <div
            className="h-2 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Storage used"
          >
            <div
              style={{
                width: `${pct}%`,
                backgroundColor: pct >= 90 ? "#DC2626" : pct >= 75 ? "#D97706" : "var(--env-accent)",
              }}
              className="h-full rounded-full transition-[width] duration-500"
            />
          </div>
        </div>
      </SettingCard>

      {!loading && info?.tier === "free" && (
        <SettingCard
          title="Choose your plan"
          description="Upgrade in seconds. Your address, messages, contacts, and password stay the same."
        >
          <div className="py-4 grid gap-4 sm:grid-cols-2 items-stretch">
            <div className="flex flex-col rounded-2xl bg-[var(--sl-muted,var(--env-row-hover))] p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-[var(--env-text)]">Free</h3>
                <StatusPill>Current plan</StatusPill>
              </div>
              <div className="mt-3 flex items-baseline gap-1">
                <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--env-text)]">$0</span>
                <span className="text-[13px] text-[var(--env-muted)]">/year</span>
              </div>
              <p className="mt-1 text-[13px] text-[var(--env-muted)]">Everyday personal email.</p>

              <ul className="mt-5 space-y-2.5 text-[13px] text-[var(--env-muted)] flex-1">
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-[var(--env-muted)]" strokeWidth={2} />
                  <span>1 GB mailbox storage</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-[var(--env-muted)]" strokeWidth={2} />
                  <span>10 MB attachment limit</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-[var(--env-muted)]" strokeWidth={2} />
                  <span>1 working address</span>
                </li>
                <li className="flex items-start gap-2">
                  <Minus className="mt-0.5 size-4 shrink-0 opacity-60" strokeWidth={2} />
                  <span>Sent with Zinq Mail footer</span>
                </li>
                <li className="flex items-start gap-2">
                  <Minus className="mt-0.5 size-4 shrink-0 opacity-60" strokeWidth={2} />
                  <span>No extra aliases or throwaway addresses</span>
                </li>
              </ul>

              <div className="mt-6">
                <span className={buttonClass("secondary", "md", "w-full justify-center opacity-70 pointer-events-none")}>
                  Current plan
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl bg-[var(--env-card-bg)] p-5 ring-1 ring-[var(--env-card-border)] shadow-[var(--sl-shadow-soft)]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-[var(--env-text)]">Personal</h3>
                <span className="text-[12px] font-medium text-[var(--env-muted)]">Annual plan</span>
              </div>
              <div className="mt-3 flex items-baseline gap-1">
                <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--env-text)]">${yearlyUsd}</span>
                <span className="text-[13px] text-[var(--env-muted)]">/year</span>
              </div>
              <p className="mt-1 text-[13px] text-[var(--env-muted)]">
                ${monthlyEquivalent}/month, billed annually.
              </p>

              <ul className="mt-5 space-y-2.5 text-[13px] text-[var(--env-text)] flex-1">
                {[
                  "10 GB mailbox storage",
                  "25 MB attachment limit",
                  "Both free domains + 5 extra aliases",
                  "No footer on sent mail",
                  "Throwaway addresses & booking page",
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-[var(--sl-success)]" strokeWidth={2.25} />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-6">
                <button
                  type="button"
                  disabled={busy || !info.checkoutReady}
                  onClick={() => void personalAction("checkout")}
                  className={buttonClass("primary", "md", "w-full justify-center")}
                >
                  {busy
                    ? "Opening checkout..."
                    : info.checkoutReady
                      ? `Upgrade to Personal`
                      : "Coming soon"}
                </button>
              </div>
            </div>
          </div>

          {error && <div className="pb-2"><Notice tone="err">{error}</Notice></div>}
          <p className="pb-3 text-[13px] text-[var(--env-muted)]">
            Cancel anytime from your billing portal. Payments are not refunded; your Personal features stay active until the end of your billing year.
          </p>
        </SettingCard>
      )}

      {!loading && info?.tier === "personal" && (
        <SettingCard
          title="Subscription & invoices"
          description={`Zinq Personal at $${yearlyUsd}/year ($${monthlyEquivalent}/month billed annually).`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <div>
              <StatusPill tone={info.cancelAtPeriodEnd ? "warn" : "ok"}>
                {info.cancelAtPeriodEnd ? "Cancelled · grace period" : "Active"}
              </StatusPill>
              {info.periodEnd && (
                <p className="mt-2 text-[13px] text-[var(--env-muted)]">
                  {info.cancelAtPeriodEnd
                    ? `You keep Personal access until ${info.periodEnd.slice(0, 10)}. Reactivate anytime before then to keep it going.`
                    : `Renews on ${info.periodEnd.slice(0, 10)}`}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {info.cancelAtPeriodEnd && (info.status === "canceled" ? info.checkoutReady : info.canManage) && (
                <button
                  type="button"
                  onClick={() => void personalAction(info.status === "canceled" ? "checkout" : "portal")}
                  disabled={busy}
                  className={buttonClass("primary", "sm")}
                >
                  {busy ? "Opening..." : "Reactivate plan"}
                </button>
              )}
              <Link href="/settings?tab=addresses" className={buttonClass("secondary", "sm")}>
                Manage aliases ({info.aliases.length}/5)
              </Link>
              {info.canManage && (
                <button
                  type="button"
                  onClick={() => void personalAction("portal")}
                  disabled={busy}
                  className={buttonClass("secondary", "sm")}
                >
                  Invoices, card &amp; cancel
                </button>
              )}
            </div>
          </div>
          {error && <div className="pb-3"><Notice tone="err">{error}</Notice></div>}
        </SettingCard>
      )}

      <SettingCard
        title="Need your own domain or team mailboxes?"
        description="Start an organization to connect a custom domain and choose a business plan."
      >
        <form onSubmit={createOrg} className="py-3 flex flex-wrap items-center gap-2">
          <input
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
            placeholder="Organization name"
            minLength={2}
            maxLength={80}
            required
            aria-label="Organization name"
            className={`${fieldClass} flex-1 min-w-[180px]`}
          />
          <button
            type="submit"
            disabled={orgBusy}
            className={buttonClass("secondary")}
          >
            <Building2 strokeWidth={1.75} />
            {orgBusy ? "Creating..." : "Create organization"}
          </button>
          {orgError && <Notice tone="err" className="w-full">{orgError}</Notice>}
        </form>
      </SettingCard>
    </div>
  );
}
