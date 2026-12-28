"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowUpCircle, Building2, Check, Copy, CreditCard, Globe, LifeBuoy, Loader2, LogOut, Plus, Settings } from "lucide-react";
import { clearOfflineMail } from "@/lib/offline/offline-mail";
import { HelpPanel } from "./HelpPanel";
import { UserAvatar } from "./UserAvatar";

interface OtherAccount {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  avatarUrl?: string;
  unread?: number;
}

const ITEM = "zq-menu-item [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-[var(--env-muted)]";
const DIVIDER = "mx-2.5 my-1.5 border-t border-[var(--env-border-subtle)]";

function formatSize(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1).replace(/\.0$/, "")} GB`;
  if (bytes > 0 && bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${Math.max(0, Math.round(bytes / 1024 ** 2))} MB`;
}

/** The avatar at the top right and the account menu it opens. The same on the inbox, Settings and Admin. */
export function AccountMenu({
  user,
  photoUrl = "",
  planLabel = "",
  individualTier = null,
  edition,
  open,
  onOpenChange,
  showEmail = false,
  hideSettings = false,
  onOpenDomains,
  onOpenBilling,
  beforeLeave,
  onSignedOut,
}: {
  user: {
    name: string;
    email: string;
    role: string;
    avatar_color: string;
    storage_used_bytes?: number;
    storage_quota_bytes?: number;
  };
  photoUrl?: string;
  planLabel?: string;
  individualTier?: "free" | "personal" | null;
  edition: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Show the address under the name beside the avatar. */
  showEmail?: boolean;
  /** On the Settings page itself. */
  hideSettings?: boolean;
  onOpenDomains?: () => void;
  /** On Admin, which shows billing itself. Elsewhere the item is a link there. */
  onOpenBilling?: () => void;
  /** Asked before anything that leaves the page; false stops it (unsaved changes). */
  beforeLeave?: () => boolean;
  /** After the last account signed out. Without it the page goes to sign-in. */
  onSignedOut?: () => void;
}) {
  const t = useTranslations("webmail");
  const tAdmin = useTranslations("admin");
  const menuRef = useRef<HTMLDivElement>(null);
  const [switchingTo, setSwitchingTo] = useState("");
  const [accounts, setAccounts] = useState<OtherAccount[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/auth/accounts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.accounts)) setAccounts(d.accounts);
      })
      .catch(() => {});
    // Again on each opening, so the unread counts are fresh.
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  const mayLeave = () => (beforeLeave ? beforeLeave() : true);
  const followLink = (e: React.MouseEvent) => {
    if (!mayLeave()) return e.preventDefault();
    onOpenChange(false);
  };

  async function switchAccount(userId: string) {
    if (switchingTo || !mayLeave()) return;
    setError("");
    setSwitchingTo(userId);
    const res = await fetch("/api/auth/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId }),
    }).catch(() => null);
    if (res?.ok) return window.location.assign("/");
    setSwitchingTo("");
    const data = res ? await res.json().catch(() => ({})) : {};
    setError(data?.error || t("couldNotSwitchAccount"));
    if (res?.status === 404) setAccounts((prev) => prev.filter((a) => a.userId !== userId));
  }

  async function signOut() {
    if (!mayLeave()) return;
    setError("");
    // The copies on this device go first, even when there is no connection.
    await clearOfflineMail();
    const res = await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    if (!res) return setError(t("connectToSignOut"));
    onOpenChange(false);
    const data = await res.json().catch(() => ({}));
    // Another account was signed in here too: reload straight into it.
    if (data?.switchedTo) return window.location.assign("/");
    try {
      if (typeof data?.siteHintUrl === "string" && localStorage.getItem("zinq_sites_told") === "1") {
        localStorage.removeItem("zinq_sites_told");
        return window.location.assign(data.siteHintUrl);
      }
    } catch {}
    if (onSignedOut) onSignedOut();
    else window.location.assign("/");
  }

  // Up and down arrows move through the menu, from the avatar button too.
  function onArrow(e: React.KeyboardEvent) {
    if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[data-menu-item]") || [])];
    if (!items.length) return;
    e.preventDefault();
    e.stopPropagation();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const down = e.key === "ArrowDown";
    const next = at < 0 ? (down ? 0 : items.length - 1) : (at + (down ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }

  const used = Number(user.storage_used_bytes) || 0;
  const quota = Number(user.storage_quota_bytes) || 0;
  const usedPct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  const isOwner = edition === "cloud" && !individualTier && user.role === "owner";
  const isAdmin = edition !== "free" && (user.role === "owner" || user.role === "admin");

  return (
    <div className="relative min-w-0" onKeyDown={onArrow}>
      <button
        type="button"
        onClick={() => {
          setError("");
          onOpenChange(!open);
        }}
        className="flex h-10 max-w-full items-center gap-2.5 rounded-full ps-1 md:ps-3 pe-1 text-sm font-medium transition-colors duration-200 hover:bg-[var(--env-sidebar-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--env-accent)]"
        title={`${user.name} (${user.email})`}
        aria-label={`${user.name} (${user.email})`}
        aria-haspopup="true"
        aria-expanded={open}
      >
        {showEmail ? (
          <span className="hidden sm:block min-w-0 text-end leading-tight">
            <span className="block truncate">{user.name}</span>
            <span className="block truncate text-xs font-normal text-[var(--env-muted)]">{user.email}</span>
          </span>
        ) : (
          <span className="hidden md:inline truncate">{user.name}</span>
        )}
        <UserAvatar name={user.name} email={user.email} color={user.avatar_color} photoUrl={photoUrl} className="size-8 text-xs" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => onOpenChange(false)} />
          <div
            ref={menuRef}
            className="zq-menu zinq-popover origin-top-right rtl:origin-top-left absolute end-0 top-full mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain z-50"
          >
            <div className="rounded-lg bg-[var(--env-row-hover)] p-3">
              <div className="flex items-center gap-3">
                <UserAvatar name={user.name} email={user.email} color={user.avatar_color} photoUrl={photoUrl} className="size-11 text-[15px]" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold leading-5">{user.name}</div>
                  <div className="truncate text-[13px] text-[var(--env-muted)]" title={user.email}>
                    {user.email}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(user.email);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--env-muted)] transition-colors hover:bg-[var(--env-row-hover)] hover:text-[var(--env-text)]"
                  title={t("copyEmailAddress")}
                  aria-label={t("copyEmailAddress")}
                >
                  {copied ? <Check className="size-4" strokeWidth={1.75} /> : <Copy className="size-4" strokeWidth={1.75} />}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3 text-[12px]">
                <span className="font-medium">{planLabel || (edition === "free" ? t("freePlan") : t("businessPlan"))}</span>
                {quota > 0 && (
                  <span className="tabular-nums text-[var(--env-muted)]">
                    {t("fmtOfFmt2Used", { fmt: formatSize(used), fmt2: formatSize(quota) })}
                  </span>
                )}
              </div>
              {quota > 0 && (
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--env-card-border)]" aria-hidden="true">
                  <div
                    className={`h-full min-w-1.5 rounded-full ${usedPct >= 95 ? "bg-red-500" : usedPct >= 80 ? "bg-amber-500" : "sl-bg-brand"}`}
                    style={{ width: `${usedPct}%` }}
                  />
                </div>
              )}
            </div>

            <div className="pt-1.5">
              {accounts.length > 0 && (
                <div className="px-2.5 pb-1 pt-1.5 text-[12px] font-medium text-[var(--env-muted)]">{t("otherAccounts")}</div>
              )}
              {accounts.map((a) => (
                <button
                  key={a.userId}
                  type="button"
                  data-menu-item
                  disabled={switchingTo !== ""}
                  onClick={() => void switchAccount(a.userId)}
                  title={t("switchToEmail", { email: a.email })}
                  className="zq-menu-item"
                >
                  <UserAvatar name={a.name} email={a.email} color={a.avatarColor} photoUrl={a.avatarUrl} className="size-8 text-[11px]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{a.name}</span>
                    <span className="block truncate text-[12px] text-[var(--env-muted)]">{a.email}</span>
                  </span>
                  {switchingTo === a.userId ? (
                    <Loader2 className="size-4 shrink-0 animate-spin text-[var(--env-muted)]" aria-hidden="true" />
                  ) : a.unread ? (
                    <span
                      className="shrink-0 rounded-full bg-[var(--env-row-hover)] px-2 py-0.5 text-[12px] font-semibold tabular-nums"
                      aria-label={t("countUnread", { count: a.unread })}
                      title={t("countUnread", { count: a.unread })}
                    >
                      {a.unread > 999 ? "999+" : a.unread}
                    </span>
                  ) : null}
                </button>
              ))}
              {/* A full page load on purpose: sign-in starts clean. */}
              <a href="/login?add=1" data-menu-item onClick={followLink} className="zq-menu-item">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border border-dashed border-[var(--env-muted)]/50 text-[var(--env-muted)]">
                  <Plus className="size-4" strokeWidth={1.75} />
                </span>
                {t("addAnotherAccount")}
              </a>
            </div>

            <div className={DIVIDER} />
            {!hideSettings && (
              <Link href="/settings" data-menu-item onClick={followLink} className={ITEM}>
                <Settings strokeWidth={1.75} />
                {t("settings")}
              </Link>
            )}
            {individualTier && (
              // Stays inside Settings when already there, so nothing unsaved is lost.
              <Link
                href="/settings?tab=addresses"
                data-menu-item
                onClick={hideSettings ? () => onOpenChange(false) : followLink}
                className={ITEM}
              >
                <ArrowUpCircle strokeWidth={1.75} />
                {individualTier === "free" ? t("upgradePlan") : t("useYourOwnDomain")}
              </Link>
            )}
            {isAdmin && (
              <Link href="/admin" data-menu-item onClick={followLink} className={ITEM}>
                <Building2 strokeWidth={1.75} />
                {t("adminConsole")}
              </Link>
            )}
            {isAdmin && onOpenDomains && (
              <button
                type="button"
                data-menu-item
                onClick={() => {
                  onOpenChange(false);
                  onOpenDomains();
                }}
                className={ITEM}
              >
                <Globe strokeWidth={1.75} />
                {t("domainsDns")}
              </button>
            )}
            {isOwner &&
              (onOpenBilling ? (
                <button
                  type="button"
                  data-menu-item
                  onClick={() => {
                    onOpenChange(false);
                    onOpenBilling();
                  }}
                  className={ITEM}
                >
                  <CreditCard strokeWidth={1.75} />
                  {tAdmin("planBilling")}
                </button>
              ) : (
                <Link href="/admin?billing=open" data-menu-item onClick={followLink} className={ITEM}>
                  <CreditCard strokeWidth={1.75} />
                  {tAdmin("planBilling")}
                </Link>
              ))}
            <button
              type="button"
              data-menu-item
              onClick={() => {
                onOpenChange(false);
                setHelpOpen(true);
              }}
              className={ITEM}
            >
              <LifeBuoy strokeWidth={1.75} />
              {t("help")}
            </button>

            <div className={DIVIDER} />
            {error && (
              <p role="alert" className="px-2.5 py-1.5 text-xs text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <button
              type="button"
              data-menu-item
              onClick={() => void signOut()}
              className="zq-menu-item text-red-600 dark:text-red-400 [&>svg]:size-4"
            >
              <LogOut strokeWidth={1.75} className="rtl:-scale-x-100" />
              {t("signOut")}
            </button>
          </div>
        </>
      )}
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
