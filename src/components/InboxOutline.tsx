"use client";

import React from "react";
import { useLocale, useTranslations } from "next-intl";
import { localeDir } from "@/i18n/locales";

/**
 * Loading outlines of the inbox. Every size here copies the real part in
 * WebmailApp, so nothing moves when the real one takes its place: change them
 * together. `data-inbox-*` comes from inbox-boot.ts (on <html>) or, inside the
 * open app, from the element around InboxRowsOutline.
 */

/** Enough rows to fill a tall screen; the rest is cut off. */
const ROWS = Array.from({ length: 40 }, (_, i) => i);
const SENDER_WIDTHS = ["w-28", "w-36", "w-24", "w-32", "w-20"];
const SUBJECT_WIDTHS = ["w-11/12", "w-3/4", "w-5/6", "w-2/3"];

export function InboxRowsOutline() {
  return (
    <div aria-hidden className="zq-outline h-full overflow-hidden text-[var(--env-text)]">
      <div className="px-3 pt-2 pb-0.5 text-[12px]">
        <span className="zq-outline-bar inline-block h-2.5 w-14" />
      </div>
      {ROWS.map((i) => (
        <div
          key={i}
          className="mb-0.5 px-3 py-2.5 flex items-center gap-3 in-data-inbox-wide:py-2 in-data-inbox-dense:!py-1.5"
        >
          <span className="zq-outline-bar size-8 shrink-0 !rounded-full in-data-inbox-dense:size-5 in-data-inbox-dense:!rounded-md" />
          <div className="flex-1 min-w-0 md:in-data-inbox-wide:grid md:in-data-inbox-wide:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto] md:in-data-inbox-wide:items-center md:in-data-inbox-wide:gap-x-6">
            <div className="h-5 flex items-center justify-between gap-2 md:in-data-inbox-wide:contents">
              <span className={`zq-outline-bar h-3 ${SENDER_WIDTHS[i % SENDER_WIDTHS.length]}`} />
              <span className="zq-outline-bar h-2.5 w-10 shrink-0 md:in-data-inbox-wide:col-start-3 md:in-data-inbox-wide:row-start-1 md:in-data-inbox-wide:me-4" />
            </div>
            <div className="h-5 mt-0.5 flex items-center md:in-data-inbox-wide:mt-0 md:in-data-inbox-wide:col-start-2 md:in-data-inbox-wide:row-start-1">
              <span className={`zq-outline-bar h-3 ${SUBJECT_WIDTHS[i % SUBJECT_WIDTHS.length]}`} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

const card = { backgroundColor: "var(--env-card-bg)", boxShadow: "var(--sl-shadow-soft)" };
const FOLDER_WIDTHS = ["w-14", "w-16", "w-12", "w-14", "w-20", "w-16", "w-12", "w-14", "w-24"];

function Outline() {
  const t = useTranslations("webmail");
  return (
    <div
      aria-hidden
      dir={localeDir(useLocale())}
      style={{
        backgroundColor: "var(--env-sidebar-bg)",
        color: "var(--env-sidebar-fg)",
        zoom: "var(--zq-outline-zoom, 1)",
        height: "calc(100dvh / var(--zq-outline-zoom, 1))",
      }}
      className="hidden in-data-inbox-known:flex flex-col overflow-hidden"
    >
      <header className="h-14 in-data-inbox-dense:h-12 shrink-0 flex items-center gap-2 px-4">
        <div className="flex items-center gap-1 lg:w-55 shrink-0">
          <span className="size-9 shrink-0 flex items-center justify-center">
            <span className="zq-outline-bar size-[18px]" />
          </span>
          <span className="zq-outline-bar !rounded-full size-9 shrink-0 hidden lg:in-data-inbox-left-hidden:block" />
          <span className="contents in-data-inbox-company:hidden">
            <img src="/zinq-logo.svg" alt="" className="h-7 w-auto hidden sm:block dark:sm:hidden" />
            <img src="/zinq-logo-dark.svg" alt="" className="h-7 w-auto hidden dark:sm:block" />
          </span>
          <span className="zq-outline-bar h-7 w-28 hidden sm:in-data-inbox-company:block" />
        </div>
        <div
          style={{ backgroundColor: "color-mix(in oklab, var(--sl-card, var(--env-card-bg)) 82%, transparent)", boxShadow: "var(--sl-shadow-soft)" }}
          className="h-10 in-data-inbox-dense:h-9 min-w-0 max-w-2xl flex-1 flex items-center rounded-full pl-4"
        >
          <span className="zq-outline-bar h-3 w-24" />
        </div>
        <div className="flex items-center gap-1 ml-auto">
          <span className="size-9 flex items-center justify-center">
            <span className="zq-outline-bar size-[18px]" />
          </span>
          <span className="size-8 hidden lg:flex items-center justify-center">
            <span className="zq-outline-bar size-4" />
          </span>
          <span className="h-10 flex items-center gap-2.5 ps-1 md:ps-3 pe-1">
            <span className="zq-outline-bar h-3 w-24 hidden md:block" />
            <span className="zq-outline-bar !rounded-full size-8" />
          </span>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* The hidden words keep the menu as wide as it will be in this language. */}
        <div className="hidden md:flex lg:in-data-inbox-left-hidden:hidden w-max min-w-16 max-w-[6.25rem] text-center py-2 in-data-inbox-dense:py-1 shrink-0 flex-col gap-0.5 pl-1.5">
          {(["mail", "calendar", "booking", "contacts", "settings"] as const).map((key) => (
            <div key={key} className="flex min-w-14 flex-col items-center gap-1 py-1 text-[12px] font-medium last:mt-auto">
              <span className="flex h-8 w-12 items-center justify-center">
                <span className="zq-outline-bar size-[18px]" />
              </span>
              <span className="zq-outline-word">{t(key)}</span>
            </div>
          ))}
        </div>

        <div className="hidden lg:flex lg:in-data-inbox-left-hidden:hidden w-60 px-4 pb-4 flex-col shrink-0">
          <div className="pb-3 in-data-inbox-dense:pb-2">
            <div className="zq-outline-bar !rounded-2xl h-10 in-data-inbox-dense:h-9" />
          </div>
          <div className="px-2 space-y-px">
            {FOLDER_WIDTHS.map((width, i) => (
              <div key={i} className="h-8 in-data-inbox-dense:h-7 px-3 flex items-center gap-3 in-data-inbox-dense:gap-2.5">
                <span className="zq-outline-bar size-4 shrink-0" />
                <span className={`zq-outline-bar h-3 ${width}`} />
              </div>
            ))}
          </div>
        </div>

        <div className="flex-1 min-w-0 flex gap-3 mx-3 mb-3 lg:ml-0">
          <div
            style={card}
            className="flex flex-col min-w-0 overflow-hidden rounded-3xl text-[var(--env-text)] w-full md:w-80 xl:w-100 shrink-0 md:in-data-inbox-wide:w-full xl:in-data-inbox-wide:w-full md:in-data-inbox-wide:shrink"
          >
            <div className="h-13 in-data-inbox-dense:h-11 px-3 shrink-0 flex items-center gap-2">
              <span className="size-7 flex items-center justify-center">
                <span className="zq-outline-bar size-4" />
              </span>
              <span className="zq-outline-bar h-4 w-20" />
              <span className="zq-outline-bar size-4 ml-auto mr-1.5" />
            </div>
            <div
              style={{ backgroundColor: "var(--sl-muted, var(--env-row-hover))" }}
              className="mx-3 mb-1.5 h-8 w-56 shrink-0 rounded-full in-data-inbox-no-tabs:hidden"
            />
            <div className="flex-1 min-h-0 overflow-hidden px-2">
              <InboxRowsOutline />
            </div>
          </div>
          <div style={card} className="hidden md:block md:in-data-inbox-wide:hidden flex-1 min-w-0 rounded-3xl" />
        </div>
      </div>

      <div
        style={{ backgroundColor: "var(--env-card-bg)", borderColor: "var(--env-card-border)" }}
        className="md:hidden fixed inset-x-0 bottom-0 border-t flex items-center justify-around px-2 py-1"
      >
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className="flex-1 min-h-[48px] flex flex-col items-center justify-center gap-1.5">
            <span className="zq-outline-bar size-5" />
            <span className="zq-outline-bar h-2 w-10" />
          </span>
        ))}
      </div>
    </div>
  );
}

/** What "/" shows until the session is known: the inbox outline, or just the mark for someone not signed in here. */
export function InboxLoading() {
  const t = useTranslations("webmail");
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <Outline />
      <div
        style={{ backgroundColor: "var(--env-canvas-bg)" }}
        className="min-h-dvh flex items-center justify-center in-data-inbox-known:hidden"
      >
        <img src="/zinq-mark.svg" alt="" className="zq-outline h-9 w-9" />
      </div>
    </div>
  );
}
