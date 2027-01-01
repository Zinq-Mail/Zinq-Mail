"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Check } from "lucide-react";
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
  const pct = storageQuotaBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / storageQuotaBytes) * 100)) : 0;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Plan & billing"
        description="Your personal plan, storage, and options to upgrade."
      />

      <SettingCard
        title="Current plan"
        description="Your mailbox storage and active tier."
      >
        <SettingRow label="Plan">
          {loading ? (
            <div className="h-6 w-24 rounded-full bg-[var(--env-row-hover)] animate-pulse" />
          ) : (
            <StatusPill tone={info?.tier === "personal" ? "ok" : "neutral"}>
              {info?.tier === "personal" ? "Personal plan" : "Free plan"}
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
          title={`Zinq Personal, $${yearlyUsd}/year`}
          description="Annual billing only. Keep your same inbox, mail, contacts, and password."
        >
          <div className="py-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-[var(--sl-muted,var(--env-row-hover))] p-4 space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--env-text)]">Free</h3>
                <span className="text-sm font-medium text-[var(--env-muted)]">$0</span>
              </div>
              <ul className="space-y-1.5 text-[13px] text-[var(--env-muted)]">
                <li>1 GB mailbox storage</li>
                <li>10 MB attachment limit</li>
                <li>1 working address</li>
                <li>Sent with Zinq Mail footer</li>
              </ul>
            </div>
            <div className="rounded-2xl bg-[var(--sl-muted,var(--env-row-hover))] p-4 space-y-2.5 ring-1 ring-[var(--env-card-border)]">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--env-text)]">Personal</h3>
                <span className="text-sm font-semibold text-[var(--env-text)]">${yearlyUsd}/year</span>
              </div>
              <ul className="space-y-1.5 text-[13px] text-[var(--env-text)]">
                {[
                  "10 GB mailbox storage",
                  "25 MB attachment limit",
                  "Both free domains + 5 extra aliases",
                  "No footer on sent mail",
                  "Throwaway addresses & booking page",
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--sl-success)]" strokeWidth={2.25} />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="py-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || !info.checkoutReady}
              onClick={() => void personalAction("checkout")}
              className={buttonClass("primary")}
            >
              {busy
                ? "Opening..."
                : info.checkoutReady
                  ? `Upgrade to Personal ($${yearlyUsd}/year)`
                  : "Coming soon"}
            </button>
            <span className="text-[13px] text-[var(--env-muted)]">
              Billed annually. Payments are not refunded; you keep access until the end of the year if you cancel.
            </span>
            {error && <Notice tone="err" className="w-full">{error}</Notice>}
          </div>
        </SettingCard>
      )}

      {!loading && info?.tier === "personal" && (
        <SettingCard
          title="Your Personal plan"
          description={`$${yearlyUsd}/year. Your storage, attachment, and alias limits are active.`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <StatusPill tone="ok">Active</StatusPill>
              {info.periodEnd && (
                <p className="mt-2 text-[13px] text-[var(--env-muted)]">
                  {info.cancelAtPeriodEnd ? "Ends" : "Renews"} on {info.periodEnd.slice(0, 10)}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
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
        title="Use your own domain"
        description="Start an organization to add a custom domain, team mailboxes, and business plans."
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
