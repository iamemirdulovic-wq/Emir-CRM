import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createWriteStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setEnvForTesting } from '../config/env.js';
import { createApp } from '../http/app.js';
import { signedMessage } from '../http/routes/backup-ops.js';
import { closeTestDatabase, describeWithDb, execute, prepareTestDatabase, query, resetTables } from '../testing/db.js';
import { openBackup, readHeader } from './envelope.js';
import { restoreSqlFile } from './restore.js';
import { dumpConnection, listManifests, runBackup, type BackupManifest } from './store.js';

/**
 * The nightly backup is only a backup if it restores.
 *
 * This takes one through the whole road a real one takes — dump, gzip, lock
 * with the public key, write to disk, unlock with the private key, load into
 * an empty database — and then asks the server for CHECKSUM TABLE on every
 * table on both sides. On the engine CI runs, which is the one production
 * runs, so a value MariaDB would mangle on the way back fails here, not on
 * the night it is needed.
 */

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ed = generateKeyPairSync('ed25519');
const pem = (key: KeyObject): string => key.export({ type: 'spki', format: 'pem' }).toString();

describeWithDb('the nightly backup', () => {
  let dir = '';
  let manifest: BackupManifest;
  let restoredName = '';
  let server: Server;
  let base = '';

  beforeAll(async () => {
    process.env.BACKUP_PUBLIC_KEY = pem(rsa.publicKey);
    process.env.BACKUP_VERIFY_KEY = pem(ed.publicKey);
    dir = mkdtempSync(join(tmpdir(), 'crm-backup-test-'));
    process.env.BACKUP_DIR = dir;

    await prepareTestDatabase();
    await resetTables();

    /* Every awkward kind of value the CRM stores, in one table of its own. */
    await execute('DROP TABLE IF EXISTS backup_probe');
    await execute(`CREATE TABLE backup_probe (
      id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
      label VARCHAR(255) NULL,
      body LONGTEXT NULL,
      doc JSON NULL,
      raw BLOB NULL,
      at DATETIME(3) NULL,
      stamped TIMESTAMP(3) NULL DEFAULT NULL,
      day DATE NULL,
      price DECIMAL(20,6) NULL,
      ratio DOUBLE NULL,
      flag BIT(1) NULL,
      doubled BIGINT GENERATED ALWAYS AS (id * 2) VIRTUAL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await execute(
      `INSERT INTO backup_probe (id, label, body, doc, raw, at, stamped, day, price, ratio, flag) VALUES
       (18446744073709551615, ?, ?, ?, ?, '2026-12-01 00:00:00.123', '2026-12-07 23:59:59.999', '2026-02-28', 123456789012.123456, 0.1, b'1'),
       (2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
       (3, '', '', '{}', '', '1970-01-01 00:00:01.000', NULL, '1000-01-01', -0.000001, -1.5e300, b'0')`,
      [
        `Émir's "quote" \\ back\\slash; semicolon;`,
        'line one\nline two\r\nتجربة عربية 🏙️\u0000nul -- not a comment\n;',
        JSON.stringify({ name: 'محمد', budget: 1500000, tags: ['a;b', 'c\nd'] }),
        Buffer.from([0, 1, 2, 255, 10, 13, 39, 92, 59]),
      ],
    );
    /* Enough rows in a real table to span several INSERT batches. */
    const values = Array.from({ length: 3000 }, (_, i) => `(${1000 + i}, 'row ${i} ${'x'.repeat(200)}')`).join(',');
    await execute(`INSERT INTO backup_probe (id, label) VALUES ${values}`);

    manifest = await runBackup('test', { dir: join(dir, 'nightly') });

    server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    if (restoredName) {
      const admin = await adminConnection();
      await admin.query(`DROP DATABASE IF EXISTS \`${restoredName}\``);
      await admin.end();
    }
    await execute('DROP TABLE IF EXISTS backup_probe');
    delete process.env.BACKUP_PUBLIC_KEY;
    delete process.env.BACKUP_VERIFY_KEY;
    delete process.env.BACKUP_DIR;
    rmSync(dir, { recursive: true, force: true });
    setEnvForTesting(null);
    await closeTestDatabase();
  });

  async function adminConnection(): Promise<mysql.Connection> {
    const c = dumpConnection();
    return mysql.createConnection({ host: c.host, port: c.port, user: c.user, password: c.password });
  }

  async function unlockTo(file: string): Promise<string> {
    const sqlFile = join(dir, `${Date.now()}-${Math.random().toString(16).slice(2)}.sql`);
    const opened = openBackup(file, rsa.privateKey);
    await pipeline(opened.stream, createGunzip(), createWriteStream(sqlFile));
    return sqlFile;
  }

  it('writes a locked file and a manifest that describes it', () => {
    expect(manifest.id).toMatch(/^crm-\d{4}-\d{2}-\d{2}-\d{6}$/);
    expect(manifest.rows).toBeGreaterThanOrEqual(3003);
    expect(manifest.tables).toBeGreaterThan(50);
    expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(listManifests(join(dir, 'nightly'))[0]?.id).toBe(manifest.id);

    const file = join(dir, 'nightly', manifest.file);
    const bytes = readFileSync(file);
    /* Locked: none of the data is readable in the file itself. */
    expect(bytes.includes(Buffer.from('backup_probe'))).toBe(false);
    expect(bytes.includes(Buffer.from('INSERT INTO'))).toBe(false);
    const { header } = readHeader(file);
    expect(header.database).toBe(dumpConnection().database);
    expect(header.serverVersion).toBe(manifest.serverVersion);
  });

  it('restores into an empty database with every table identical', async () => {
    const sqlFile = await unlockTo(join(dir, 'nightly', manifest.file));
    restoredName = `${dumpConnection().database}_restored`.slice(0, 64);
    const target = { ...dumpConnection(), database: restoredName };
    const admin = await adminConnection();
    await admin.query(`DROP DATABASE IF EXISTS \`${restoredName}\``);
    await admin.end();

    const { statements } = await restoreSqlFile(sqlFile, target);
    expect(statements).toBeGreaterThan(100);

    const source = dumpConnection().database;
    const tables = (
      await query<{ name: string }>(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
        [source],
      )
    ).map((t) => t.name);
    const restoredTables = (
      await query<{ name: string }>(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
        [restoredName],
      )
    ).map((t) => t.name);
    expect(restoredTables).toEqual(tables);

    const list = (db: string) => tables.map((t) => `\`${db}\`.\`${t}\``).join(', ');
    const before = await query<{ Table: string; Checksum: string | null }>(`CHECKSUM TABLE ${list(source)}`);
    const after = await query<{ Table: string; Checksum: string | null }>(`CHECKSUM TABLE ${list(restoredName)}`);
    const strip = (rows: Array<{ Table: string; Checksum: string | null }>) =>
      rows.map((r) => [r.Table.split('.').pop(), String(r.Checksum)]);
    expect(strip(after)).toEqual(strip(before));

    /* And the awkward row, read back field by field. */
    const [probe] = await query<{ label: string; doc: unknown; raw: Buffer; doubled: string }>(
      `SELECT label, doc, raw, doubled FROM \`${restoredName}\`.backup_probe WHERE id = 18446744073709551615`,
    );
    expect(probe?.label).toBe(`Émir's "quote" \\ back\\slash; semicolon;`);
    expect(Buffer.from(probe!.raw)).toEqual(Buffer.from([0, 1, 2, 255, 10, 13, 39, 92, 59]));
  });

  it('refuses to load over a database that already has tables', async () => {
    const sqlFile = await unlockTo(join(dir, 'nightly', manifest.file));
    await expect(restoreSqlFile(sqlFile, { ...dumpConnection(), database: restoredName })).rejects.toThrow(/--replace/);
  });

  it('refuses a dump that was cut short', async () => {
    const sqlFile = await unlockTo(join(dir, 'nightly', manifest.file));
    const text = readFileSync(sqlFile, 'utf8');
    writeFileSync(sqlFile, text.slice(0, Math.floor(text.length / 2)));
    await expect(
      restoreSqlFile(sqlFile, { ...dumpConnection(), database: `${restoredName}_x`.slice(0, 64) }),
    ).rejects.toThrow(/cut short/);
  });

  it('refuses a locked file that was altered', async () => {
    const file = join(dir, 'nightly', manifest.file);
    const bytes = readFileSync(file);
    bytes[bytes.length - 40] = (bytes[bytes.length - 40] ?? 0) ^ 0xff;
    const altered = join(dir, 'altered.crmbk');
    writeFileSync(altered, bytes);
    await expect(unlockTo(altered)).rejects.toThrow(/integrity/);
  });

  describe('the copier’s signed door', () => {
    async function signed(method: string, path: string, body?: unknown, key = ed.privateKey): Promise<Response> {
      const time = String(Date.now());
      const raw = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const signature = sign(null, Buffer.from(signedMessage(method, path, time, raw)), key).toString('base64');
      return fetch(`${base}${path}`, {
        method,
        headers: {
          'x-crm-backup-time': time,
          'x-crm-backup-signature': signature,
          ...(raw ? { 'content-type': 'application/json' } : {}),
        },
        body: raw,
      });
    }

    it('turns away a request with no signature, or the wrong key', async () => {
      expect((await fetch(`${base}/api/ops/backup/status`)).status).toBe(401);
      const stranger = generateKeyPairSync('ed25519');
      expect((await signed('GET', '/api/ops/backup/status', undefined, stranger.privateKey)).status).toBe(401);
      expect((await fetch(`${base}/api/ops/backup/file/${manifest.id}`)).status).toBe(401);
    });

    it('lists the backups, hands over the locked file, and takes a receipt', async () => {
      const status = await signed('GET', '/api/ops/backup/status');
      expect(status.status).toBe(200);
      const body = (await status.json()) as { backups: BackupManifest[]; lastRun: { ok: boolean } };
      expect(body.backups[0]?.id).toBe(manifest.id);
      expect(body.lastRun.ok).toBe(true);

      const file = await signed('GET', `/api/ops/backup/file/${manifest.id}`);
      expect(file.status).toBe(200);
      const got = Buffer.from(await file.arrayBuffer());
      expect(got.equals(readFileSync(join(dir, 'nightly', manifest.file)))).toBe(true);

      expect((await signed('GET', '/api/ops/backup/file/..%2F..%2Fetc')).status).toBe(404);

      const receipt = await signed('POST', '/api/ops/backup/stored', { id: manifest.id, keys: [`daily/${manifest.file}`] });
      expect(receipt.status).toBe(200);
      expect(listManifests(join(dir, 'nightly'))[0]?.offsite?.keys).toEqual([`daily/${manifest.file}`]);
    });

    it('a body altered after signing is refused', async () => {
      const time = String(Date.now());
      const raw = Buffer.from(JSON.stringify({ id: manifest.id, keys: ['a'] }));
      const signature = sign(null, Buffer.from(signedMessage('POST', '/api/ops/backup/stored', time, raw)), ed.privateKey).toString('base64');
      const res = await fetch(`${base}/api/ops/backup/stored`, {
        method: 'POST',
        headers: { 'x-crm-backup-time': time, 'x-crm-backup-signature': signature, 'content-type': 'application/json' },
        body: JSON.stringify({ id: manifest.id, keys: ['b'] }),
      });
      expect(res.status).toBe(401);
    });
  });
});
