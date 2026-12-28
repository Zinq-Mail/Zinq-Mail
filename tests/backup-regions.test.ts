import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TABLE_REGIONS, regionCondition } from "../src/lib/backup-regions";
import { createRegionBackups, restoreRegionBackups, verifyBackup } from "../src/lib/backup";
import { runMigrations } from "../src/lib/migrations";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { PostgresAdapter, PostgresSyncDb } from "../src/lib/storage/postgres-adapter";

const ROOT = path.join(__dirname, "..");

test("every table Zinq creates is sorted into a backup region", () => {
  const files = ["src", "ee"].flatMap((dir) =>
    fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => path.join(ROOT, dir, f))
  );
  const missing = new Set<string>();
  for (const file of files) {
    for (const [, table] of fs.readFileSync(file, "utf8").matchAll(/CREATE TABLE(?: IF NOT EXISTS)? ([a-z_]+)/g)) {
      if (!TABLE_REGIONS[table]) missing.add(table);
    }
  }
  assert.deepEqual([...missing], [], "add these to TABLE_REGIONS in src/lib/backup-regions.ts");
});

/** Two teams, one per region. Everything a team owns carries its mark. */
function seedTeams(run: (sql: string, ...params: unknown[]) => void) {
  for (const [region, mark] of [["us", "USTEAM"], ["eu", "EUTEAM"]]) {
    run("INSERT INTO organisations (id, name, slug, data_region) VALUES (?, ?, ?, ?)", `org-${mark}`, mark, mark, region);
    run(
      "INSERT INTO domains (id, org_id, name, dkim_selector, dkim_public_key, dkim_private_key, verified) VALUES (?, ?, ?, 'z', 'pub', ?, 1)",
      `dom-${mark}`, `org-${mark}`, `${mark.toLowerCase()}.dev`, mark
    );
    run("INSERT INTO users (id, org_id, email, name, password_hash, domain_id) VALUES (?, ?, ?, ?, 'x', ?)", `u-${mark}`, `org-${mark}`, `a@${mark}.dev`, mark, `dom-${mark}`);
    run(
      "INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, subject, snippet, text_body, html_body) VALUES (?, ?, 't', 'inbox', 'x@y.dev', '', '[]', ?, '', ?, '')",
      `m-${mark}`, `u-${mark}`, mark, `${mark}\ttab\nline \\N \\. back\\slash "quote" 'single' é 日本 😀\r\n\\.\n`
    );
    run("INSERT INTO attachments (id, message_id, filename, content_type, size, content_base64) VALUES (?, ?, ?, 'a/b', 1, '')", `a-${mark}`, `m-${mark}`, mark);
  }
}

