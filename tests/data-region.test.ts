import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/lib/migrations";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { getBackupS3Config, getEuBackupS3Config } from "../src/lib/backup";
import { S3BlobStorage, getUserBlobStorage, mainS3Config, resolveS3RegionConfig } from "../src/lib/storage/blob";

const US = "https://s3.us-west-004.backblazeb2.com";
const EU = "https://s3.eu-central-003.backblazeb2.com";

/** Runs with only the given storage settings, then puts everything back. */
async function withStorage(env: Record<string, string>, run: () => Promise<void> | void) {
  const keep = { ...process.env };
  const globals = globalThis as unknown as Record<string, unknown>;
  const reset = () => ["__zinqBlob", "__zinqBlobByRegion", "__zinqBlobReader"].forEach((k) => delete globals[k]);
  for (const k of Object.keys(process.env)) if (/^ZINQ_(BACKUP_)?S3_/.test(k)) delete process.env[k];
  Object.assign(process.env, env);
  reset();
  try {
    await run();
  } finally {
    process.env = keep;
    reset();
  }
}

function seed() {
  const db = new DatabaseSync(":memory:");
  runMigrations(new SqliteAdapter(db));
  for (const region of ["us", "eu"]) {
    db.prepare("INSERT INTO organisations (id, name, slug, data_region) VALUES (?, ?, ?, ?)").run(`org-${region}`, region, region, region);
    db.prepare(
      `INSERT INTO domains (id, org_id, name, dkim_selector, dkim_public_key, dkim_private_key, verified)
       VALUES (?, ?, ?, 'zinq', 'pub', 'priv', 1)`
    ).run(`dom-${region}`, `org-${region}`, `${region}.dev`);
    db.prepare("INSERT INTO users (id, org_id, email, name, password_hash, domain_id) VALUES (?, ?, ?, 'U', 'x', ?)").run(
      `u-${region}`,
      `org-${region}`,
      `u@${region}.dev`,
      `dom-${region}`
    );
  }
  return db;
}

test("docker-compose passes every storage setting, for both regions", () => {
  const compose = fs.readFileSync(path.join(__dirname, "..", "docker-compose.yml"), "utf8");
  const names = ["BUCKET", "ENDPOINT", "REGION", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY"].flatMap((n) => [
    `ZINQ_S3_${n}_US`,
    `ZINQ_S3_${n}_EU`,
  ]);
  for (const name of [...names, "ZINQ_BACKUP_S3_BUCKET_US", "ZINQ_BACKUP_S3_BUCKET_EU"]) {
    assert.ok(compose.includes(`  ${name}: \${${name}:-}`), `${name} missing`);
  }
});

const usNew = {
  ZINQ_S3_BUCKET_US: "mail",
  ZINQ_S3_ENDPOINT_US: US,
  ZINQ_S3_REGION_US: "us-west-004",
  ZINQ_S3_ACCESS_KEY_ID_US: "new-id",
  ZINQ_S3_SECRET_ACCESS_KEY_US: "new-secret",
  ZINQ_BACKUP_S3_BUCKET_US: "backups",
};
const usOld = {
  ZINQ_S3_BUCKET: "mail",
  ZINQ_S3_ENDPOINT: US,
  ZINQ_S3_REGION: "us-west-004",
  ZINQ_S3_ACCESS_KEY_ID: "old-id",
  ZINQ_S3_SECRET_ACCESS_KEY: "old-secret",
  ZINQ_BACKUP_S3_BUCKET: "backups",
};

test("US storage works with the _US names, the older names, or both", async () => {
  const check = (id: string) => () => {
    const want = { bucket: "mail", endpoint: US, region: "us-west-004", accessKeyId: `${id}-id`, secretAccessKey: `${id}-secret` };
    assert.deepEqual(mainS3Config(), want);
    assert.deepEqual(resolveS3RegionConfig("us"), want);
    assert.deepEqual(getBackupS3Config(), { ...want, bucket: "backups", prefix: "backups/" });
  };
  // Docker fills an empty ZINQ_S3_REGION with "auto".
  await withStorage({ ...usNew, ZINQ_S3_REGION: "auto", ZINQ_S3_BUCKET: "" }, check("new"));
  await withStorage(usOld, check("old"));
  // Both while renaming: the new names win, so an old key can be retired first.
  await withStorage({ ...usOld, ...usNew }, check("new"));
  // New lines added but not filled in yet.
  await withStorage(
    { ...usOld, ...Object.fromEntries(Object.keys(usNew).map((k) => [k, ""])), ZINQ_S3_ENDPOINT_US: "https://" },
    check("old")
  );
});

