import { beginWork, drain, isDraining } from "../lib/shutdown";
import { pruneZkSessionSecrets, sealPendingMessages } from "../lib/crypto/zk";
import { processDueReminders, startStoredReminders } from "../lib/calendar/reminders";
import { getDb } from "../lib/db";
import { processDueFollowUpNudges } from "../lib/mail/followups";
import { processDueBookingReminders } from "../lib/calendar/booking-emails";
import {
  processNextJobs,
  registerJobHandler,
} from "../lib/jobs/worker-queue";
import {
  processDueScheduledMessages,
  unsnoozeDueMessages,
} from "../lib/mail/scheduler";
import { processOutboundQueue } from "../lib/mail/outbound-queue";
import { advanceAllIpWarmups } from "../lib/mail/ip-pools";
import { evaluateOrgUsageAlerts } from "../lib/cloud/billing-alerts";
import { scanForAbuseSignals } from "../lib/cloud/abuse";
import { runUptimeChecks } from "../lib/monitoring/uptime";
import { captureException } from "../lib/monitoring/sentry";
import { purgeDueAccountDeletions } from "../lib/account/deletion";
import { purgeDueOrgDeletions } from "../lib/account/org-deletion";
import { mayErasePlanEnded, schedulePlanEndedErasures } from "../lib/account/plan-ended";
import { verifyPendingStoredMail } from "../lib/mail/stored-auth";
import { runRetentionSweep } from "../lib/mail/retention-sweep";
import { runFolderSweep, runQuarantineSweep } from "../lib/mail/folder-sweep";
import { removeMailgunDomain } from "../lib/mail/mailgun-domains";
import { runBillingNoticeSweep } from "../lib/billing/notices";
import { runPrivacyReportSweep } from "../lib/mail/privacy-report-email";
import { expireUnpaidPersonalPlans } from "../lib/free/personal";
import { sweepSizeAddons } from "../lib/cloud/size-addons";
import { sweepStorageAddons } from "../lib/cloud/storage-addon";
import { sweepMailboxLimits } from "../lib/cloud/storage-limits";
import { isCloudEdition } from "../lib/edition";

function registerBuiltinHandlers() {
  registerJobHandler("scheduled_send", async () => {
    const sent = await processDueScheduledMessages(25);
    return { sent };
  });

  registerJobHandler("outbound_retry", async () => {
    const db = getDb();
    return processOutboundQueue({ db, limit: 20 });
  });

  registerJobHandler("ip_warmup_advance", () => {
    return advanceAllIpWarmups();
  });

  registerJobHandler("usage_alerts", () => {
    return evaluateOrgUsageAlerts();
  });

  registerJobHandler("abuse_scan", () => {
    return scanForAbuseSignals();
  });

  registerJobHandler("uptime_check", () => {
    return runUptimeChecks();
  });

  registerJobHandler("account_purge", () => {
    return purgeDueAccountDeletions(getDb());
  });

  registerJobHandler("org_purge", () => {
    return purgeDueOrgDeletions(getDb(), new Date(), removeMailgunDomain, mayErasePlanEnded);
  });

  registerJobHandler("billing_notices", () => {
    return runBillingNoticeSweep(getDb());
  });
}

// In Docker the web and mail containers already run the outbound queue,
// scheduled sends and housekeeping. A worker next to them sets
// ZINQ_WORKER_MAINTENANCE_ONLY=true so it only does the jobs nobody else
// does, instead of racing them for the same mail.
const MAINTENANCE_ONLY = process.env.ZINQ_WORKER_MAINTENANCE_ONLY === "true";

async function runStep(name: string, fn: () => unknown): Promise<void> {
  // An update is stopping this worker: the new one picks up the remaining steps.
  if (isDraining()) return;
  try {
    await fn();
  } catch (err) {
    console.error(`[Zinq Worker] ${name} failed:`, err);
    await captureException(err, { source: "worker", context: { step: name } });
  }
}

