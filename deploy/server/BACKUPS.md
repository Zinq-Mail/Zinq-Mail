# Backups on Zinq Cloud

On Zinq Cloud (`ZINQ_EDITION=cloud` with PostgreSQL) every night makes two backups of the same moment: `zinq-backup-us-<time>` with the US teams in the US bucket, and `zinq-backup-eu-<time>` with the EU teams, plus Zinq's own shared records, in the EU bucket. The server also keeps the whole database for 7 days.

```bash
docker compose exec backup npx tsx scripts/backup.ts list-s3
# Everything back: the US and EU backup of the same night, in any order
docker compose exec backup npx tsx scripts/backup.ts restore s3://<us-bucket>/<file> s3://<eu-bucket>/<file>
```

One of them alone restores only that region's teams, so it is refused while the database still holds teams of the other region.
