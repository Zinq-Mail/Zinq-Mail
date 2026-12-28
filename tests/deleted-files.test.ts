import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { S3Client } from "@aws-sdk/client-s3";
import { KEEP_TABLES } from "../src/lib/account/deletion";
import { purgeOrgData } from "../src/lib/account/org-deletion";
import { deleteMessageForever } from "../src/lib/mail/message-cleanup";
import { runMigrations } from "../src/lib/migrations";
import { getBlobStorage, setBlobDeleteRecorder } from "../src/lib/storage/blob";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { eraseDeletedFiles, eraseOldBackups, findUnrecordedDeletedFiles, trackDeletedFiles } from "../src/lib/storage/deleted-files";

type V = { id: string; at: Date; data?: Buffer };
const DAY = 86400000;
/** A small S3 that keeps old versions, like Backblaze does. Newest version first. */
let buckets: Record<string, Record<string, V[]>> = {};
let down = false;
let n = 0;
const put = (bucket: string, key: string, at = new Date(), data: Buffer | undefined = Buffer.from("x")) =>
  ((buckets[bucket] ??= {})[key] ??= []).unshift({ id: `v${++n}`, at, data });
const hide = (bucket: string, key: string, at = new Date()) => (buckets[bucket][key] ??= []).unshift({ id: `m${++n}`, at });

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (d) => chunks.push(d));
  req.on("end", () => {
    const url = new URL(req.url || "/", "http://s3");
    const [, bucket, ...rest] = decodeURIComponent(url.pathname).split("/");
    const key = rest.join("/");
    if (down) return void res.writeHead(403).end("<Error><Code>AccessDenied</Code></Error>");
    const files = (buckets[bucket] ??= {});
    if (key && req.method === "PUT") return void (put(bucket, key), res.end());
    if (key && req.method === "DELETE") {
      const id = url.searchParams.get("versionId");
      if (!id) hide(bucket, key);
      else {
        files[key] = (files[key] || []).filter((v) => v.id !== id);
        if (!files[key].length) delete files[key];
      }
      return void res.writeHead(204).end();
    }
    // One version per page, so the paging is tested too.
    const prefix = url.searchParams.get("prefix") || "";
    const all = Object.keys(files).filter((k) => k.startsWith(prefix)).sort().flatMap((k) => files[k].map((v, i) => ({ k, v, i })));
    const mark = url.searchParams.get("version-id-marker");
    const at = mark ? all.findIndex((x) => x.v.id === mark) + 1 : 0;
    const x = all[at];
    const more = at + 1 < all.length;
    const body = x
      ? `<${x.v.data ? "Version" : "DeleteMarker"}><Key>${x.k}</Key><VersionId>${x.v.id}</VersionId><IsLatest>${x.i === 0}</IsLatest><LastModified>${x.v.at.toISOString()}</LastModified></${x.v.data ? "Version" : "DeleteMarker"}>`
      : "";
    res.end(
      `<?xml version="1.0"?><ListVersionsResult><IsTruncated>${more}</IsTruncated>${more ? `<NextKeyMarker>${x.k}</NextKeyMarker><NextVersionIdMarker>${x.v.id}</NextVersionIdMarker>` : ""}${body}</ListVersionsResult>`
    );
  });
});

const keepEnv = { ...process.env };
let db: DatabaseSync;
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const k of Object.keys(process.env)) if (/^ZINQ_(BACKUP_)?S3_/.test(k)) delete process.env[k];
  for (const r of ["US", "EU"]) {
    Object.assign(process.env, {
      [`ZINQ_S3_BUCKET_${r}`]: `mail-${r.toLowerCase()}`,
      [`ZINQ_S3_ENDPOINT_${r}`]: endpoint,
      [`ZINQ_S3_REGION_${r}`]: "x-1",
      [`ZINQ_S3_ACCESS_KEY_ID_${r}`]: "id",
      [`ZINQ_S3_SECRET_ACCESS_KEY_${r}`]: "secret",
    });
  }
});
after(() => {
  setBlobDeleteRecorder(undefined);
  process.env = keepEnv;
  server.close();
});

