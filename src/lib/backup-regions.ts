/**
 * Nightly backups by region (Zinq Cloud on PostgreSQL).
 *
 * A US team's records go only into the US backup, and an EU team's only into
 * the EU backup. Both are cut from the same moment of the database, so
 * together they are the whole database again:
 *
 *   - "both" tables hold Zinq's own settings and nothing about any team. They
 *     are in each backup, so either one can be restored by itself.
 *   - Every other row is in exactly one backup. The US backup takes the rows
 *     that belong to a US team, the EU backup takes all the others. A row
 *     that can't be tied to a team is therefore never lost and never sent to
 *     the US: it stays in the EU, where the server is.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DataRegion } from "./storage/blob";

const US_TEAMS = "SELECT id FROM organisations WHERE LOWER(TRIM(COALESCE(data_region, ''))) <> 'eu'";
const US_PEOPLE = `SELECT id FROM users WHERE COALESCE(NULLIF(org_id, ''), 'org-default') IN (${US_TEAMS})`;
const US_MAIL = `SELECT id FROM messages WHERE user_id IN (${US_PEOPLE})`;
const US_ALIASES = `SELECT id FROM aliases WHERE org_id IN (${US_TEAMS})`;
const US_DOMAINS = `SELECT LOWER(name) FROM domains WHERE org_id IN (${US_TEAMS})`;
const US_SCOPES = `SELECT 'org:' || id FROM organisations WHERE id IN (${US_TEAMS}) UNION ALL SELECT 'user:' || id FROM users WHERE id IN (${US_PEOPLE})`;

const team = `org_id IN (${US_TEAMS})`;
const person = `user_id IN (${US_PEOPLE})`;
const mail = `message_id IN (${US_MAIL})`;
const alias = `alias_id IN (${US_ALIASES})`;
const scope = `scope IN (${US_SCOPES})`;

/**
 * Where each table's rows go: "both", "eu", or the condition that is true for
 * a US team's row. A new table must be added here (tests/backup-regions.test.ts
 * fails until it is). Should one ever be missed, it goes to the EU backup.
 */
export const TABLE_REGIONS: Record<string, string> = {
  // Zinq's own settings. Nothing about a team or a person.
  free_control_seeds: "both",
  free_domains: "both",
  oauth_clients: "both",
  reserved_free_names: "both",
  schema_migrations: "both",
  sending_ips: "both",
  system_oneoff_tasks: "both",
  zinq_meta: "both",

  // Kept for all teams together, so a row can't be tied to one of them.
  creem_events: "eu",
  error_events: "eu",
  free_signup_blocks: "eu",
  image_cache: "eu",
  platform_audit_log: "eu",
  rate_limits: "eu",
  retired_addresses: "eu",
  signup_email_codes: "eu",
  suppressions: "eu",
  unclaimed_purchases: "eu",
  unclaimed_storage: "eu",
  uptime_checks: "eu",
  worker_jobs: "eu",

  organisations: `id IN (${US_TEAMS})`,
  users: `id IN (${US_PEOPLE})`,

  abuse_cases: team,
  account_deletions: team,
  address_requests: team,
  aliases: team,
  announcements: team,
  audit_logs: team,
  billing_alerts: team,
  calendar_shares: team,
  deleted_files: `${team} OR (org_id = '' AND data_region = 'us')`,
  dlp_rules: team,
  dmarc_reports: team,
  domains: team,
  forward_queue: team,
  gdpr_requests: team,
  mailbox_delegations: team,
  migration_jobs: team,
  org_billing: team,
  org_brand_look: team,
  org_branding: team,
  org_contacts: team,
  org_deletions: team,
  org_disclaimer_flags: team,
  org_invites: team,
  org_labels: team,
  org_mail_policies: team,
  org_password_policy: team,
  org_referrals: team,
  org_security: team,
  org_sending_pauses: team,
  org_signatures: team,
  org_size_addons: team,
  org_storage_addons: team,
  platform_org_notes: team,
  quarantined_messages: team,
  referral_refunds: team,
  retention_policies: team,
  scim_tokens: team,
  security_events: team,
  shared_inbox_settings: team,
  shared_inbox_templates: team,
  sso_configs: team,
  sso_requests: team,

  ai_cache: person,
  ai_usage: person,
  api_keys: person,
  app_passwords: person,
  auto_label_feedback: person,
  auto_reply_log: person,
  big_files: person,
  booking_entries: person,
  booking_log: person,
  booking_old_slugs: person,
  booking_pages: person,
  booking_types: person,
  calendar_events: person,
  calendar_invite_responses: person,
  calendar_reminders: person,
  calendars: person,
  contact_groups: person,
  contact_timezones: person,
  contacts: person,
  email_templates: person,
  follow_up_nudges: person,
  forwarding_verifications: person,
  imap_mailboxes: person,
  label_domain_history: person,
  labels: person,
  mail_rules: person,
  meeting_connections: person,
  messages: person,
  muted_threads: person,
  oauth_codes: person,
  oauth_tokens: person,
  outbound_send_log: person,
  outbound_spam_blocks: person,
  passkeys: person,
  password_reset_tokens: person,
  personal_plans: person,
  pgp_contact_keys: person,
  pgp_keys: person,
  pgp_settings: person,
  pinned_threads: person,
  platform_staff: person,
  privacy_report_sent: person,
  protected_messages: person,
  push_subscriptions: person,
  referral_codes: person,
  scheduled_messages: person,
  screener_decisions: person,
  screener_pending: person,
  sender_lists: person,
  sessions: person,
  tasks: person,
  throwaway_addresses: person,
  totp_recovery_codes: person,
  tracker_stats: person,
  unsubscribed_senders: person,
  user_avatars: person,
  user_preferences: person,
  user_recovery_phrases: person,
  user_security_flags: person,
  user_sending_pauses: person,
  user_signature_details: person,
  webhook_endpoints: person,
  zk_keys: person,
  zk_messages: person,
  zk_session_keys: person,
  zk_turning_off: person,

  attachments: mail,
  bounce_notices: mail,
  message_label_meta: mail,
  message_labels: mail,
  message_org_labels: mail,
  message_pgp: mail,
  message_piles: mail,
  message_sender_meta: mail,
  message_smime: mail,
  message_translations: mail,
  message_expiry: mail,
  message_unsubscribe_meta: mail,
  zk_attachments: mail,
  zk_snippets: mail,

  group_settings: alias,
  shared_inbox_member_roles: alias,
  shared_inbox_members: alias,
  shared_thread_notes: alias,
  shared_thread_presence: alias,
  shared_thread_state: alias,

  billing_notices: `subject_id IN (${US_TEAMS}) OR subject_id IN (${US_PEOPLE})`,
  contact_group_members: `group_id IN (SELECT id FROM contact_groups WHERE ${person})`,
  dmarc_report_records: `report_id IN (SELECT id FROM dmarc_reports WHERE ${team})`,
  domain_mailgun: `LOWER(domain_name) IN (${US_DOMAINS})`,
  domain_suppressions: `LOWER(sender_domain) IN (${US_DOMAINS})`,
  mail_events: `LOWER(sender_domain) IN (${US_DOMAINS})`,
  outbound_queue: `sender_user_id IN (${US_PEOPLE})`,
  outbound_send_hourly: scope,
  referral_rewards: `referred_org_id IN (${US_TEAMS})`,
  sending_resumes: scope,
  webhook_deliveries: `webhook_id IN (SELECT id FROM webhook_endpoints WHERE ${person})`,
};

