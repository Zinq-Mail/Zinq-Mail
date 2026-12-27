"use client";

import { showDayTime } from "@/lib/date-display";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import type { UserPreferences } from "@/lib/settings/preferences";
import { SettingCard, SettingRow, ToggleSwitch } from "./SettingsUi";

interface SecurityEventItem {
  id: string;
  type: string;
  ip: string;
  user_agent: string;
  detail: string;
  created_at: string;
  actor_email?: string;
}

const EVENT_LABELS: Record<string, string> = {
  "login.success": "Signed in",
  "login.passkey": "Signed in with a passkey",
  "login.failed": "Failed sign-in attempt",
  "login.new_device": "Sign-in from a new device",
  "login.blocked_ip": "Sign-in blocked (network not allowed)",
  "password.changed": "Password changed",
  "2fa.enabled": "Two-factor authentication turned on",
  "recovery_email.changed": "Recovery email changed",
  "2fa.disabled": "Two-factor authentication turned off",
  "passkey.added": "Passkey added",
  "passkey.removed": "Passkey removed",
  "app_password.created": "App password created",
  "app_password.revoked": "App password revoked",
  "session.revoked": "Signed out a device",
  "org.require_2fa": "Organisation 2FA requirement changed",
  "org.ip_allowlist": "Organisation IP allowlist changed",
  "org.password_policy": "Organisation password rules changed",
  "account.deletion_scheduled": "Account deletion requested",
  "account.deletion_cancelled": "Account deletion cancelled",
  "delegation.granted": "Mailbox access given",
  "delegation.removed": "Mailbox access removed",
  "support.action": "Change made by Zinq Mail support",
  "org.deletion_scheduled": "Organisation deletion requested",
  "org.deletion_cancelled": "Organisation deletion cancelled",
  "pgp.enabled": "PGP encryption turned on",
  "zk.enabled": "Zero-knowledge encryption turned on",
  "zk.key_updated": "Encryption key re-locked with the current password",
  "zk.disabled": "Zero-knowledge encryption turned off",
  "pgp.disabled": "PGP encryption turned off",
  "pgp.key_exported": "PGP private key downloaded",
  "mail.legal_export": "Mailbox copied by an owner for a legal hold",
};

const EVENT_LABEL_KEYS: Record<string, string> = {
  "login.success": "eventLoginSuccess",
  "login.passkey": "eventLoginPasskey",
  "login.failed": "eventLoginFailed",
  "login.new_device": "eventLoginNewDevice",
  "login.blocked_ip": "eventLoginBlockedIp",
  "password.changed": "eventPasswordChanged",
  "2fa.enabled": "event2faEnabled",
  "recovery_email.changed": "eventRecoveryEmailChanged",
  "2fa.disabled": "event2faDisabled",
  "passkey.added": "eventPasskeyAdded",
  "passkey.removed": "eventPasskeyRemoved",
  "app_password.created": "eventAppPasswordCreated",
  "app_password.revoked": "eventAppPasswordRevoked",
  "session.revoked": "eventSessionRevoked",
  "org.require_2fa": "eventOrgRequire2fa",
  "org.ip_allowlist": "eventOrgIpAllowlist",
  "org.password_policy": "eventOrgPasswordPolicy",
  "account.deletion_scheduled": "eventAccountDeletionScheduled",
  "account.deletion_cancelled": "eventAccountDeletionCancelled",
  "delegation.granted": "eventDelegationGranted",
  "delegation.removed": "eventDelegationRemoved",
  "support.action": "eventSupportAction",
  "org.deletion_scheduled": "eventOrgDeletionScheduled",
  "org.deletion_cancelled": "eventOrgDeletionCancelled",
  "pgp.enabled": "eventPgpEnabled",
  "zk.enabled": "eventZkEnabled",
  "zk.key_updated": "eventZkKeyUpdated",
  "zk.disabled": "eventZkDisabled",
  "pgp.disabled": "eventPgpDisabled",
  "pgp.key_exported": "eventPgpKeyExported",
  "mail.legal_export": "eventMailLegalExport",
};

export function eventLabel(type: string, t?: (key: string) => string): string {
  const key = EVENT_LABEL_KEYS[type];
  if (t && key) return t(key);
  return EVENT_LABELS[type] || type;
}

export function formatEventTime(value: string, locale?: string): string {
  const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? value : showDayTime(d, undefined, undefined, locale);
}

export function isWarningEvent(type: string): boolean {
  return type === "login.failed" || type === "login.blocked_ip" || type === "login.new_device" || type === "2fa.disabled";
}

export function SecurityExtras({
  part,
  prefs,
  onPrefsChange,
}: {
  part: "alerts" | "log";
  prefs: UserPreferences;
  onPrefsChange: (patch: Partial<UserPreferences>) => void;
}) {
  const t = useTranslations("settings");
  const locale = useLocale();
  const [events, setEvents] = useState<SecurityEventItem[]>([]);
  const [orgRequires2fa, setOrgRequires2fa] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    const e = await fetch("/api/settings/security-log").then((r) => (r.ok ? r.json() : null));
    if (e?.events) setEvents(e.events);
    if (e) setOrgRequires2fa(Boolean(e.orgRequires2fa));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const visibleEvents = showAll ? events : events.slice(0, 6);

  if (part === "log") {
    return (
      <>
      <SettingCard
        title={t("securityLog")}
        description={t("signInsAndSecurityChanges")}
      >
        <div className="py-2">
          {events.length === 0 && <p className="text-xs text-[var(--env-muted)]">{t("nothingRecordedYet")}</p>}
          {visibleEvents.map((e) => (
            <div
              key={e.id}
              className="py-2 flex items-start justify-between gap-3 border-b border-[var(--env-card-border)] last:border-b-0"
            >
              <div className="min-w-0">
                <div className={`text-xs font-medium ${isWarningEvent(e.type) ? "text-amber-700 dark:text-amber-400" : ""}`}>
                  {eventLabel(e.type, t as unknown as (key: string) => string)}
                  {e.detail ? <span className="font-normal text-[var(--env-muted)]"> · {e.detail}</span> : null}
                </div>
                <div className="text-xs tabular-nums text-[var(--env-muted)] truncate">
                  {e.ip || t("unknownIp")}
                </div>
              </div>
              <time className="text-xs text-[var(--env-muted)] shrink-0">{formatEventTime(e.created_at, locale)}</time>
            </div>
          ))}
          {events.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="mt-2 text-xs font-medium underline cursor-pointer"
            >
              {showAll ? t("showLess") : t("showAllLength", { length: events.length })}
            </button>
          )}
        </div>
      </SettingCard>
      </>
    );
  }

  return (
    <>
      {orgRequires2fa && (
        <div className="rounded-lg border border-[var(--env-card-border)] p-3 text-xs">{t("yourOrganisationRequiresTwoFactor")}</div>
      )}

      <SettingCard
        title={t("signInAlerts")}
        description={t("getAnAlertInYour")}
      >
        <SettingRow label={t("alertMeAboutNewSign")} htmlFor="login-alerts-toggle">
          <ToggleSwitch
            id="login-alerts-toggle"
            checked={prefs.loginAlerts}
            onChange={(v) => onPrefsChange({ loginAlerts: v })}
            label={t("alertMeAboutNewSign")}
          />
        </SettingRow>
      </SettingCard>

    </>
  );
}
