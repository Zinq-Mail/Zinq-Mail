import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/lib/migrations";
import { SqliteAdapter } from "../src/lib/storage/db-adapter";
import { S3BlobStorage, getUserBlobStorage, resolveS3RegionConfig } from "../src/lib/storage/blob";

const US = "https://s3.us-west-004.backblazeb2.com";
const EU = "https://s3.eu-central-003.backblazeb2.com";

/** Runs with only the given storage settings, then puts everything back. */
async function withStorage(env: Record<string, string>, run: () => Promise<void> | void) {
  const keep = { ...process.env };
  const globals = globalThis as unknown as Record<string, unknown>;
  const reset = () => ["__zinqBlob", "__zinqBlobByRegion", "__zinqBlobReader"].forEach((k) => delete globals[k]);
  for (const k of Object.keys(process.env)) if (k.startsWith("ZINQ_S3_")) delete process.env[k];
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

test("docker-compose passes every EU storage setting the app reads", () => {
  const root = path.join(__dirname, "..");
  const code = fs.readFileSync(path.join(root, "src/lib/storage/blob.ts"), "utf8");
  const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");
  const names = [...new Set(code.match(/ZINQ_S3_[A-Z_]+_EU\b/g))];
  assert.equal(names.length, 5);
  for (const name of names) assert.ok(compose.includes(`  ${name}: \${${name}:-}`), `${name} missing`);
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