/** The WHERE condition for one region's rows of a table. */
export function regionCondition(table: string, region: DataRegion): string {
  const rule = TABLE_REGIONS[table] ?? "eu";
  if (rule === "both") return "TRUE";
  if (rule === "eu") return region === "eu" ? "TRUE" : "FALSE";
  return `(${rule}) IS ${region === "us" ? "" : "NOT "}TRUE`;
}

export interface RegionTable {
  columns: string[];
  rows: number;
  sha256: string;
}

const name = (id: string) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) throw new Error(`Unexpected name in the database: ${id}`);
  return `"${id}"`;
};

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** One line per row: COPY writes a line break inside a value as \n. */
function countLines(file: string): number {
  let lines = 0;
  for (const byte of fs.readFileSync(file)) if (byte === 10) lines++;
  return lines;
}

function psql(databaseUrl: string, args: string[]): string {
  return execFileSync("psql", [databaseUrl, "--no-psqlrc", "--quiet", "--set=ON_ERROR_STOP=1", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    env: { ...process.env, ZINQ_DUMP_URL: databaseUrl },
    maxBuffer: 64 * 1024 * 1024,
  });
}

const COLUMNS = `SELECT c.table_name || ' ' || string_agg(c.column_name, ',' ORDER BY c.ordinal_position)
  FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
  WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER'
  GROUP BY c.table_name ORDER BY c.table_name`.replace(/\s+/g, " ");

function parseTables(list: string): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  for (const line of list.split("\n").filter(Boolean)) {
    const [table, columns] = line.split(" ");
    tables.set(table, columns.split(","));
  }
  return tables;
}

/**
 * Writes one folder per region: schema.sql, keys.sql and a file per table.
 * Everything is read in one read-only transaction, so both folders show the
 * same moment while the app keeps running.
 */