test("each row goes to exactly one region, and an unknown table or owner stays in the EU", () => {
  const db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  seedTeams((sql, ...p) => void db.prepare(sql).run(...(p as string[])));
  db.exec("PRAGMA foreign_keys = OFF; INSERT INTO webhook_endpoints (id, user_id, org_id, url, secret) VALUES ('w', 'gone', 'gone', 'u', 's')");
  const count = (table: string, where: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map((t) => t.name)
    .filter((t) => TABLE_REGIONS[t] && TABLE_REGIONS[t] !== "both");
  assert.ok(tables.length > 30);
  for (const table of tables) {
    assert.equal(count(table, regionCondition(table, "us")) + count(table, regionCondition(table, "eu")), count(table, "TRUE"), table);
  }
  for (const table of ["organisations", "users", "messages", "attachments", "domains"]) {
    assert.equal(count(table, regionCondition(table, "us")), table === "organisations" ? count(table, "data_region <> 'eu'") : 1, table);
  }
  assert.equal(count("webhook_endpoints", regionCondition("webhook_endpoints", "eu")), 1);
  assert.equal(regionCondition("a_new_table", "us"), "FALSE");
  assert.equal(regionCondition("a_new_table", "eu"), "TRUE");
});

const PG = process.env.ZINQ_TEST_PG_URL || "";

test("US and EU backups on PostgreSQL: no mixing, and together the whole database", { skip: PG ? false : "ZINQ_TEST_PG_URL is not set" }, () => {
  const sql = (url: string, q: string) => execFileSync("psql", [url, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const dbUrl = (name: string) => Object.assign(new URL(PG), { pathname: `/${name}` }).toString();
  const names = ["zinq_region_src", "zinq_region_out"];
  const [src, out] = names.map(dbUrl);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zinq-region-test-"));
  const reset = (name: string) => {
    sql(PG, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    sql(PG, `CREATE DATABASE ${name}`);
  };
  /** One fingerprint per table, so two databases can be compared. */
  const prints = (url: string) => {
    const tables = sql(url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").split("\n");
    return sql(url, tables.map((t) => `SELECT '${t} ' || COUNT(*) || ' ' || COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') FROM "${t}" x`).join(" UNION ALL ") + " ORDER BY 1").split("\n");
  };
  const unpack = (archive: string) => {
    const to = fs.mkdtempSync(path.join(dir, "x-"));
    execFileSync("tar", ["-xzf", archive, "-C", to]);
    return fs.readdirSync(path.join(to, "tables")).map((t) => ({ table: t, text: fs.readFileSync(path.join(to, "tables", t), "utf8") }));
  };
  try {
    names.forEach(reset);
    const pg = new PostgresSyncDb(src);
    const adapter = new PostgresAdapter(pg);
    runMigrations(adapter);
    seedTeams((q, ...p) => void adapter.execute(q, ...(p as string[])));
    // Fill every other table that names a team, a person or a mail, for both teams.
    const columns = sql(src, "SELECT table_name, column_name, data_type, is_nullable, COALESCE(column_default, '') FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position").split("\n").map((l) => l.split("|"));
    let filled = 0;
    for (const table of new Set(columns.map((c) => c[0]))) {
      const cols = columns.filter((c) => c[0] === table);
      const owner = cols.some((c) => ["org_id", "user_id", "message_id"].includes(c[1]));
      if (!owner || ["users", "messages", "attachments", "domains"].includes(table)) continue;
      for (const mark of ["USTEAM", "EUTEAM"]) {
        const use = cols.filter((c) => c[3] === "NO" || ["org_id", "user_id", "message_id"].includes(c[1]));
        const value = (c: string[]) =>
          c[1] === "org_id" ? `'org-${mark}'` : c[1] === "user_id" ? `'u-${mark}'` : c[1] === "message_id" ? `'m-${mark}'`
            : c[1] === "domain_id" ? `'dom-${mark}'` : /int|double|real|numeric/.test(c[2]) ? "1" : c[2] === "boolean" ? "true" : `'${mark}-${c[1]}'`;
        try {
          sql(src, `INSERT INTO "${table}" (${use.map((c) => `"${c[1]}"`).join(",")}) VALUES (${use.map(value).join(",")})`);
          filled++;
        } catch {
          // Needs a parent row this test doesn't make.
        }
      }
    }
    assert.ok(filled > 50, `filled ${filled}`);

    const made = createRegionBackups({ databaseUrl: src, outDir: dir });
    assert.ok(verifyBackup(made.us.archivePath).ok);
    assert.ok(verifyBackup(made.eu.archivePath).ok);
    for (const { table, text } of unpack(made.us.archivePath)) assert.ok(!/EUTEAM/i.test(text), `EU data in the US backup: ${table}`);
    for (const { table, text } of unpack(made.eu.archivePath)) assert.ok(!/USTEAM/i.test(text) || TABLE_REGIONS[table] === "eu", `US data in the EU backup: ${table}`);

    // Both together: every table, row and key is back.
    const before = prints(src);
    const keys = "SELECT string_agg(conrelid::regclass || ' ' || pg_get_constraintdef(oid), '|' ORDER BY conrelid::regclass::text, conname) FROM pg_constraint WHERE connamespace = 'public'::regnamespace";
    const indexes = "SELECT string_agg(indexdef, '|' ORDER BY indexname) FROM pg_indexes WHERE schemaname = 'public'";
    restoreRegionBackups([made.eu.archivePath, made.us.archivePath], { databaseUrl: out });
    assert.deepEqual(prints(out), before);
    assert.equal(sql(out, keys), sql(src, keys));
    assert.equal(sql(out, indexes), sql(src, indexes));

    // One alone never wipes the other region by accident, and works on an empty database.
    assert.throws(() => restoreRegionBackups([made.us.archivePath], { databaseUrl: out }), /hold[s]? 1 team/);
    assert.deepEqual(prints(out), before);
    for (const [region, mark] of [["us", "USTEAM"], ["eu", "EUTEAM"]] as const) {
      reset("zinq_region_out");
      restoreRegionBackups([made[region].archivePath], { databaseUrl: out });
      assert.equal(sql(out, `SELECT string_agg(name, ',') FROM organisations WHERE id LIKE 'org-%TEAM'`), mark);
      assert.equal(sql(out, `SELECT subject FROM messages`), mark);
    }

    // Two of one region, or two nights, are refused. A damaged one too, before anything changes.
    assert.throws(() => restoreRegionBackups([made.us.archivePath, made.us.archivePath], { databaseUrl: out }), /two of the same region/);
    const later = createRegionBackups({ databaseUrl: src, outDir: fs.mkdtempSync(path.join(dir, "later-")) });
    assert.throws(() => restoreRegionBackups([made.us.archivePath, later.eu.archivePath], { databaseUrl: out }), /same moment/);
    restoreRegionBackups([made.us.archivePath, later.eu.archivePath], { databaseUrl: out, differentNights: true });
    assert.deepEqual(prints(out), before);
    const broken = path.join(dir, "broken.tar.gz");
    const work = fs.mkdtempSync(path.join(dir, "b-"));
    execFileSync("tar", ["-xzf", made.us.archivePath, "-C", work]);
    fs.appendFileSync(path.join(work, "tables", "messages"), "x\n");
    execFileSync("tar", ["-czf", broken, "-C", work, "."]);
    assert.throws(() => restoreRegionBackups([broken, made.eu.archivePath], { databaseUrl: out }), /Checksum mismatch for table messages/);
    assert.deepEqual(prints(out), before);
  } finally {
    for (const name of names) sql(PG, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
