/**
 * The nightly backup, on this server: dump, gzip, lock, write to disk.
 *
 * Each run leaves two files in `<BACKUP_DIR>/nightly/`:
 *   crm-2026-12-08-020000.crmbk   the locked dump (see envelope.ts)
 *   crm-2026-12-08-020000.json    its manifest: size, sha256, counts, and,
 *                                 once the off-site copier confirms it, where
 *                                 it was stored
 * plus `last-run.json`, the outcome of the latest attempt, failures included,
 * so the copier can say WHY there is no backup in the email it sends.
 *
 * This disk copy is not the backup: it lives on the server it protects. The
 * backup is the copy `deploy/backup-worker` pulls into Cloudflare R2 (14
 * daily, 8 weekly). The disk keeps the last few, so the copier can catch up
 * after a missed night.
 */
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { dumpDatabase, type DumpConnection } from './dump.js';
import { encryptStream, keyIdOf } from './envelope.js';
import { backupPublicKey } from './keys.js';

export type BackupManifest = {
  id: string;
  file: string;
  bytes: number;
  sha256: string;
  createdAt: string;
  /** The Dubai calendar date the backup belongs to. */
  dubaiDate: string;
  database: string;
  serverVersion: string;
  tables: number;
  rows: number;
  durationMs: number;
  reason: string;
  keyId: string;
  offsite?: { storedAt: string; keys: string[] };
};

export type LastRun = {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
  id: string | null;
  error: string | null;
  reason: string;
};

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ID_PATTERN = /^crm-\d{4}-\d{2}-\d{2}-\d{6}$/;

/** Same default as scripts/backup-db.mjs: beside the checkout, so a deploy cannot delete it. */
export function nightlyDir(): string {
  const base = process.env.BACKUP_DIR ?? resolve(REPO_ROOT, '..', 'crm-backups');
  return join(base, 'nightly');
}

/** How many locked dumps stay on the server's disk. R2 keeps the history. */
const KEEP_LOCAL = 5;

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;

function dubaiStamp(now: Date): { id: string; dubaiDate: string } {
  const iso = new Date(now.getTime() + DUBAI_OFFSET_MS).toISOString();
  const dubaiDate = iso.slice(0, 10);
  return { id: `crm-${dubaiDate}-${iso.slice(11, 19).replace(/:/g, '')}`, dubaiDate };
}

export function isBackupId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export function dumpConnection(): DumpConnection {
  const cfg = env();
  if (cfg.DATABASE_URL) {
    const url = new URL(cfg.DATABASE_URL);
    return {
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    };
  }
  return { host: cfg.DB_HOST, port: cfg.DB_PORT, user: cfg.DB_USER, password: cfg.DB_PASSWORD, database: cfg.DB_NAME };
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function listManifests(dir = nightlyDir()): BackupManifest[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json') && isBackupId(name.slice(0, -5)))
    .sort()
    .reverse()
    .map((name) => readJson<BackupManifest>(join(dir, name)))
    .filter((m): m is BackupManifest => m !== null && existsSync(join(dir, m.file)));
}

export function lastRun(dir = nightlyDir()): LastRun | null {
  return readJson<LastRun>(join(dir, 'last-run.json'));
}

export function backupFilePath(id: string, dir = nightlyDir()): string | null {
  if (!isBackupId(id)) return null;
  const file = join(dir, `${id}.crmbk`);
  return existsSync(file) ? file : null;
}

/** The copier's receipt: this backup is safe off the server. */
export function markStored(id: string, keys: string[], dir = nightlyDir()): BackupManifest | null {
  if (!isBackupId(id)) return null;
  const file = join(dir, `${id}.json`);
  const manifest = readJson<BackupManifest>(file);
  if (!manifest) return null;
  manifest.offsite = { storedAt: new Date().toISOString(), keys };
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  return manifest;
}

function prune(dir: string): void {
  for (const manifest of listManifests(dir).slice(KEEP_LOCAL)) {
    for (const name of [manifest.file, `${manifest.id}.json`]) {
      try {
        unlinkSync(join(dir, name));
      } catch {
        /* already gone */
      }
    }
  }
  /* A `.part` left by a run that died mid-write. */
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.part'))) {
    const path = join(dir, name);
    if (Date.now() - statSync(path).mtimeMs > 6 * 60 * 60 * 1000) {
      try {
        unlinkSync(path);
      } catch {
        /* ignore */
      }
    }
  }
}

