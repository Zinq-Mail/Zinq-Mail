"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ActionButton, Notice, fieldClass } from "./settings/SettingsUi";
import { sendRequest } from "@/lib/client-request";

export interface BillingContactInfo {
  email: string;
  /** The owner's recovery email, when it is a different address. */
  suggestion: string | null;
}

/** Billing page: where receipts and plan notices go, and what the payment page fills in. */
export function BillingEmailCard({ contact, onNotify }: { contact: BillingContactInfo; onNotify: (message: string) => void }) {
  const t = useTranslations("billing");
  const ts = useTranslations("settings");
  const [current, setCurrent] = useState(contact);
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receiptsKept, setReceiptsKept] = useState(false);

  async function call(method: "POST" | "PUT", body: { email: string; code?: string }) {
    setBusy(true);
    setError("");
    try {
      const res = await sendRequest("/api/cloud/billing/contact", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) return data;
      setError(data.error || ts("somethingWentWrongTryAgain"));
      return null;
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setEditing(false);
    setCodeSent(false);
    setEmail("");
    setCode("");
    setError("");
  }

  async function save(address: string, withCode?: string) {
    const data = await call("PUT", { email: address, code: withCode });
    if (!data) return;
    setCurrent({ email: data.email, suggestion: data.suggestion });
    setReceiptsKept(!data.receiptsMoved);
    close();
    onNotify(t("billingEmailChanged"));
  }

  async function sendCode() {
    const data = await call("POST", { email: email.trim() });
    if (data?.proven) return save(email.trim());
    if (data) {
      setCodeSent(true);
      setCode("");
    }
  }

  return (
    <div className="rounded-2xl border border-[var(--env-card-border)] bg-[var(--env-card-bg)] p-5 text-sm">
      <h2 className="text-sm font-bold">{t("billingEmail")}</h2>
      <p className="mt-1 text-xs text-[var(--env-muted)]">
        {t("billingEmailNote")}
      </p>
      {!editing ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-all font-medium">{current.email}</span>
          <div className="flex flex-wrap gap-2">
            {current.suggestion && (
              <ActionButton disabled={busy} onClick={() => void save(current.suggestion!)} className="max-w-full">
                <span className="truncate">{t("useBillingAddress", { email: current.suggestion })}</span>
              </ActionButton>
            )}
            <ActionButton disabled={busy} onClick={() => { setError(""); setEditing(true); }}>{ts("change")}</ActionButton>
          </div>
        </div>
      ) : (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void (codeSent ? save(email.trim(), code.trim()) : sendCode());
          }}
        >
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              autoFocus
              disabled={codeSent}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="billing@example.com"
              aria-label={t("newBillingEmail")}
              className={`${fieldClass} w-full sm:w-72`}
            />
            {codeSent && (
              <input
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={ts("n6DigitCode")}
                aria-label={ts("verificationCode")}
                className={`${fieldClass} w-full tabular-nums sm:w-36`}
              />
            )}
          </div>
          {codeSent && (
            <p className="text-xs text-[var(--env-muted)]">
              {ts("weSentACodeTo", { trim: email.trim() })}{" "}
              <button type="button" onClick={() => void sendCode()} disabled={busy} className="cursor-pointer underline">{ts("sendANewCode")}</button>
            </p>
          )}
          <div className="flex gap-2">
            <ActionButton type="submit" variant="primary" disabled={busy}>
              {busy ? ts("pleaseWait") : codeSent ? ts("verify") : ts("sendCode")}
            </ActionButton>
            <ActionButton onClick={close} disabled={busy}>{ts("cancel")}</ActionButton>
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>}
      {receiptsKept && (
        <Notice tone="warn" className="mt-3">
          {t("receiptsStayAtOld")}
        </Notice>
      )}
    </div>
  );
}
