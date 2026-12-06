/**
 * Restore a nightly backup (`.crmbk`) into a database.
 *
 *   npm run restore-backup --workspace=server -- <file.crmbk> --db <name>
 *       [--host 127.0.0.1] [--port 3306] [--user root] [--password-env VAR]
 *       [--key <private-key.pem>] [--replace] [--sql-only <out.sql>]
 *
 * The private key comes from `--key`, else `CRM_BACKUP_PRIVATE_KEY_B64` (the
 * PEM, base64) in the environment or in `~/.heart/crm-backup.env`. The
 * password comes from `--password-env` (the NAME of a variable, never the
 * password itself on the command line, where any user can read it), else
 * `MYSQL_PWD`.
 *
 * It unlocks to a temporary .sql first, so the integrity check covers the
 * whole file before a single statement runs, and it refuses a database that
 * already has tables unless `--replace` says that is the point. Rehearse into
 * a throwaway database first; docs/BACKUPS.md has the whole procedure.
 */
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { openBackup } from './envelope.js';
import { restoreSqlFile } from './restore.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function privateKey(): string {
  const file = arg('--key');
  if (file) return readFileSync(file, 'utf8');
  let b64 = process.env.CRM_BACKUP_PRIVATE_KEY_B64;
  const envFile = join(homedir(), '.heart', 'crm-backup.env');
  if (!b64 && existsSync(envFile)) {
    b64 = /^CRM_BACKUP_PRIVATE_KEY_B64=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim();
  }
  if (!b64) throw new Error('no private key: pass --key, or set CRM_BACKUP_PRIVATE_KEY_B64');
  return Buffer.from(b64, 'base64').toString('utf8');
}

async function main(): Promise<void> {
  const file = process.argv[2];
  const sqlOnly = arg('--sql-only');
  const database = arg('--db');
  if (!file || file.startsWith('--') || (!database && !sqlOnly)) {
    console.error('usage: restore-backup <file.crmbk> --db <name> [--replace] | --sql-only <out.sql>');
    process.exit(2);
  }

  const work = mkdtempSync(join(tmpdir(), 'crm-restore-'));
  const sqlFile = sqlOnly ?? join(work, 'backup.sql');
  try {
    const opened = openBackup(file, privateKey());
    console.log(
      `[restore] ${file}: ${opened.header.database} on ${opened.header.serverVersion}, ` +
        `${opened.header.tables} tables, taken ${opened.header.createdAt}`,
    );
    await pipeline(opened.stream, createGunzip(), createWriteStream(sqlFile));
    console.log('[restore] unlocked and checked');
    if (sqlOnly) {
      console.log(`[restore] SQL written to ${sqlOnly}`);
      return;
    }

    const passwordEnv = arg('--password-env');
    const started = Date.now();
    const { statements } = await restoreSqlFile(
      sqlFile,
      {
        host: arg('--host') ?? '127.0.0.1',
        port: Number(arg('--port') ?? 3306),
        user: arg('--user') ?? 'root',
        password: (passwordEnv ? process.env[passwordEnv] : process.env.MYSQL_PWD) ?? '',
        database: database!,
      },
      {
        replace: process.argv.includes('--replace'),
        onProgress: (n) => process.stdout.write(`\r[restore] ${n} statements`),
      },
    );
    console.log(`\n[restore] done: ${statements} statements into ${database} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err: Error) => {
  console.error(`[restore] FAILED: ${err.message}`);
  process.exit(1);
});