let running: Promise<BackupManifest> | null = null;

export function backupRunning(): boolean {
  return running !== null;
}

/**
 * Take a backup now. Two callers at once share one run rather than dumping
 * twice: the nightly job and the copier's "run one now" can overlap.
 */
export function runBackup(
  reason: string,
  options: { dir?: string; connection?: DumpConnection; now?: Date } = {},
): Promise<BackupManifest> {
  if (running) return running;
  running = takeBackup(reason, options).finally(() => {
    running = null;
  });
  return running;
}

async function takeBackup(
  reason: string,
  options: { dir?: string; connection?: DumpConnection; now?: Date },
): Promise<BackupManifest> {
  const dir = options.dir ?? nightlyDir();
  mkdirSync(dir, { recursive: true });
  const started = options.now ?? new Date();
  const { id, dubaiDate } = dubaiStamp(started);
  const run: LastRun = { startedAt: started.toISOString(), finishedAt: null, ok: null, id, error: null, reason };
  const lastRunFile = join(dir, 'last-run.json');
  writeFileSync(lastRunFile, JSON.stringify(run, null, 2));

  const finalFile = join(dir, `${id}.crmbk`);
  const partFile = `${finalFile}.part`;
  const publicKey = backupPublicKey();
  const keyId = keyIdOf(publicKey);
  const hash = createHash('sha256');
  let bytes = 0;

  try {
    let written: Promise<void> | null = null;
    const result = await dumpDatabase(options.connection ?? dumpConnection(), (info) => {
      const sql = new PassThrough();
      const tally = new Transform({
        transform(chunk: Buffer, _enc, done) {
          hash.update(chunk);
          bytes += chunk.length;
          done(null, chunk);
        },
      });
      written = pipeline(
        sql,
        createGzip({ level: 6 }),
        encryptStream(publicKey, {
          v: 1,
          keyId,
          createdAt: started.toISOString(),
          database: info.database,
          serverVersion: info.serverVersion,
          tables: info.tables.length,
        }),
        tally,
        createWriteStream(partFile),
      );
      /* Surface a disk error through the dump rather than leaving it unhandled. */
      written.catch((err: Error) => sql.destroy(err));
      return sql;
    });
    await written;
    renameSync(partFile, finalFile);

    const manifest: BackupManifest = {
      id,
      file: `${id}.crmbk`,
      bytes,
      sha256: hash.digest('hex'),
      createdAt: started.toISOString(),
      dubaiDate,
      database: result.database,
      serverVersion: result.serverVersion,
      tables: result.tables.length,
      rows: result.rows,
      durationMs: Date.now() - started.getTime(),
      reason,
      keyId,
    };
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(manifest, null, 2));
    writeFileSync(lastRunFile, JSON.stringify({ ...run, finishedAt: new Date().toISOString(), ok: true }, null, 2));
    prune(dir);
    logger.info('backup written', { id, bytes, tables: manifest.tables, rows: manifest.rows, ms: manifest.durationMs });
    return manifest;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeFileSync(
      lastRunFile,
      JSON.stringify({ ...run, finishedAt: new Date().toISOString(), ok: false, error: message }, null, 2),
    );
    try {
      unlinkSync(partFile);
    } catch {
      /* never written */
    }
    logger.error('backup failed', { id, error: message });
    throw err;
  }
}
