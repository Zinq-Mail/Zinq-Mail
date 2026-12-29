"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { syncMailboxLayout } from "@/lib/mailbox-layout";
import { syncAccountLook } from "@/lib/themes";
import { useTranslations } from "next-intl";
import { Building2, Camera, Check, Copy, Globe, LifeBuoy, Loader2, LogOut, Palette, Plus, Settings, Shield, type LucideIcon } from "lucide-react";
import { AVATAR_COLORS, getAvatarColor } from "@/lib/avatar";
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

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--env-accent)]";
const CARD = "rounded-2xl border border-[var(--env-card-border)] bg-[var(--env-card-bg)]";
const PILL = `zq-account-press inline-flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--env-card-border)] bg-[var(--env-card-bg)] text-[13px] font-medium hover:bg-[var(--env-row-hover)] pointer-coarse:min-h-11 ${FOCUS}`;
const ROW = `zq-menu-item !gap-3 !rounded-xl ${FOCUS}`;
const TILE = `zq-account-press zq-account-tile flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-1.5 rounded-xl px-1.5 py-2 text-center text-[12px] font-medium leading-4 hover:bg-[var(--env-row-hover)] ${FOCUS}`;

interface Tile {
  key: string;
  label: string;
  icon: LucideIcon;
  /** One of the calm avatar colours, mixed with the theme's text colour. */
  color: string;
  href?: string;
  onClick: (e: React.MouseEvent) => void;
}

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
  const tSettings = useTranslations("settings");
  const tNav = useTranslations("settingsNav");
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

  // Already on Settings: only the section changes, so nothing unsaved is lost.
  const followToSettings = (e: React.MouseEvent) => (hideSettings ? onOpenChange(false) : followLink(e));
  const closeThen = (next: () => void) => {
    onOpenChange(false);
    next();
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
    if (res?.ok) {
      // The next page opens in that account's own theme and layout straight away.
      const done = await res.json().catch(() => null);
      syncAccountLook(userId, done?.appearance);
      if (done?.layout) syncMailboxLayout(userId, done.layout);
      return window.location.assign("/");
    }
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

  const avatarColor = getAvatarColor(user.avatar_color, user.email);

  const [, , sage, steel, bronze, plum] = AVATAR_COLORS;
  const everyTile: (Tile | false)[] = [
    !hideSettings && { key: "settings", label: t("settings"), icon: Settings, color: steel, href: "/settings", onClick: followLink },
    isAdmin && { key: "admin", label: t("adminConsole"), icon: Building2, color: plum, href: "/admin", onClick: followLink },
    isAdmin && !!onOpenDomains && { key: "domains", label: t("domainsDns"), icon: Globe, color: bronze, onClick: () => closeThen(onOpenDomains) },
    { key: "security", label: tNav("security"), icon: Shield, color: sage, href: "/settings?tab=security", onClick: followToSettings },
    { key: "appearance", label: tNav("appearance"), icon: Palette, color: bronze, href: "/settings?tab=appearance", onClick: followToSettings },
  ];
  // One row: what this person can open, most useful first.
  const tiles = everyTile.filter((tile): tile is Tile => tile !== false).slice(0, 3);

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
        <UserAvatar name={user.name} email={user.email} color={user.avatar_color} photoUrl={photoUrl} className={`size-8 text-xs outline-2 outline-offset-2 transition-[outline-color] duration-200 ${open ? "outline-[var(--env-muted)]" : "outline-transparent"}`} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => onOpenChange(false)} />
          <div
            ref={menuRef}
            style={{ boxShadow: "var(--sl-shadow-float)" }}
            className="zq-account zinq-popover origin-top-right rtl:origin-top-left absolute end-0 top-full z-50 mt-1.5 flex max-h-[calc(100dvh-5rem)] w-[23rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-3xl border border-[var(--env-card-border)] bg-[var(--env-canvas-bg)] text-[var(--env-text)]"
          >
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-2 pt-2">
              <div className="zq-account-part flex flex-col items-center px-3 pb-2 pt-1 text-center">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(user.email);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] text-[var(--env-muted)] transition-colors hover:bg-[var(--env-row-hover)] hover:text-[var(--env-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--env-accent)]"
                  title={t("copyEmailAddress")}
                  aria-label={`${user.email}. ${t("copyEmailAddress")}`}
                >
                  <span className="truncate">{user.email}</span>
                  {copied ? <Check className="zq-account-pop size-3.5 shrink-0 text-[var(--env-success)]" strokeWidth={2} /> : <Copy className="size-3.5 shrink-0" strokeWidth={1.75} />}
                </button>
                <div className="zq-account-photo relative mt-2">
                  <span
                    className="block rounded-full border-2 p-[3px]"
                    style={{ borderColor: `color-mix(in oklab, ${avatarColor} 70%, var(--env-text))` }}
                  >
                    <UserAvatar name={user.name} email={user.email} color={user.avatar_color} photoUrl={photoUrl} className="size-16 text-[22px]" />
                  </span>
                  <Link
                    href="/settings?tab=account"
                    onClick={followToSettings}
                    title={tSettings("changePhoto")}
                    aria-label={tSettings("changePhoto")}
                    className="absolute -bottom-0.5 -end-0.5 grid size-7 place-items-center rounded-full border border-[var(--env-card-border)] bg-[var(--env-card-bg)] text-[var(--env-text)] zq-account-camera focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--env-accent)]"
                    style={{ boxShadow: "var(--sl-shadow-soft)" }}
                  >
                    <Camera className="size-3.5" strokeWidth={1.75} />
                  </Link>
                </div>
                <div className="mt-2 max-w-full truncate text-xl font-semibold leading-7">{t("hiName", { name: user.name })}</div>
                <Link href="/settings?tab=account" data-menu-item onClick={followToSettings} className={`${PILL} mt-2.5 px-5`}>
                  {t("manageYourAccount")}
                </Link>
              </div>

              <div className={`zq-account-part ${CARD} p-3.5`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold">
                    {planLabel || (edition === "free" ? t("freePlan") : t("businessPlan"))}
                  </span>
                  {individualTier ? (
                    <Link href="/settings?tab=addresses" data-menu-item onClick={followToSettings} className={`${PILL} px-3.5`}>
                      {individualTier === "free" ? t("upgradePlan") : t("useYourOwnDomain")}
                    </Link>
                  ) : isOwner && onOpenBilling ? (
                    <button type="button" data-menu-item onClick={() => closeThen(onOpenBilling)} className={`${PILL} px-3.5`}>
                      {tAdmin("planBilling")}
                    </button>
                  ) : isOwner ? (
                    <Link href="/admin?billing=open" data-menu-item onClick={followLink} className={`${PILL} px-3.5`}>
                      {tAdmin("planBilling")}
                    </Link>
                  ) : null}
                </div>
                {quota > 0 && (
                  <>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--env-card-border)]" aria-hidden="true">
                      <div
                        className={`zq-account-fill h-full min-w-2 rounded-full ${usedPct >= 95 ? "bg-red-500" : usedPct >= 80 ? "bg-amber-500" : "sl-bg-brand"}`}
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                    <div className="mt-1.5 text-[12px] tabular-nums text-[var(--env-muted)]">
                      {t("fmtOfFmt2Used", { fmt: formatSize(used), fmt2: formatSize(quota) })}
                    </div>
                  </>
                )}
              </div>

              <div className={`zq-account-part ${CARD} p-1.5`}>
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
                    className={ROW}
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
                        className="zq-account-pop min-w-6 shrink-0 rounded-full bg-[var(--env-text)] px-2 py-0.5 text-center text-[12px] font-semibold tabular-nums text-[var(--env-card-bg)]"
                        aria-label={t("countUnread", { count: a.unread })}
                        title={t("countUnread", { count: a.unread })}
                      >
                        {a.unread > 999 ? "999+" : a.unread}
                      </span>
                    ) : null}
                  </button>
                ))}
                {/* A full page load on purpose: sign-in starts clean. */}
                <a href="/login?add=1" data-menu-item onClick={followLink} className={ROW}>
                  <span className="zq-account-plus grid size-8 shrink-0 place-items-center rounded-full bg-[var(--env-row-hover)] text-[var(--env-text)]">
                    <Plus className="size-4" strokeWidth={1.75} />
                  </span>
                  <span className="font-medium">{t("addAnotherAccount")}</span>
                </a>
              </div>

              <div className={`zq-account-part ${CARD} flex p-1.5`}>
                {tiles.map(({ key, label, icon: Icon, color, href, onClick }) => {
                  const inside = (
                    <>
                      <span
                        className="zq-account-icon grid size-9 place-items-center rounded-full"
                        style={{
                          backgroundColor: `color-mix(in oklab, ${color} 20%, transparent)`,
                          color: `color-mix(in oklab, ${color} 60%, var(--env-text))`,
                        }}
                      >
                        <Icon className="size-[18px]" strokeWidth={1.75} />
                      </span>
                      <span className="max-w-full hyphens-auto break-words">{label}</span>
                    </>
                  );
                  return href ? (
                    <Link key={key} href={href} data-menu-item onClick={onClick} className={TILE}>
                      {inside}
                    </Link>
                  ) : (
                    <button key={key} type="button" data-menu-item onClick={onClick} className={TILE}>
                      {inside}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="zq-account-part p-2">
              {error && (
                <p role="alert" className="px-2.5 pb-2 text-center text-xs text-[var(--env-danger)]">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  data-menu-item
                  onClick={() => closeThen(() => setHelpOpen(true))}
                  className={`${PILL} min-w-0 flex-1 px-4`}
                >
                  <LifeBuoy strokeWidth={1.75} className="size-4 shrink-0 text-[var(--env-muted)]" />
                  {t("help")}
                </button>
                <button
                  type="button"
                  data-menu-item
                  onClick={() => void signOut()}
                  className={`${PILL} min-w-0 flex-1 px-4 text-[var(--env-danger)]`}
                >
                  <LogOut strokeWidth={1.75} className="size-4 shrink-0 rtl:-scale-x-100" />
                  {t("signOut")}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
