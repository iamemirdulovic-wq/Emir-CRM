/**
 * The two PUBLIC keys the nightly backup needs. Neither is a secret: this
 * repository is public and that is fine, because a public key can only lock,
 * never unlock.
 *
 * - `BACKUP_PUBLIC_KEY` (RSA-4096) locks each dump. Its private half never
 *   touches this server, so a copy of the server, of `crm-backups/`, or of
 *   the R2 bucket is unreadable on its own. Whoever restores needs the private
 *   key, kept off this machine (see `docs/BACKUPS.md`).
 * - `BACKUP_VERIFY_KEY` (Ed25519) checks that a request for a backup really
 *   came from the off-site copier (`deploy/backup-worker`), which holds the
 *   signing half as a Cloudflare secret.
 *
 * Either can be replaced without a code change by setting the variable of the
 * same name to a PEM (`\n` written as a literal backslash-n is accepted).
 */

const DEFAULT_BACKUP_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAkafvNLlDgiXA5WnIvLRO
c1xLFCKsn5vY204ZftAQjCWMxcG+S2ZqYS5HBHeCTCeN4x6TpyVoPlDxWVti3Fh/
136O2kxwiugc5cpDUL+lsH1bV51aW4EopTVG5YtIOCPNZftBbMTp6vUkmh1/hztX
DYSKQJRyhsM2Mqd3UhO1nUnCZBCMkE4mYVyxz/cAxP/fcy0r9BoMJY+JLekZGNQv
Wm/7EeYcw0y3f75fXk2rBUL2aJFukLp2OP97jDugR5zeYRjLgVVxw1QwAYbrntlh
NTFioe2lQ//eTRJebFD4/Z+sL3ycCzc24USZ/52meAHW8Pb8NeFPUPtdMnrbyYO2
TtwDa5GRh/TQXPT13/dc8qHbazy+LeOQW89sR0sTp89Y51Pz/lO3DxDGbL/VCV9L
N1KkKQuLIz8MVKYw21S6d+deZxk4A9el4/dSWyyLQ268sx6wXvj7xPND0sgho2Uf
2WP5vpKqpCvEKn10aN00N0dX/7cAyexukTcVztCd5W3h8aDJMe8sUG1f46OH0BAZ
euxDT7QxVsezRkdEFfwGCY0YKQ50NDrKeTNDCJZrX0BCWwQpAY8usafYREcg/ud2
A2EfxmpSPZTAl1o68+Tf6/yu6cMcUOqQhCi4sv9nWuO7GQaX86hiN2izTfccX3lx
c8Yx40LNpUoqrzYDBHFbw/UCAwEAAQ==
-----END PUBLIC KEY-----
`;

const DEFAULT_BACKUP_VERIFY_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAVDoRkTvp1y5gKcsDWmZcnJKVoNqsaFjVtWgp4usA7M0=
-----END PUBLIC KEY-----
`;

function fromEnv(name: string): string | null {
  const value = process.env[name];
  if (!value || !value.trim()) return null;
  return value.replace(/\\n/g, '\n');
}

export function backupPublicKey(): string {
  return fromEnv('BACKUP_PUBLIC_KEY') ?? DEFAULT_BACKUP_PUBLIC_KEY;
}

export function backupVerifyKey(): string {
  return fromEnv('BACKUP_VERIFY_KEY') ?? DEFAULT_BACKUP_VERIFY_KEY;
}
