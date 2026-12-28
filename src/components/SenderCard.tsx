"use client";

import { useTranslations } from "next-intl";
import { showNumericDay } from "@/lib/date-display";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Ban, BellRing, Check, Copy, Mail, Pencil, Phone, Search, UserPlus } from "lucide-react";
import { SenderAvatar } from "./SenderAvatar";
import { requestFailed, sendRequest } from "@/lib/client-request";

interface Lookup {
  contact: { id: string; name: string; company: string; phone: string } | null;
  messageCount: number;
  lastAt: string | null;
  /** The blocked-list entries that cover this address: itself, its whole domain, or both. */
  blockedBy: Array<{ id: string; entry: string }>;
}

/** What the card's buttons do; the same for everyone named in an email. */
export interface PersonCardActions {
  onCompose: (email: string) => void;
  onSearch: (email: string) => void;
  onEditContact: (email: string) => void;
  /** True for the reader's own addresses, which can't be blocked or saved. */
  isOwn: (email: string) => boolean;
}

const GAP = 6;
const EDGE = 8;
const HOVER_DELAY_MS = 450;

/**
 * A person's name, address or picture in the reading pane. Clicking it opens a
 * small card: who they are, how much mail they've sent you, and quick actions.
 * The card stays until a click elsewhere or Escape. With `openOnHover`, resting
 * the mouse on it shows the card too, until the mouse leaves.
 */
