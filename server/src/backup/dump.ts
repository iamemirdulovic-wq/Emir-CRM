/**
 * A database dump written in Node, over the CRM's own mysql2 driver.
 *
 * Why not `mysqldump`: the nightly backup runs inside the app on managed
 * hosting, where nothing guarantees the dump tool is installed or on the
 * app's PATH (SETUP_NEEDED.md §4 already has a "NO BACKUP TAKEN" fix-up for
 * exactly that), and a MySQL `mysqldump` against MariaDB fails on details
 * like column statistics. This needs nothing but the connection the CRM
 * already has, and `backup.integration.test.ts` proves a dump restores to the
 * same checksums on the engine CI runs, which is the one production runs.
 *
 * The output is plain SQL that the `mysql`/`mariadb` client can also load,
 * with ONE statement per line: every value goes through mysql2's escaping,
 * which writes a newline inside a string as `\n`, and the newlines SHOW CREATE
 * adds for layout are folded to spaces. One statement per line is what lets
 * `restore.ts` apply it without a SQL parser.
 */
import mysql from 'mysql2';
import type { Writable } from 'node:stream';

export type DumpConnection = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

export type DumpInfo = {
  database: string;
  serverVersion: string;
  tables: string[];
  views: string[];
};

export type DumpResult = DumpInfo & {
  rows: number;
  triggers: number;
};

/** Writes with backpressure, so a 500 MB table never sits in memory. */
function writer(out: Writable): (text: string) => Promise<void> {
  return (text) =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      out.once('error', onError);
      const ok = out.write(text, 'utf8');
      if (ok) {
        out.off('error', onError);
        resolve();
      } else {
        out.once('drain', () => {
          out.off('error', onError);
          resolve();
        });
      }
    });
}

