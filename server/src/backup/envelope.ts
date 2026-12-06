/**
 * The locked file a nightly backup is written as: `.crmbk`.
 *
 *   "CRMBK1\n"                      7 bytes, so a stray file is recognisable
 *   u32 big-endian + JSON header    what it is, when, from where (not secret)
 *   u16 big-endian + wrapped key    a fresh AES-256 key, locked with RSA-OAEP-SHA256
 *   12 bytes                        the GCM nonce
 *   ...                             AES-256-GCM of the gzipped SQL
 *   16 bytes                        the GCM tag
 *
 * The header is the GCM "additional data", so it cannot be edited without the
 * tag failing. Only the RSA private key, which never touches the server, can
 * unwrap the AES key: the server can write backups but cannot read them.
 */
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyLike,
} from 'node:crypto';
import { createReadStream, openSync, readSync, closeSync, statSync } from 'node:fs';
import { Transform, type Readable } from 'node:stream';

export const MAGIC = Buffer.from('CRMBK1\n', 'utf8');

export type BackupHeader = {
  /** Format version. */
  v: 1;
  /** sha256 of the public key (DER), first 16 hex: which private key opens it. */
  keyId: string;
  createdAt: string;
  database: string;
  /** `SELECT VERSION()` on the server that was dumped. */
  serverVersion: string;
  tables: number;
};

export function keyIdOf(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}

/**
 * A stream that turns plain bytes (the gzipped dump) into a `.crmbk`.
 *
 * The header is written first, so it holds only what is known before the dump
 * starts; the row count goes in the manifest beside the file.
 */
export function encryptStream(publicKeyPem: string, header: BackupHeader): Transform {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const wrapped = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    key,
  );
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(headerBytes);
  let started = false;

  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (!started) {
        started = true;
        this.push(Buffer.concat([MAGIC, u32(headerBytes.length), headerBytes, u16(wrapped.length), wrapped, iv]));
      }
      done(null, cipher.update(chunk));
    },
    flush(done) {
      if (!started) {
        this.push(Buffer.concat([MAGIC, u32(headerBytes.length), headerBytes, u16(wrapped.length), wrapped, iv]));
      }
      const last = cipher.final();
      done(null, Buffer.concat([last, cipher.getAuthTag()]));
    },
  });
}

export type OpenedBackup = {
  header: BackupHeader;
  /** The gzipped SQL. Throws at the end of the stream if the file was altered. */
  stream: Readable;
};

/** Read the header of a `.crmbk` without the private key. */
export function readHeader(file: string): { header: BackupHeader; bodyStart: number; wrapped: Buffer; iv: Buffer; headerBytes: Buffer } {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length + 4);
    readSync(fd, head, 0, head.length, 0);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not a CRM backup (.crmbk) file');
    const headerLen = head.readUInt32BE(MAGIC.length);
    if (headerLen > 1_000_000) throw new Error('backup header is implausibly large');
    let pos = head.length;
    const headerBytes = Buffer.alloc(headerLen);
    readSync(fd, headerBytes, 0, headerLen, pos);
    pos += headerLen;
    const lenBuf = Buffer.alloc(2);
    readSync(fd, lenBuf, 0, 2, pos);
    pos += 2;
    const wrapped = Buffer.alloc(lenBuf.readUInt16BE());
    readSync(fd, wrapped, 0, wrapped.length, pos);
    pos += wrapped.length;
    const iv = Buffer.alloc(12);
    readSync(fd, iv, 0, 12, pos);
    pos += 12;
    return { header: JSON.parse(headerBytes.toString('utf8')) as BackupHeader, bodyStart: pos, wrapped, iv, headerBytes };
  } finally {
    closeSync(fd);
  }
}

/** Unlock a `.crmbk` with the private key. */
export function openBackup(file: string, privateKey: KeyLike | string): OpenedBackup {
  const { header, bodyStart, wrapped, iv, headerBytes } = readHeader(file);
  const size = statSync(file).size;
  if (size < bodyStart + 16) throw new Error('backup file is truncated');

  const tag = Buffer.alloc(16);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, tag, 0, 16, size - 16);
  } finally {
    closeSync(fd);
  }

  const key = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    wrapped,
  );
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(tag);

  const body = size - 16 > bodyStart ? createReadStream(file, { start: bodyStart, end: size - 17 }) : null;
  const out = new Transform({
    transform(chunk: Buffer, _enc, done) {
      done(null, decipher.update(chunk));
    },
    flush(done) {
      try {
        done(null, decipher.final());
      } catch {
        done(new Error('backup file failed its integrity check (altered, truncated or the wrong key)'));
      }
    },
  });
  if (body) {
    body.on('error', (err) => out.destroy(err));
    body.pipe(out);
  } else {
    out.end();
  }
  return { header, stream: out };
}