export function SenderCard({
  name = "",
  email,
  verified,
  recipient = false,
  actions,
  onBlock,
  onDoorbell,
  inDoorbell = false,
  openOnHover = false,
  decorative = false,
  className = "",
  triggerClassName = "",
  children,
}: {
  name?: string;
  email: string;
  verified: boolean;
  /** Someone the email was sent to, rather than its sender. */
  recipient?: boolean;
  actions: PersonCardActions;
  /** Blocks the address. Resolves once it is done. */
  onBlock?: (email: string) => Promise<void>;
  /** Add or remove the sender from Doorbell (who may notify). */
  onDoorbell?: (email: string) => void;
  inDoorbell?: boolean;
  openOnHover?: boolean;
  /** For the picture and address beside the name: clickable, but not extra keyboard stops. */
  decorative?: boolean;
  className?: string;
  triggerClassName?: string;
  children: React.ReactNode;
}) {
  const t = useTranslations("webmail");
  const ts = useTranslations("settings");
  const [open, setOpen] = useState<false | "hover" | "pinned">(false);
  const [own, setOwn] = useState(false);
  const [info, setInfo] = useState<Lookup | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOpen = open !== false;

  function clearTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => clearTimer, []);

  async function load() {
    const d = await fetch(`/api/contacts/lookup?email=${encodeURIComponent(email)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Lookup>) : null))
      .catch(() => null);
    if (d) setInfo(d);
  }

  function show(how: "hover" | "pinned") {
    clearTimer();
    if (!isOpen) {
      setOwn(actions.isOwn(email));
      void load();
    }
    setOpen(how);
  }

  // The card sits in the browser's top layer, so the reading pane can't cut it off.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const card = cardRef.current;
    const trigger = triggerRef.current;
    if (!card || !trigger) return;
    if (typeof card.showPopover === "function" && !card.matches(":popover-open")) card.showPopover();

    const place = () => {
      const r = trigger.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) return setOpen(false);
      const below = window.innerHeight - r.bottom - GAP - EDGE;
      const above = r.top - GAP - EDGE;
      card.style.maxHeight = "";
      const up = below < card.offsetHeight && above > below;
      card.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
      card.style.top = up ? "auto" : `${r.bottom + GAP}px`;
      card.style.bottom = up ? `${window.innerHeight - r.top + GAP}px` : "auto";
      const left = getComputedStyle(trigger).direction === "rtl" ? r.right - card.offsetWidth : r.left;
      card.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - card.offsetWidth - EDGE))}px`;
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && card.contains(e.target))) place();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // A click inside the email itself lands in its frame and only shows up here as lost focus.
    const onBlur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Escape closes the card only, not the email behind it.
      e.stopImmediatePropagation();
      e.preventDefault();
      if (card.contains(document.activeElement)) trigger.focus();
      setOpen(false);
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(card);
    window.addEventListener("resize", place);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [isOpen]);

  function closeThen(run: (email: string) => void) {
    setOpen(false);
    run(email);
  }

  async function saveContact() {
    setBusy(true);
    try {
      const res = await sendRequest("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name }),
      });
      if (await requestFailed(res, t("contactNotSaved"))) return;
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function unblock(id: string) {
    setBusy(true);
    try {
      const res = await sendRequest(`/api/settings/sender-lists?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (await requestFailed(res, t("changeNotSaved"))) return;
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function block() {
    if (!onBlock) return;
    setBusy(true);
    try {
      await onBlock(email);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const displayName = info?.contact?.name || name || email;
  const iconClass = "h-4 w-4 shrink-0 text-[var(--env-muted)]";

  return (
    <span
      ref={rootRef}
      className={`inline-flex min-w-0 max-w-full ${className}`}
      onMouseEnter={() => {
        clearTimer();
        if (openOnHover && !isOpen) timer.current = setTimeout(() => show("hover"), HOVER_DELAY_MS);
      }}
      onMouseLeave={() => {
        clearTimer();
        if (open === "hover") timer.current = setTimeout(() => setOpen(false), 200);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          clearTimer();
          if (open === "pinned") setOpen(false);
          else show("pinned");
        }}
        tabIndex={decorative ? -1 : undefined}
        aria-label={decorative ? t("aboutDisplayname", { displayName: name || email }) : undefined}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className={`min-w-0 max-w-full cursor-pointer text-start ${triggerClassName}`}
      >
        {children}
      </button>
      {isOpen && (
        <div
          ref={cardRef}
          popover="manual"
          role="dialog"
          aria-label={t("aboutDisplayname", { displayName })}
          className="zq-menu zq-menu-floating zinq-popover whitespace-normal text-start"
          style={{ width: 288, overflowY: "auto" }}
        >
          <div className="flex items-start gap-3 px-2 pt-1.5">
            <SenderAvatar name={name} email={email} verified={verified} className="h-10 w-10 shrink-0 text-[13px]" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold">{displayName}</div>
              {displayName !== email && (
                <div className="break-all text-[12.5px] text-[var(--env-muted)]">{email}</div>
              )}
              {info?.contact?.company && (
                <div className="truncate text-[12.5px] text-[var(--env-muted)]">{info.contact.company}</div>
              )}
              {info?.contact?.phone && (
                <a
                  href={`tel:${info.contact.phone.replace(/[^+\d]/g, "")}`}
                  className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[var(--env-muted)] hover:underline underline-offset-2"
                >
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{info.contact.phone}</span>
                </a>
              )}
            </div>
          </div>
          <div className="mt-2 px-2 text-[12px] text-[var(--env-muted)]">
            {!info
              ? t("loading2")
              : info.messageCount === 0
                ? t("noOtherEmailsFromThis")
                : info.lastAt
                  ? t("emailsFromAddressLastOn", { count: info.messageCount, date: showNumericDay(new Date(info.lastAt)) })
                  : t("emailsFromAddress", { count: info.messageCount })}
            {info && info.blockedBy.length > 0 && (
              <span className="block text-red-600 dark:text-red-400">
                {recipient ? t("blocked") : t("thisSenderIsBlocked")}
              </span>
            )}
            {!verified && !recipient && <span className="block">{t("thisSenderSAddressCould")}</span>}
          </div>
          <div className="mt-2 border-t border-[var(--env-card-border)] pt-1.5">
            <button type="button" className="zq-menu-item" onClick={() => closeThen(actions.onCompose)}>
              <Mail className={iconClass} />
              <span>{t("newMessage")}</span>
            </button>
            <button type="button" className="zq-menu-item" onClick={() => closeThen(actions.onSearch)}>
              <Search className={iconClass} />
              <span>{recipient ? t("emailsFromThisPerson") : t("emailsFromThisSender")}</span>
            </button>
            <button
              type="button"
              className="zq-menu-item"
              onClick={() => {
                void navigator.clipboard?.writeText(email);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check className={iconClass} /> : <Copy className={iconClass} />}
              <span>{copied ? t("copied") : t("copyAddress")}</span>
            </button>
            {onDoorbell && (
              <button
                type="button"
                className="zq-menu-item"
                onClick={() => onDoorbell(email)}
                title={t("doorbellSendersCanNotifyYou")}
              >
                <BellRing className={iconClass} />
                <span>{inDoorbell ? t("removeFromDoorbell") : t("addToDoorbell")}</span>
              </button>
            )}
            {info?.contact && (
              <button type="button" className="zq-menu-item" onClick={() => closeThen(actions.onEditContact)}>
                <Pencil className={iconClass} />
                <span>{t("editContact")}</span>
              </button>
            )}
            {info && !info.contact && !own && (
              <button type="button" className="zq-menu-item" onClick={() => void saveContact()} disabled={busy}>
                <UserPlus className={iconClass} />
                <span>{t("addToContacts")}</span>
              </button>
            )}
            {info && onBlock && !own && info.blockedBy.length === 0 && (
              <button type="button" className="zq-menu-item" onClick={() => void block()} disabled={busy}>
                <Ban className={iconClass} />
                <span>{t("block")}</span>
              </button>
            )}
            {onBlock &&
              info?.blockedBy.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="zq-menu-item"
                  onClick={() => void unblock(b.id)}
                  disabled={busy}
                >
                  <Ban className={iconClass} />
                  <span className="min-w-0 break-all">{ts("unblockEntry", { entry: b.entry })}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </span>
  );
}

/** How many people the "To" and "Cc" line names before the rest wait behind "+3". */
const SHOWN_RECIPIENTS = 3;

/** The "To: … · Cc: …" line, each address with its own card. */
export function RecipientLine({
  to,
  cc,
  verified,
  actions,
  onBlock,
}: {
  to: string[];
  cc: string[];
  /** Only for mail we sent: received mail can name anyone, so no company logos there. */
  verified: boolean;
  actions: PersonCardActions;
  onBlock?: (email: string) => Promise<void>;
}) {
  const t = useTranslations("webmail");
  const [all, setAll] = useState(false);
  const limit = all ? Infinity : SHOWN_RECIPIENTS;
  const shownTo = to.slice(0, limit);
  const shownCc = cc.slice(0, Math.max(0, limit - shownTo.length));
  const hidden = to.length + cc.length - shownTo.length - shownCc.length;

  const people = (emails: string[]) =>
    emails.map((email, i) => (
      <React.Fragment key={`${email}-${i}`}>
        {i > 0 && ", "}
        <SenderCard
          email={email}
          verified={verified}
          recipient
          actions={actions}
          onBlock={onBlock}
          className="align-bottom"
          triggerClassName="truncate hover:underline underline-offset-2"
        >
          {email}
        </SenderCard>
      </React.Fragment>
    ));
  // Each language puts its own words and punctuation around the addresses.
  const around = (text: string, emails: string[]) => {
    const [before, after = ""] = text.split("\n");
    return (
      <>
        {before}
        {people(emails)}
        {after}
      </>
    );
  };

  return (
    <div className="text-[12.5px] text-[var(--env-muted)]">
      {around(t("toJoin", { join: "\n" }), shownTo)}
      {shownCc.length > 0 && around(t("ccJoin", { join: "\n" }), shownCc)}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          aria-label={t("showMore")}
          title={t("showMore")}
          className="ms-1.5 rounded-full bg-[var(--env-row-hover)] px-1.5 text-[12px] font-medium hover:text-[var(--env-text)] cursor-pointer"
        >
          +{hidden}
        </button>
      )}
    </div>
  );
}
