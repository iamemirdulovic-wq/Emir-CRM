/**
 * The off-site copier's door: `/api/ops/backup/*`.
 *
 * Nobody signs in here. Every request must carry an Ed25519 signature that
 * only `deploy/backup-worker` can make (its private key is a Cloudflare
 * secret; the public half is in `backup/keys.ts`), over the method, the path,
 * a timestamp within five minutes, and the body's sha256. So no password for
 * this endpoint lives on the server, and what it hands out is a `.crmbk` the
 * server itself cannot read.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { backupVerifyKey } from '../../backup/keys.js';
import {
  backupFilePath,
  backupRunning,
  isBackupId,
  lastRun,
  listManifests,
  markStored,
  runBackup,
} from '../../backup/store.js';
import { logger } from '../../lib/logger.js';

export const SIGNATURE_HEADER = 'x-crm-backup-signature';
export const TIME_HEADER = 'x-crm-backup-time';
const MAX_SKEW_MS = 5 * 60 * 1000;

/** What is signed. The Worker builds exactly the same string. */
export function signedMessage(method: string, path: string, time: string, body: Buffer | undefined): string {
  const bodyHash = createHash('sha256').update(body ?? Buffer.alloc(0)).digest('hex');
  return `${method.toUpperCase()}\n${path}\n${time}\n${bodyHash}`;
}

export function requireBackupSignature(req: Request, res: Response, next: NextFunction): void {
  const time = req.get(TIME_HEADER) ?? '';
  const signature = req.get(SIGNATURE_HEADER) ?? '';
  const at = Number(time);
  if (!time || !signature || !Number.isFinite(at) || Math.abs(Date.now() - at) > MAX_SKEW_MS) {
    res.status(401).json({ error: 'not signed' });
    return;
  }
  let ok = false;
  try {
    ok = verify(
      null,
      Buffer.from(signedMessage(req.method, req.originalUrl, time, req.rawBody), 'utf8'),
      createPublicKey(backupVerifyKey()),
      Buffer.from(signature, 'base64'),
    );
  } catch {
    ok = false;
  }
  if (!ok) {
    res.status(401).json({ error: 'not signed' });
    return;
  }
  next();
}

export const backupOpsRouter = Router();
backupOpsRouter.use(requireBackupSignature);

/** The newest backups on disk and how the last attempt went. */
backupOpsRouter.get('/status', (_req, res) => {
  res.json({
    now: new Date().toISOString(),
    running: backupRunning(),
    lastRun: lastRun(),
    backups: listManifests(),
  });
});

backupOpsRouter.get('/file/:id', (req, res) => {
  const id = String(req.params.id ?? '');
  const file = isBackupId(id) ? backupFilePath(id) : null;
  if (!file) {
    res.status(404).json({ error: 'no such backup' });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(statSync(file).size));
  res.setHeader('Cache-Control', 'no-store');
  createReadStream(file).pipe(res);
});

/** "Take one now": started in the background, the copier polls /status. */
backupOpsRouter.post('/run', (_req, res) => {
  const already = backupRunning();
  if (!already) {
    runBackup('requested by the off-site copier').catch((err: Error) =>
      logger.error('requested backup failed', { error: err.message }),
    );
  }
  res.status(202).json({ started: !already, running: true });
});

const storedBody = z.object({
  id: z.string().refine(isBackupId),
  keys: z.array(z.string().max(200)).min(1).max(10),
});

/** The copier's receipt, so the manifest says where the backup went. */
backupOpsRouter.post('/stored', (req, res) => {
  const parsed = storedBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'bad receipt' });
    return;
  }
  const manifest = markStored(parsed.data.id, parsed.data.keys);
  if (!manifest) {
    res.status(404).json({ error: 'no such backup' });
    return;
  }
  res.json({ ok: true });
});
