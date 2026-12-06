# Backups

Since Dec 7, 2026 the CRM's database is copied off the server every night.

- **02:00 Dubai:** the CRM dumps its own database (job `backup.nightly`), gzips it and locks it with a public key, into `crm-backups/nightly/` beside the app (the last 5 stay there).
- **02:30 to 06:30 Dubai, hourly:** the Cloudflare Worker `crm-homes-me-backup` (`deploy/backup-worker/`) collects it into the R2 bucket `crm-homes-me-backups`, Cloudflare account "It@freedom.tm's Account".
- **Kept:** `daily/` for 14 days, `weekly/` (Fridays) for 8 weeks.
- **Alert:** if at 06:30 Dubai there is still no copy for the day, the Worker emails the addresses in its `ALERT_TO` secret from `backups@notify.homes.me`, with the reason.
- **Restore:** `npm run restore-backup --workspace=server -- <file.crmbk> --db <name>`, tested into a throwaway MariaDB on every CI run (`server/src/backup/backup.integration.test.ts`).

The start-up dump `scripts/backup-db.mjs` still runs before every migration, as before. It stays on the server and is not locked; it is for undoing a bad deploy, not for losing the server.

## Why it is built this way

- **No secret on the server.** Hostinger's settings need Emir's sign-in, and a server that holds an R2 key can also delete the backups. So the server holds only two PUBLIC keys (`server/src/backup/keys.ts`): one to lock the dump, one to check that a request really came from the Worker (Ed25519 signature over method, path, time and body, within 5 minutes).
- **The server cannot read its own backups.** Each file is AES-256-GCM with a fresh key, and that key is locked with RSA-4096 (OAEP-SHA256). The private key is not on the server, not in R2, and not in this repository.
- **A dump in Node, not `mysqldump`.** The tool may not be on the app's PATH on managed hosting, and a MySQL `mysqldump` against MariaDB fails on details. `server/src/backup/dump.ts` uses the CRM's own driver inside one consistent snapshot, and writes one statement per line.

## Where the keys are

| Key | Where |
|---|---|
| Backup private key (opens every backup) | `CRM_BACKUP_PRIVATE_KEY_B64` in `~/.heart/crm-backup.env` on GeorgePC, and in George's brain vault (`vault.py get crm-backup`) |
| Worker signing key | Cloudflare secret `SIGNING_KEY` on the Worker, and the same two places as `CRM_BACKUP_SIGNING_KEY_B64` |
| Public halves | `server/src/backup/keys.ts` (can be overridden with `BACKUP_PUBLIC_KEY` / `BACKUP_VERIFY_KEY`) |

**Losing the private key makes every backup unreadable.** If it is ever exposed, make a new pair, put the new public key in `keys.ts`, and keep the old private key until the old copies have aged out (8 weeks).

## Restoring

1. Download the copy you want (newest first):

   ```
   cd deploy/backup-worker
   npx wrangler r2 object get crm-homes-me-backups/daily/crm-2026-12-08-020000.crmbk --file crm.crmbk --remote
   ```

2. **Rehearse** into a throwaway database first (Docker is enough):

   ```
   docker run -d --name crm-restore -e MARIADB_ROOT_PASSWORD=x -p 127.0.0.1:3318:3306 mariadb:11.8
   MYSQL_PWD=x npm run restore-backup --workspace=server -- crm.crmbk --db crm_check --port 3318
   ```

   It unlocks the whole file and checks it before the first statement runs, refuses a dump that was cut short, and refuses a database that already has tables unless you add `--replace`.

3. Then restore for real into the live database (from a machine that can reach it, which on Hostinger means over SSH on the server itself, with `--replace`), or point the CRM at the rehearsed copy.

`--sql-only out.sql` writes the plain SQL instead, which the `mysql`/`mariadb` client also loads.

## When the alert arrives

The email says why. The usual cases:

- **"the CRM answered 5xx" or a network error:** the CRM is down; that is the bigger problem.
- **"the CRM's last backup attempt failed: ..."**: the dump itself failed (database refused, disk full). The Worker has already asked for a new one; the next night tries again.
- **"the CRM has no backup for today"** right after a deploy that happened after 02:00: harmless, the Worker asked for one and the next night is normal.

To see what is stored: Cloudflare dashboard, R2, `crm-homes-me-backups`. The Worker's own log (Workers, `crm-homes-me-backup`, Logs) has one line per run saying what it did.

## Changing it

- The Worker is deployed by hand: `cd deploy/backup-worker && npx wrangler deploy`. Its secrets: `npx wrangler secret put SIGNING_KEY` and `ALERT_TO` (comma-separated).
- Pushing the CRM does not redeploy the Worker, and the reverse.
