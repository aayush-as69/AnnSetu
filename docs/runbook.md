# AnnSetu operations runbook

What to run, in what order, when operating AnnSetu. Commands assume the repository root. Nothing
here needs a paid service except the bucket and host you choose (neither is chosen yet; see
"Open decisions").

## What runs where

| Piece | What it is | How it starts |
| --- | --- | --- |
| App | Next.js standalone server (`node server.js`) from the Docker image | `docker compose up app` or your host's container runner |
| Migrations | `node scripts/migrate.mjs` (same image) | once per deploy, before the app |
| Jobs | `POST /api/internal/jobs` with header `x-cron-secret` | Three schedules in [release checks](RELEASE.md) |
| Database | PostgreSQL 16 | managed instance or the compose `db` service |
| Files | `STORAGE_DRIVER=s3` with an S3-compatible private bucket (Cloudflare R2, S3, MinIO) | bucket created by you |

The jobs runner does everything scheduled: daily capacity reset and recurring needs, the sweep
(expired reservations, reassignment), monthly reports and statements (previous IST month, with catch-up), alert
delivery (WhatsApp, then email, then in-app), orphaned-upload clean-up, the nightly session purge
and the 180-day retention deletes. Page views never change state, so **if the worker stops,
reservations stop expiring and alerts stop going out**. `/api/health` turns 503 when an alert is
more than 30 minutes overdue, which is how you will notice.

## Monitoring

Point an external uptime monitor (for example UptimeRobot or Better Stack, free tiers) at
`https://<your-domain>/api/health` every 1–5 minutes and alert on any non-200 response.

The response has counts only, no personal data:

```json
{ "status": "ok", "checks": { "database": { "ok": true, "ms": 2 }, "storage": { "ok": true, "driver": "s3-compatible" },
  "outbox": { "ok": true, "pending": 0, "dead": 0, "overdueMinutes": 0 } }, "configProblems": 0 }
```

- `database.ok: false`: database down or `DATABASE_URL` wrong.
- `storage.ok: false`: bucket unreachable or credentials wrong (uploads and photos will fail).
- `outbox.ok: false`: the worker is not running, or a provider has been failing for 30+ minutes.
- `outbox.dead > 0`: alerts that failed on every channel. Look them up with
  `select id, kind, channel, error from integration_outbox where status = 'dead'`.
- `configProblems > 0`: production settings missing; the app refuses to start in production
  with these, so this normally appears only outside production.

Logs are JSON lines on stdout (`level`, `msg`, `correlationId`, `route`, `status`, `ms`). A user
who reports an error sees a correlation id; search the logs for it.

## Backups

`scripts/backup.sh` dumps the database with `pg_dump`, gzips it, uploads it to the bucket with the
AWS CLI (works with R2 and MinIO through `S3_ENDPOINT`) and keeps the newest 14.

```sh
DATABASE_URL=postgres://... BACKUP_BUCKET=annsetu-backups \
S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
scripts/backup.sh
```

Run it once a day from a scheduler that has `pg_dump` (the PostgreSQL client) and the AWS CLI,
for example a small cron container or a CI schedule. Use a backup bucket separate from the
uploads bucket, with a key that can only write and list there. Without a bucket,
`BACKUP_DIR=/path` keeps the files in a folder (useful for testing).

Uploaded photos and documents live in the storage bucket, not the database. Turn on the
provider's object versioning or lifecycle copy if you need them backed up as well.

## Restore drill (do this once a month)

Restore the newest backup into a **new, empty** database and check the counts. The script
refuses a database that already has tables unless you pass `--force`.

```sh
createdb annsetu_restore_drill
TARGET_DATABASE_URL=postgres://.../annsetu_restore_drill BACKUP_BUCKET=annsetu-backups \
S3_ENDPOINT=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
scripts/restore.sh latest
```

It prints organisation, donation, allocation and migration counts. Compare them with production
(`select count(*) from donations` and so on). Then drop the drill database.

Last drill run in development (18 Dec 2026): a 34 KB backup restored into an empty database with
identical counts (15 organisations, 45 donations, 41 allocations, 6 migrations), and a second
restore into the now non-empty database was refused.

## Deploy

1. CI is green on the commit (lint, Prettier, migrations on an empty database, build,
   `npm run test:full`, `npm run test:ui`).
2. Take a backup (`scripts/backup.sh`) right before deploying a migration.
3. Build the image: `docker build -t annsetu:<git-sha> .`
4. Run migrations with the new image: `docker run --rm -e DATABASE_URL=... annsetu:<git-sha> node scripts/migrate.mjs`
5. Start the new app container; wait for `/api/health` to return 200.
6. Switch traffic, then stop the old container. Keep the worker running throughout.

Production needs at least `ANNSETU_ENV=production`, `DATABASE_URL`, `TOKEN_SECRET` (32+ chars),
`INTERNAL_CRON_SECRET` (16+ chars), `APP_URL`, `TRUSTED_PROXY_COUNT` (1 behind one proxy or load
balancer), `DEMO_ENABLED=false` and the storage variables. The app exits at start-up if required
settings are missing. See `.env.example` for the rest.

A database created earlier with `npm run db:push` has the tables but no migration history. Run
`npm run db:push` once to add the foreign keys (it stops and names the row if orphan records block
one), then `npm run db:migrate -- --adopt-push-db`.

## Rollback

- **Code only** (no new migration in the release): start the previous image tag. Done.
- **With a migration**: migrations are additive so far (new tables and nullable columns), so the
  previous image usually runs against the new schema. Start the previous tag and check `/api/health`.
- **Bad data or a destructive migration**: stop the app and worker, restore the pre-deploy backup
  into a new database (`scripts/restore.sh`), point `DATABASE_URL` at it, start the previous image.
  Anything written after the backup is lost, so prefer the first two options.

## Rotating secrets

| Secret | Effect of rotating | How |
| --- | --- | --- |
| `TOKEN_SECRET` | Everyone is signed out; open handover codes, one-tap links and signed file URLs stop working (new ones are issued on the next request or alert) | Set the new value, restart app and worker. Do it at a quiet hour. |
| `INTERNAL_CRON_SECRET` | The worker gets 403 until it has the new value | Update app and worker together, restart both. |
| Database password | Connections fail until `DATABASE_URL` is updated | Add the new password, update `DATABASE_URL`, restart, then remove the old one. |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Signed URLs made with the old key stop working within 5 minutes anyway | Create a second key, deploy it, then delete the old one. |
| `WHATSAPP_TOKEN`, `SMTP_PASS` | Alerts on that channel fail and fall back to the next channel until updated | Update, restart the app (the worker calls the app). |

After any rotation, check `/api/health` and send yourself a test alert.

## Open decisions (not code)

- Choose a managed database provider for production (the hackathon demo runs on Render).
- Set up the uptime monitor on `/api/health`.
- Meta Business account and an approved WhatsApp template.
- Legal review of the privacy policy and terms (DPDP Act) and food-safety sign-off on the
  thresholds in `src/lib/engine/policy.js`.