const ident = (name: string): string => '`' + name.replace(/`/g, '``') + '`';

/** SHOW CREATE output as one line, without a DEFINER that may not exist where it is restored. */
function oneLine(sql: string): string {
  return sql
    .replace(/\s+DEFINER=`[^`]*`@`[^`]*`/g, '')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * One value as SQL, through mysql2's own escaping (bytes become X'…'). An
 * object here would be a column the typeCast above failed to read as text,
 * and mysql2 would escape it to nothing, silently: refuse it instead.
 */
function literal(value: unknown): string {
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    throw new Error('backup: a column arrived as an object, not text; the dump would lose it');
  }
  return mysql.escape(value as Parameters<typeof mysql.escape>[0]);
}

/** An INSERT holds this many bytes of values at most, well under any max_allowed_packet. */
const BATCH_BYTES = 512 * 1024;

/**
 * Dump every table, view and trigger of `conn.database` to `makeOut(info)`.
 *
 * `makeOut` is called once the list of tables and the server version are
 * known, so the caller can put them in the file's header.
 */
export async function dumpDatabase(
  conn: DumpConnection,
  makeOut: (info: DumpInfo) => Writable,
): Promise<DumpResult> {
  const connection = mysql.createConnection({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    charset: 'utf8mb4_unicode_ci',
    timezone: 'Z',
    /* Values exactly as stored: dates as their text, big integers and
       decimals as strings, so nothing passes through a JavaScript number or a
       Date and comes back different. */
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    typeCast(field, next) {
      /* A JSON column arrives parsed: on MySQL by its type, on MariaDB 10.5+
         by the `json` format in its extended metadata (a LONGTEXT
         underneath). Parsed, `{}` escaped to nothing and the restore failed;
         read as text, it is written back byte for byte. */
      const extended = (field as { extendedFormat?: string }).extendedFormat;
      if (field.type === 'JSON' || extended === 'json') return field.string('utf8');
      return next();
    },
  });
  const db = connection.promise();

  try {
    await db.query(`SET SESSION time_zone = '+00:00'`);
    await db.query(`SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
    /* One snapshot for the whole dump: rows added while it runs are either
       all in or all out, and nobody is locked out of the CRM meanwhile. */
    await db.query(`START TRANSACTION WITH CONSISTENT SNAPSHOT`);

    const [versionRows] = await db.query<mysql.RowDataPacket[]>('SELECT VERSION() AS v');
    const serverVersion = String(versionRows[0]?.v ?? 'unknown');

    const [all] = await db.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
    );
    const tables = all.filter((t) => t.type === 'BASE TABLE').map((t) => String(t.name));
    const views = all.filter((t) => t.type === 'VIEW').map((t) => String(t.name));

    const info: DumpInfo = { database: conn.database, serverVersion, tables, views };
    const out = makeOut(info);
    const write = writer(out);

    await write(`-- CRM backup of ${conn.database}, ${new Date().toISOString()}, server ${serverVersion}\n`);
    await write(`-- One statement per line. Load with scripts/restore-backup or the mysql client.\n`);
    await write(`SET NAMES utf8mb4;\n`);
    await write(`SET time_zone = '+00:00';\n`);
    await write(`SET FOREIGN_KEY_CHECKS = 0;\n`);
    await write(`SET UNIQUE_CHECKS = 0;\n`);
    await write(`SET sql_mode = 'NO_AUTO_VALUE_ON_ZERO';\n`);

    let rows = 0;
    for (const table of tables) {
      const [create] = await db.query<mysql.RowDataPacket[]>(`SHOW CREATE TABLE ${ident(table)}`);
      const createSql = String(create[0]?.['Create Table'] ?? '');
      await write(`DROP TABLE IF EXISTS ${ident(table)};\n`);
      await write(`${oneLine(createSql)};\n`);

      /* Generated columns are computed by the server and refuse a value. */
      const [cols] = await db.query<mysql.RowDataPacket[]>(
        `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND IS_GENERATED = 'NEVER'
          ORDER BY ORDINAL_POSITION`,
        [table],
      );
      const columns = cols.map((c) => String(c.name));
      if (columns.length === 0) continue;
      const head = `INSERT INTO ${ident(table)} (${columns.map(ident).join(', ')}) VALUES `;

      const stream = connection
        .query({ sql: `SELECT ${columns.map(ident).join(', ')} FROM ${ident(table)}`, rowsAsArray: true })
        .stream({ highWaterMark: 500 });

      let batch: string[] = [];
      let batchBytes = 0;
      for await (const row of stream as AsyncIterable<unknown[]>) {
        const tuple = '(' + row.map(literal).join(',') + ')';
        batch.push(tuple);
        batchBytes += tuple.length;
        rows += 1;
        if (batchBytes >= BATCH_BYTES) {
          await write(head + batch.join(',') + ';\n');
          batch = [];
          batchBytes = 0;
        }
      }
      if (batch.length) await write(head + batch.join(',') + ';\n');
    }

    for (const view of views) {
      const [create] = await db.query<mysql.RowDataPacket[]>(`SHOW CREATE VIEW ${ident(view)}`);
      await write(`DROP VIEW IF EXISTS ${ident(view)};\n`);
      await write(`${oneLine(String(create[0]?.['Create View'] ?? ''))};\n`);
    }

    const [triggerRows] = await db.query<mysql.RowDataPacket[]>(
      `SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()`,
    );
    for (const trigger of triggerRows) {
      const [create] = await db.query<mysql.RowDataPacket[]>(`SHOW CREATE TRIGGER ${ident(String(trigger.name))}`);
      await write(`DROP TRIGGER IF EXISTS ${ident(String(trigger.name))};\n`);
      await write(`${oneLine(String(create[0]?.['SQL Original Statement'] ?? ''))};\n`);
    }

    await write(`SET FOREIGN_KEY_CHECKS = 1;\n`);
    await write(`SET UNIQUE_CHECKS = 1;\n`);
    await write(`-- end of backup: ${tables.length} tables, ${rows} rows\n`);
    await db.query('COMMIT');

    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(() => resolve());
    });
    return { ...info, rows, triggers: triggerRows.length };
  } finally {
    await db.end().catch(() => undefined);
  }
}
