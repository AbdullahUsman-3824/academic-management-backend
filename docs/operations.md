# Operations

Production runs on Vercel today and is expected to move to a VPS later. Everything here works with
both unless it says otherwise.

| What | Where | Needs setup |
|---|---|---|
| Checks on every push | `.github/workflows/ci.yml` in both repositories | No |
| Health check | `GET /health`: 200 when the API and database answer, 503 otherwise | No |
| Local database and containers | `compose.yml`, `Dockerfile` in both repositories | Docker |
| Nightly encrypted backup | `.github/workflows/backup.yml` | Yes |
| Production migrations | `.github/workflows/migrate.yml` | Yes |
| Uptime check every 15 minutes | `.github/workflows/uptime.yml` | Yes |

Scheduled and manual workflows only appear once they are on `main`.

## Local development

Do not develop against the hosted database. Start a local one and point `.env` at it:

```bash
docker compose up -d --wait db
```

```text
DATABASE_URL=postgresql://academics:local_only@localhost:5433/academics
```

Then run `pnpm db:migrate --yes` and `pnpm exec prisma db seed`. An installed PostgreSQL works just
as well; use its address instead.

`docker compose --profile app up --build` runs the API in a container too. Its database is always the
local one, whatever `.env` says. `docker compose down --volumes` deletes the local data.

## Backups

This repository is public, so dumps must never be committed or stored as workflow artifacts. The
workflow dumps the database, restores the dump into a throwaway database to prove it works, encrypts
it, and uploads it to private S3-compatible storage such as Cloudflare R2.

1. Create a **private** bucket. Add a lifecycle rule that deletes objects after, for example, 90 days.
2. Create an access key that can read and write only that bucket.
3. In GitHub, open Settings → Environments, create `production`, and limit it to the `main` branch.
   Do not add required reviewers: nightly backups would wait for them.
4. Add these secrets to that environment:

   | Secret | Value |
   |---|---|
   | `DIRECT_DATABASE_URL` | Direct (not pooled) connection string |
   | `BACKUP_PASSPHRASE` | At least 24 random characters |
   | `BACKUP_S3_ENDPOINT` | For R2: `https://<account id>.r2.cloudflarestorage.com` |
   | `BACKUP_S3_BUCKET` | Bucket name |
   | `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | The key from step 2 |

5. Keep the passphrase in a password manager as well. **Without it no backup can be opened.**
6. Under Settings → Secrets and variables → Actions → Variables, add the repository variable
   `BACKUPS_ENABLED` = `true`.
7. Run the Backup workflow by hand once and check that the file arrives.

For a one-off local backup, run `pnpm db:backup`. It writes an **unencrypted** file to `backups/`.

### Restoring

The restore script only fills an empty database, so it cannot overwrite live data.

1. Download the backup and decrypt it: `gpg --output backup.dump --decrypt <file>.dump.gpg`
2. Create a new, empty database.
3. Set `RESTORE_DATABASE_URL` to it and run `pnpm db:restore backup.dump`.
4. Point `DATABASE_URL` at the new database and redeploy.
5. Delete the decrypted file.

Rehearse this every few months.

## Migrations

`pnpm db:migrate` lists pending migrations and marks lines that can lose data with `!`. It changes
nothing until `--yes` is added, and then backs up first. Data-losing migrations also need
`--allow-destructive`.

For production, use the **Migrate production** workflow:

1. Run it with nothing ticked and read the plan.
2. Run it again with `apply` ticked. It stops if the backup fails.
3. Deploy the code.

This order is safe only when the old code still works with the new database. To remove a column, first
deploy code that no longer uses it, then drop it in a later release. There is no automatic undo:
recovering a dropped column means restoring a backup.

## Monitoring

- Point an external monitor (UptimeRobot, Better Stack or similar) at `/health` and at the web app.
- For a basic check without another account, set the repository variables `API_URL` and `WEB_URL`,
  without a trailing slash. GitHub emails you when the check fails.
- Error details are in the Vercel logs. There is no error tracking service yet.

## Moving to a VPS

The `api` image of the `Dockerfile` and the image of the web repository are the production images;
`compose.yml` is not a production setup. Still to build then: HTTPS and a reverse proxy, automated
deployment, server hardening, and the production compose file. Set `TRUST_PROXY` for the new number of
proxies. The backup and migration workflows only need a database address they can reach.