test("A main bucket of its own stays the main storage", async () => {
  await withStorage({ ...usOld, ...usNew, ZINQ_S3_BUCKET: "main" }, () => {
    assert.equal(mainS3Config()?.bucket, "main");
    assert.equal(mainS3Config()?.accessKeyId, "old-id");
    assert.equal(resolveS3RegionConfig("us")?.bucket, "mail");
  });
});

test("Without an EU bucket, half-filled EU settings change nothing", async () => {
  await withStorage({ ...usNew, ZINQ_S3_ENDPOINT_EU: "https://", ZINQ_S3_REGION_EU: "eu-central-003", ZINQ_S3_ACCESS_KEY_ID_EU: "x" }, () => {
    assert.deepEqual(resolveS3RegionConfig("eu"), mainS3Config());
  });
});

test("EU storage never inherits Backblaze's US address or region", async () => {
  await withStorage(
    { ZINQ_S3_BUCKET: "main", ZINQ_S3_ENDPOINT: US, ZINQ_S3_REGION: "us-west-004", ZINQ_S3_BUCKET_EU: "eu" },
    () => {
      assert.equal(resolveS3RegionConfig("eu")?.endpoint, EU);
      assert.equal(resolveS3RegionConfig("eu")?.region, "eu-central-003");
      assert.equal(resolveS3RegionConfig("us")?.endpoint, US);
    }
  );
  // Other S3 stores can hold both buckets behind one address.
  await withStorage({ ZINQ_S3_BUCKET: "main", ZINQ_S3_ENDPOINT: "http://minio:9000", ZINQ_S3_BUCKET_EU: "eu" }, () => {
    assert.equal(resolveS3RegionConfig("eu")?.endpoint, "http://minio:9000");
  });
});

test("Files are written to the person's region, and older files elsewhere still open", async () => {
  const { put, get } = S3BlobStorage.prototype;
  const stores = new Map<string, Buffer>();
  S3BlobStorage.prototype.put = async function (key, data) {
    stores.set(`${this.location}/${key}`, data);
  };
  S3BlobStorage.prototype.get = async function (key) {
    return stores.get(`${this.location}/${key}`) || null;
  };
  try {
    await withStorage(
      { ZINQ_S3_BUCKET: "main", ZINQ_S3_ENDPOINT: US, ZINQ_S3_BUCKET_EU: "eu", ZINQ_S3_ENDPOINT_EU: EU },
      async () => {
        const db = seed();
        await getUserBlobStorage(db, "u-eu").put("raw/new.eml", Buffer.from("eu"));
        await getUserBlobStorage(db, "u-us").put("raw/new-us.eml", Buffer.from("us"));
        assert.deepEqual([...stores.keys()].sort(), [`${EU}|eu/raw/new.eml`, `${US}|main/raw/new-us.eml`]);

        // Saved in the US before EU storage was connected.
        stores.set(`${US}|main/raw/old.eml`, Buffer.from("old"));
        assert.equal((await getUserBlobStorage(db, "u-eu").get("raw/old.eml"))?.toString(), "old");
      }
    );
  } finally {
    S3BlobStorage.prototype.put = put;
    S3BlobStorage.prototype.get = get;
  }
});

test("the EU backup bucket gets its own copy, opened with the EU key", async () => {
  const eu = {
    ZINQ_S3_BUCKET_EU: "mail-eu",
    ZINQ_S3_ENDPOINT_EU: EU,
    ZINQ_S3_REGION_EU: "eu-central-003",
    ZINQ_S3_ACCESS_KEY_ID_EU: "eu-id",
    ZINQ_S3_SECRET_ACCESS_KEY_EU: "eu-secret",
  };
  await withStorage({ ...usNew, ...eu, ZINQ_BACKUP_S3_BUCKET_EU: "backups-eu" }, () => {
    assert.equal(getBackupS3Config()?.bucket, "backups");
    assert.deepEqual(getEuBackupS3Config(), {
      bucket: "backups-eu",
      endpoint: EU,
      region: "eu-central-003",
      accessKeyId: "eu-id",
      secretAccessKey: "eu-secret",
      prefix: "backups/",
    });
  });
  // Without the bucket, or without EU storage to open it with, there is no EU copy.
  await withStorage({ ...usNew, ...eu }, () => assert.equal(getEuBackupS3Config(), null));
  await withStorage({ ...usNew, ZINQ_BACKUP_S3_BUCKET_EU: "backups-eu" }, () => assert.equal(getEuBackupS3Config(), null));
});