export function dumpRegions(
  databaseUrl: string,
  dirs: Record<DataRegion, string>
): Record<DataRegion, Record<string, RegionTable>> {
  for (let attempt = 1; ; attempt++) {
    const list = psql(databaseUrl, ["-At", "-c", COLUMNS]);
    const tables = parseTables(list);
    const unknown = [...tables.keys()].filter((t) => !TABLE_REGIONS[t]);
    if (unknown.length) {
      console.warn(`[Zinq Backup] tables without a region, kept in the EU backup only: ${unknown.join(", ")}`);
    }
    const out = (region: DataRegion, file: string) => path.join(dirs[region], file);
    const check = path.join(dirs.us, "tables.txt");
    const dump = (section: string, file: string) =>
      `\\! pg_dump --schema-only --section=${section} --no-owner --no-privileges --snapshot="$ZINQ_SNAPSHOT" --file='${file}' "$ZINQ_DUMP_URL"`;
    const script = [
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
      "SELECT pg_export_snapshot() AS zinq_snapshot \\gset",
      "\\setenv ZINQ_SNAPSHOT :zinq_snapshot",
      `\\copy (${COLUMNS}) TO '${check}'`,
      dump("pre-data", out("us", "schema.sql")),
      dump("post-data", out("us", "keys.sql")),
    ];
    for (const region of ["us", "eu"] as const) {
      fs.rmSync(path.join(dirs[region], "tables"), { recursive: true, force: true });
      fs.mkdirSync(path.join(dirs[region], "tables"), { recursive: true });
      for (const [table, columns] of tables) {
        script.push(
          `\\copy (SELECT ${columns.map(name).join(", ")} FROM ${name(table)} WHERE ${regionCondition(table, region)}) TO '${out(region, `tables/${table}`)}'`
        );
      }
    }
    script.push("COMMIT;");
    const scriptFile = path.join(dirs.us, "dump.psql");
    fs.writeFileSync(scriptFile, script.join("\n") + "\n");
    psql(databaseUrl, ["-f", scriptFile]);
    fs.rmSync(scriptFile);

    // A table or column added between the list and the copy: start again.
    const same = fs.readFileSync(check, "utf8") === list;
    fs.rmSync(check);
    if (!same) {
      if (attempt >= 3) throw new Error("The database changed shape while it was backed up");
      continue;
    }
    for (const file of ["schema.sql", "keys.sql"]) {
      const text = fs.existsSync(out("us", file)) ? fs.readFileSync(out("us", file), "utf8") : "";
      if (!text.includes("PostgreSQL database dump complete")) throw new Error(`pg_dump did not finish ${file}`);
      fs.copyFileSync(out("us", file), out("eu", file));
    }
    const describe = (region: DataRegion) =>
      Object.fromEntries(
        [...tables].map(([table, columns]) => {
          const file = out(region, `tables/${table}`);
          return [table, { columns, rows: countLines(file), sha256: sha256(file) }];
        })
      );
    return { us: describe("us"), eu: describe("eu") };
  }
}

/** What is wrong with an unpacked region backup. Empty when it is intact. */
export function checkRegionDump(dir: string, tables: Record<string, RegionTable>): string[] {
  const errors: string[] = [];
  for (const [table, info] of Object.entries(tables)) {
    const file = path.join(dir, "tables", table);
    if (!fs.existsSync(file)) errors.push(`Missing table: ${table}`);
    else if (sha256(file) !== info.sha256) errors.push(`Checksum mismatch for table ${table}`);
  }
  return errors;
}

/** How many teams of the other region the database holds now. */
export function countOtherTeams(databaseUrl: string, region: DataRegion): number {
  const exists = psql(databaseUrl, ["-At", "-c", "SELECT to_regclass('public.organisations') IS NOT NULL"]).trim();
  if (exists !== "t") return 0;
  const other = region === "us" ? "eu" : "us";
  return Number(psql(databaseUrl, ["-At", "-c", `SELECT COUNT(*) FROM organisations WHERE ${regionCondition("organisations", other)}`]).trim());
}

/**
 * Puts one or both region backups into the database, replacing what is there.
 * One transaction: the database is restored fully or left as it was.
 */
export function loadRegions(
  databaseUrl: string,
  parts: Array<{ dir: string; tables: Record<string, RegionTable> }>,
  workDir: string
): void {
  // The first (newest) backup brings the tables. The backup tool can be newer
  // than the database and write a setting that PostgreSQL 16 doesn't know.
  const sql = (file: string) =>
    fs.readFileSync(path.join(parts[0].dir, file), "utf8").replace(/^SET transaction_timeout = .*$/m, "");
  const lines = [
    `DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP TABLE public.%I CASCADE', t);
  END LOOP;
END $$;`,
    sql("schema.sql"),
  ];
  parts.forEach((part, i) => {
    for (const [table, info] of Object.entries(part.tables)) {
      if (!parts[0].tables[table]) throw new Error(`The two backups don't have the same tables (${table})`);
      if (i > 0 && TABLE_REGIONS[table] === "both") continue;
      lines.push(
        `\\copy public.${name(table)} (${info.columns.map(name).join(", ")}) FROM '${path.join(part.dir, "tables", table)}'`
      );
    }
  });
  lines.push(sql("keys.sql"));
  const file = path.join(workDir, "restore.sql");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  try {
    psql(databaseUrl, ["--single-transaction", "--output=/dev/null", "-f", file]);
  } finally {
    fs.rmSync(file, { force: true });
  }
}