beforeEach(() => {
  buckets = { "mail-us": {}, "mail-eu": {} };
  down = false;
  process.env.ZINQ_EDITION = "cloud";
  process.env.ZINQ_ALLOW_SQLITE_IN_CLOUD = "true"; // the tests run on SQLite
  const g = globalThis as unknown as Record<string, unknown>;
  for (const k of ["__zinqBlob", "__zinqBlobByRegion", "__zinqBlobReader"]) delete g[k];
  db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  for (const region of ["us", "eu"]) {
    db.prepare("INSERT INTO organisations (id, name, slug, data_region) VALUES (?, ?, ?, ?)").run(`org-${region}`, region, region, region);
    db.prepare(
      "INSERT INTO domains (id, org_id, name, dkim_selector, dkim_public_key, dkim_private_key, verified) VALUES (?, ?, ?, 'z', 'p', 'k', 1)"
    ).run(`dom-${region}`, `org-${region}`, `${region}.dev`);
    db.prepare("INSERT INTO users (id, org_id, email, name, password_hash, domain_id) VALUES (?, ?, ?, 'U', 'x', ?)").run(
      `u-${region}`, `org-${region}`, `u@${region}.dev`, `dom-${region}`
    );
  }
  setBlobDeleteRecorder(undefined);
  trackDeletedFiles(db);
});

function mail(id: string, region: "us" | "eu") {
  db.prepare(
    `INSERT INTO messages (id, user_id, thread_id, folder, from_email, from_name, to_emails, subject, snippet, text_body, html_body, raw_storage_key)
     VALUES (?, ?, ?, 'trash', 'a@b.c', 'A', '[]', 'Secret subject', '', 'Secret text', '', ?)`
  ).run(id, `u-${region}`, id, `raw/${id}.eml`);
  db.prepare("INSERT INTO attachments (id, message_id, filename, content_type, size, storage_key) VALUES (?, ?, 'secret.pdf', 'a/b', 1, ?)").run(
    `a-${id}`, id, `attachments/${id}/a-${id}`
  );
  put(`mail-${region}`, `raw/${id}.eml`);
  put(`mail-${region}`, `attachments/${id}/a-${id}`);
}
const later = (days: number) => new Date(Date.now() + days * DAY);
const records = () => db.prepare("SELECT * FROM deleted_files ORDER BY storage_key").all() as Array<Record<string, string>>;

