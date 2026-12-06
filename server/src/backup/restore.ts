/**
 * Load a dump made by `dump.ts` into a database.
 *
 * One statement per line is the dump's contract, so this reads lines and runs
 * each one; `--` lines are comments. A dump that does not end with its
 * "-- end of backup" line was cut short, and is refused before anything runs
 * against a database that matters (the caller decrypts to a file first, so
 * the whole file is checked before the first statement).
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import mysql from 'mysql2/promise';
import type { DumpConnection } from './dump.js';

const ident = (name: string): string => '`' + name.replace(/`/g, '``') + '`';

/** True when the SQL file ends with the dump's completion line. */
export async function dumpIsComplete(sqlFile: string): Promise<boolean> {
  let last = '';
  const lines = createInterface({ input: createReadStream(sqlFile, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) last = line;
  return last.startsWith('-- end of backup:');
}

export type RestoreOptions = {
  /** Allow loading into a database that already has tables (they are replaced). */
  replace?: boolean;
  onProgress?: (statements: number) => void;
};

export async function restoreSqlFile(
  sqlFile: string,
  target: DumpConnection,
  options: RestoreOptions = {},
): Promise<{ statements: number }> {
  if (!(await dumpIsComplete(sqlFile))) {
    throw new Error('the dump has no "-- end of backup" line: it was cut short, refusing to load it');
  }

  const admin = await mysql.createConnection({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await admin.query(`CREATE DATABASE IF NOT EXISTS ${ident(target.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    const [existing] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`,
      [target.database],
    );
    if (Number(existing[0]?.n ?? 0) > 0 && !options.replace) {
      throw new Error(
        `database ${target.database} already has ${existing[0]?.n} tables; pass --replace to overwrite it`,
      );
    }
  } finally {
    await admin.end();
  }

  const conn = await mysql.createConnection({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database: target.database,
    charset: 'utf8mb4_unicode_ci',
  });
  let statements = 0;
  try {
    const lines = createInterface({ input: createReadStream(sqlFile, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim() || line.startsWith('--')) continue;
      await conn.query(line);
      statements += 1;
      if (statements % 200 === 0) options.onProgress?.(statements);
    }
  } finally {
    await conn.end();
  }
  return { statements };
}