async function main() {
  getDb();
  registerBuiltinHandlers();

  const workerId = `zinq-worker-${process.pid}`;
  console.log(
    `[Zinq Worker] Started (${workerId})${MAINTENANCE_ONLY ? " in maintenance-only mode" : ""}`
  );

  let tickCount = 0;
  let running = false;

  // Finish the step that is running (it may be sending an email), then stop.
  process.once("SIGTERM", () => {
    void drain(45_000).then(() => process.exit(0));
  });

  const tick = async () => {
    // A slow tick (big abuse scan, slow database) must not overlap the next.
    if (running || isDraining()) return;
    running = true;
    const finished = beginWork();
    tickCount++;
    try {
      await runStep("jobs", () => processNextJobs(20, workerId));
      // Zero-knowledge mailboxes: lock any stored mail that is still readable.
      await runStep("zero-knowledge sealing", () => sealPendingMessages(getDb(), 50));
      // Imported mail: find out which senders are real, so they get their logo.
      await runStep("imported mail senders", () => verifyPendingStoredMail(getDb()));
      if (tickCount === 1) await runStep("stored event reminders", () => startStoredReminders(getDb()));
      await runStep("event reminders", () => processDueReminders(getDb()));
      if (!MAINTENANCE_ONLY) {
        await runStep("unsnooze", () => unsnoozeDueMessages());
        await runStep("follow-up nudges", () => processDueFollowUpNudges(getDb()));
        await runStep("scheduled sends", () => processDueScheduledMessages(20));
        await runStep("outbound queue", () =>
          processOutboundQueue({ db: getDb(), limit: 10 })
        );
      }

      // Every ~60s (12 * 5s) run maintenance checks. Each one runs on its own
      // so a failure in one doesn't skip the others.
      if (tickCount % 12 === 1) {
        await runStep("ip warm-up", () => advanceAllIpWarmups());
        await runStep("usage alerts", () => evaluateOrgUsageAlerts());
        await runStep("abuse scan", () => scanForAbuseSignals());
        await runStep("uptime", () => runUptimeChecks());
        await runStep("booking reminders", () => processDueBookingReminders(getDb()));
      }
      // Every ~10 minutes: look for new phishing lists (downloads at most every six hours).
      if (tickCount % 120 === 1) {
        await runStep("link lists", async () => {
          const { refreshLinkLists } = await import("../lib/mail/link-lists");
          if ((await refreshLinkLists()) === "updated") console.log("[Zinq Worker] phishing link lists updated");
        });
      }
      // Once a day: delete old spam examples.
      if (tickCount % 17280 === 1) {
        await runStep("spam examples", async () => {
          const { pruneTrappedMail } = await import("../lib/mail/spam-traps");
          await pruneTrappedMail();
        });
      }
      // Every ~10 minutes: purge accounts whose grace period is over.
      if (tickCount % 120 === 1) {
        await runStep("account purge", () => purgeDueAccountDeletions(getDb()));
        await runStep("zero-knowledge sessions", () => pruneZkSessionSecrets(getDb()));
        // Expired big-file links free the sender's storage.
        await runStep("big-file cleanup", async () => {
          const { cleanupBigFiles } = await import("../lib/mail/big-files");
          const { getBlobStorage } = await import("../lib/storage/blob");
          await cleanupBigFiles(getDb(), getBlobStorage());
        });
        // Expired password-protected emails are deleted.
        await runStep("protected-mail cleanup", async () => {
          const { cleanupProtectedMessages } = await import("../lib/mail/protected-mail");
          const { getBlobStorage } = await import("../lib/storage/blob");
          await cleanupProtectedMessages(getDb(), getBlobStorage());
        });
        // Companies that turned on automatic deletion of old mail.
        await runStep("old mail", () => runRetentionSweep(getDb()));
        // Email that has been in Trash, Spam or quarantine for 30 days.
        await runStep("trash and spam", async () => {
          const deleted = await runFolderSweep(getDb());
          if (deleted) console.log(`[Zinq Worker] trash and spam: ${deleted} emails deleted after 30 days`);
        });
        await runStep("quarantine", async () => {
          const deleted = await runQuarantineSweep(getDb());
          if (deleted) console.log(`[Zinq Worker] quarantine: ${deleted} entries deleted after 30 days`);
        });
        await runStep("org purge", () =>
          purgeDueOrgDeletions(getDb(), new Date(), removeMailgunDomain, mayErasePlanEnded)
        );
      }
      // Once a day: erase files deleted 29 days ago, with their old versions.
      if (tickCount % 17280 === 1) {
        await runStep("deleted files", async () => {
          const { eraseDeletedFiles } = await import("../lib/storage/deleted-files");
          const r = await eraseDeletedFiles(getDb());
          if (r.recorded || r.erased || r.kept || r.failed) {
            console.log(`[Zinq Storage] deleted files: ${r.recorded} newly listed, ${r.erased} erased, ${r.kept} still in use, ${r.failed} to retry`);
          }
        });
      }
      // Every hour in the first week of a month: monthly privacy emails (each sent once).
      if (tickCount % 720 === 1) {
        await runStep("privacy reports", () => runPrivacyReportSweep(getDb()));
      }
      // Every hour: billing emails (each one is sent once, so repeats are safe).
      if (isCloudEdition() && tickCount % 720 === 1) {
        await runStep("billing notices", () => runBillingNoticeSweep(getDb()));
        await runStep("ended plans", () => schedulePlanEndedErasures(getDb()));
        await runStep("extra storage of ended plans", () => sweepStorageAddons(getDb()));
        await runStep("extra mailboxes and domains of ended plans", () => sweepSizeAddons(getDb()));
        await runStep("mailbox limits", () => sweepMailboxLimits(getDb()));
        await runStep("gifted Personal expiry", () => expireUnpaidPersonalPlans(getDb()));
      }
    } finally {
      running = false;
      finished();
    }
  };

  await tick();
  setInterval(() => {
    void tick();
  }, 5000);
}

main().catch((err) => {
  console.error("[Zinq Worker] Fatal:", err);
  process.exit(1);
});