test("a deleted mail is listed with its team, and erased with all versions after 29 days", async () => {
  mail("m1", "eu");
  mail("m2", "eu");
  await deleteMessageForever(db, getBlobStorage(), "m1", "u-eu");

  const rows = records();
  assert.deepEqual(rows.map((r) => [r.storage_key, r.org_id, r.data_region]), [
    ["attachments/m1/a-m1", "org-eu", "eu"],
    ["raw/m1.eml", "org-eu", "eu"],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /secret|a@b\.c|u@eu/i);

  assert.equal((await eraseDeletedFiles(db, later(28))).erased, 0);
  assert.ok(buckets["mail-eu"]["raw/m1.eml"], "still kept before the time is up");

  const done = await eraseDeletedFiles(db, later(29.1));
  assert.deepEqual([done.erased, done.failed], [2, 0]);
  assert.deepEqual(Object.keys(buckets["mail-eu"]).sort(), ["attachments/m2/a-m2", "raw/m2.eml"]);
  assert.ok(records().every((r) => r.erased_at));
  await eraseDeletedFiles(db, later(29.1 + 91));
  assert.equal(records().length, 0, "the record itself goes after 90 days");
});

test("a file that mail still uses is never erased", async () => {
  mail("m1", "us");
  await getBlobStorage("us").delete("raw/m1.eml"); // hidden by mistake, the mail is still there
  const done = await eraseDeletedFiles(db, later(60));
  assert.deepEqual([done.erased, done.kept], [0, 1]);
  assert.ok(buckets["mail-us"]["raw/m1.eml"].some((v) => v.data));
});

test("a delete while storage is down is still erased later, and a failed erase is tried again", async () => {
  mail("m1", "us");
  down = true;
  await deleteMessageForever(db, getBlobStorage(), "m1", "u-us");
  assert.equal(records().length, 2);
  down = false;
  assert.ok(buckets["mail-us"]["raw/m1.eml"][0].data, "never hidden");
  assert.equal((await eraseDeletedFiles(db, later(30))).erased, 2);
  assert.deepEqual(Object.keys(buckets["mail-us"]), []);

  mail("m2", "us");
  await deleteMessageForever(db, getBlobStorage(), "m2", "u-us");
  down = true;
  await assert.rejects(eraseDeletedFiles(db, later(30)));
  assert.equal(records().filter((r) => !r.erased_at).length, 2);
  down = false;
  assert.equal((await eraseDeletedFiles(db, later(30))).erased, 2);
});

test("erasing a whole team keeps the list until its files are gone", async () => {
  mail("m1", "eu");
  await purgeOrgData(db, "org-eu");
  assert.ok(KEEP_TABLES.has("deleted_files"));
  assert.deepEqual(records().map((r) => r.org_id), ["org-eu", "org-eu"]);
  assert.equal((await eraseDeletedFiles(db, later(30))).erased, 2);
  assert.deepEqual(Object.keys(buckets["mail-eu"]), []);
});

test("files deleted before the list existed keep their real date; live and foreign files are left alone", async () => {
  mail("live", "us");
  const old = new Date(Date.now() - 12 * DAY);
  for (const key of ["raw/gone.eml", "attachments/gone/1", "forward/abc.eml", "someone-else/file"]) {
    put("mail-us", key, old);
    hide("mail-us", key, old);
  }
  put("mail-us", "raw/orphan.eml", old); // nobody deleted it, so it stays

  const found = await findUnrecordedDeletedFiles(db);
  assert.deepEqual(found.map((f) => f.key).sort(), ["attachments/gone/1", "forward/abc.eml", "raw/gone.eml"]);
  assert.deepEqual((await eraseDeletedFiles(db)).recorded, 3);
  assert.equal((await eraseDeletedFiles(db, later(16))).erased, 0);
  assert.equal((await eraseDeletedFiles(db, later(17.1))).erased, 3);
  assert.deepEqual(Object.keys(buckets["mail-us"]).sort(), ["attachments/live/a-live", "raw/live.eml", "raw/orphan.eml", "someone-else/file"]);
});

test("backups older than 29 days go, but the newest 7 always stay", async () => {
  const store = {
    region: "x-1",
    bucket: "backups",
    client: new S3Client({ region: "x-1", endpoint: process.env.ZINQ_S3_ENDPOINT_US, forcePathStyle: true, credentials: { accessKeyId: "id", secretAccessKey: "s" } }),
  };
  const name = (d: number) => `backups/zinq-backup-${new Date(Date.now() - d * DAY).toISOString().replace(/[:.]/g, "-").slice(0, 19)}.tar.gz`;
  for (let d = 0; d < 40; d++) put("backups", name(d), new Date(Date.now() - d * DAY - 1000));
  put("backups", "backups/notes.txt", new Date(Date.now() - 90 * DAY));
  assert.equal(await eraseOldBackups(store, "backups/"), 11);
  assert.equal(Object.keys(buckets.backups).length, 30);
  assert.ok(buckets.backups["backups/notes.txt"]);

  buckets.backups = {};
  for (let d = 100; d < 110; d++) put("backups", name(d), new Date(Date.now() - d * DAY));
  assert.equal(await eraseOldBackups(store, "backups/"), 3);
  assert.equal(Object.keys(buckets.backups).length, 7);

  // Backups with every team in them go once there is a week of backups by region.
  const at = (d: number, region = "") => {
    const day = new Date(Date.now() - d * DAY);
    put("backups", `backups/zinq-backup-${region}${day.toISOString().slice(0, 19).replace(/[:.]/g, "-")}.tar.gz`, day);
  };
  buckets.backups = {};
  for (let d = 6; d < 20; d++) at(d);
  for (let d = 0; d < 6; d++) at(d, "us-");
  for (let i = 1; i < 5; i++) at(i / 1000, "us-"); // more backups on one night don't count as more nights
  assert.equal(await eraseOldBackups(store, "backups/"), 0);
  at(6, "us-");
  assert.equal(await eraseOldBackups(store, "backups/"), 14);
  assert.ok(Object.keys(buckets.backups).every((k) => k.includes("zinq-backup-us-")));
  assert.equal(Object.keys(buckets.backups).length, 11);
});

test("self-hosted Zinq keeps its own rules: nothing is listed or erased", async () => {
  process.env.ZINQ_EDITION = "community";
  setBlobDeleteRecorder(undefined);
  trackDeletedFiles(db);
  mail("m1", "us");
  await deleteMessageForever(db, getBlobStorage(), "m1", "u-us");
  assert.deepEqual(await eraseDeletedFiles(db, later(60)), { recorded: 0, erased: 0, kept: 0, failed: 0 });
  assert.ok(buckets["mail-us"]["raw/m1.eml"]);
});
