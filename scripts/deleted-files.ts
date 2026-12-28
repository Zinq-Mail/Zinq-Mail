/** Read-only: what the daily erase would remove, in counts and dates. */
import { getBackupS3Config, getEuBackupS3Config } from "../src/lib/backup";
import { getDb } from "../src/lib/db";
import { getZinqEdition } from "../src/lib/edition";
import { S3Client } from "@aws-sdk/client-s3";
import { ERASE_AFTER_DAYS, findOldBackups, findUnrecordedDeletedFiles, isFileInUse } from "../src/lib/storage/deleted-files";

const day = (d: Date) => d.toISOString().slice(0, 10);

async function main() {
  const db = getDb();
  const now = new Date();
  console.log(`edition ${getZinqEdition()}, today ${day(now)}, erase after ${ERASE_AFTER_DAYS} days`);
  const files = await findUnrecordedDeletedFiles(db);
  const groups = new Map<string, { n: number; from: Date; to: Date }>();
  for (const f of files) {
    const name = `${f.region} ${f.key.split("/")[0]}`;
    const g = groups.get(name) || { n: 0, from: f.deletedAt, to: f.deletedAt };
    g.n++;
    if (f.deletedAt < g.from) g.from = f.deletedAt;
    if (f.deletedAt > g.to) g.to = f.deletedAt;
    groups.set(name, g);
  }
  const due = (d: Date) => new Date(d.getTime() + ERASE_AFTER_DAYS * 86400000);
  for (const [name, g] of groups) console.log(`deleted earlier, ${name}: ${g.n} files, erased between ${day(due(g.from))} and ${day(due(g.to))}`);
  console.log(`total ${files.length}, still used by mail: ${files.filter((f) => isFileInUse(db, f.key)).length}, due today: ${files.filter((f) => due(f.deletedAt) <= now).length}`);
  for (const [name, cfg] of [["US", getBackupS3Config()], ["EU", getEuBackupS3Config()]] as const) {
    if (!cfg) continue;
    const client = new S3Client({ region: cfg.region, endpoint: cfg.endpoint, forcePathStyle: true, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } });
    const at = async (d: number) => (await findOldBackups({ region: cfg.region, bucket: cfg.bucket, client }, cfg.prefix, new Date(now.getTime() + d * 86400000))).length;
    console.log(`${name} backups removed today: ${await at(0)}, by ${day(new Date(now.getTime() + 10 * 86400000))}: ${await at(10)}, by ${day(new Date(now.getTime() + 20 * 86400000))}: ${await at(20)}`);
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("FAILED", err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
