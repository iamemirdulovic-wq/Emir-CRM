/**
 * crm.homes.me's off-site backup copier (Cloudflare Worker).
 *
 * The CRM takes a locked dump at 02:00 Dubai (server/src/backup). From 02:30
 * this Worker asks the CRM for it, every hour until 06:30, and copies it into
 * the R2 bucket bound as BUCKET:
 *
 *   daily/crm-YYYY-MM-DD-HHMMSS.crmbk    kept 14 days
 *   weekly/crm-YYYY-MM-DD-HHMMSS.crmbk   every Friday's, kept 8 weeks
 *
 * The CRM never holds an R2 key: this Worker pulls, with requests signed by
 * an Ed25519 key that only it holds (secret SIGNING_KEY). The files are locked
 * with a public key whose private half is on neither side (docs/BACKUPS.md).
 *
 * The 06:30 run emails ALERT_TO if there is still no copy for the day, with
 * the reason the CRM gave (or that it did not answer at all).
 */

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;
const DAILY_KEEP_DAYS = 14;
const WEEKLY_KEEP_DAYS = 8 * 7;
/** The cron expression of the last run of the night, the one that alerts. */
const ALERT_CRON = '30 2 * * *';

function dubaiDate(now) {
  return new Date(now.getTime() + DUBAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** Friday in Dubai: the weekly copy. */
function isWeeklyDay(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 5;
}

function b64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = '';
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(bytes) {
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

/** SIGNING_KEY is the PKCS#8 PEM, base64-encoded once more so it fits on one line. */
async function signingKey(env) {
  const pem = new TextDecoder().decode(b64ToBytes(env.SIGNING_KEY));
  const der = b64ToBytes(pem.replace(/-----[^-]+-----/g, ''));
  return crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
}

/** Exactly what server/src/http/routes/backup-ops.ts verifies. */
async function crm(env, key, method, path, body) {
  const raw = body === undefined ? new Uint8Array(0) : new TextEncoder().encode(JSON.stringify(body));
  const time = String(Date.now());
  const message = `${method}\n${path}\n${time}\n${await sha256Hex(raw)}`;
  const signature = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(message));
  return fetch(`${env.CRM_URL}${path}`, {
    method,
    headers: {
      'x-crm-backup-time': time,
      'x-crm-backup-signature': bytesToB64(signature),
      'user-agent': 'crm-backup-worker',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : raw,
  });
}

async function listKeys(bucket, prefix) {
  const keys = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys.sort();
}

/** `daily/crm-2026-12-08-020000.crmbk` → `2026-12-08` */
function dateOfKey(key) {
  return /crm-(\d{4}-\d{2}-\d{2})-\d{6}\.crmbk$/.exec(key)?.[1] ?? null;
}

/** Drop copies past their time, but never below the count the policy promises. */
async function prune(bucket, prefix, keepDays, keepAtLeast, today) {
  const keys = await listKeys(bucket, prefix);
  const cutoff = new Date(`${today}T00:00:00Z`).getTime() - keepDays * 24 * 60 * 60 * 1000;
  const removable = keys.slice(0, Math.max(0, keys.length - keepAtLeast));
  const old = removable.filter((key) => {
    const date = dateOfKey(key);
    return date !== null && new Date(`${date}T00:00:00Z`).getTime() < cutoff;
  });
  if (old.length) await bucket.delete(old);
  return old;
}

async function putStream(bucket, key, stream, length, sha256, metadata) {
  const { readable, writable } = new FixedLengthStream(length);
  const piping = stream.pipeTo(writable);
  /* R2 checks the sha256 itself and refuses the object if it does not match. */
  const stored = await bucket.put(key, readable, {
    sha256,
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: metadata,
  });
  await piping;
  return stored;
}

async function alert(env, subject, lines) {
  const to = (env.ALERT_TO ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const text = [...lines, '', 'What to do: docs/BACKUPS.md in the Emir-CRM repository, "When the alert arrives".'].join('\n');
  for (const address of to) {
    await env.EMAIL.send({ to: address, from: env.ALERT_FROM, subject, text });
  }
  console.log(`alert sent to ${to.length}: ${subject}`);
}

/**
 * One pass. Returns what happened, for the log.
 * `final` is the last run of the night: if there is still nothing, alert.
 */
export async function copyTonight(env, now, final) {
  const today = dubaiDate(now);
  const stored = (await listKeys(env.BUCKET, `daily/crm-${today}-`))[0];
  if (stored) {
    if (isWeeklyDay(today) && !(await listKeys(env.BUCKET, `weekly/crm-${today}-`)).length) {
      /* Stored earlier tonight, on a run that died before the weekly copy. */
      const obj = await env.BUCKET.get(stored);
      const sha = obj.checksums.sha256 ? hex(obj.checksums.sha256) : undefined;
      await putStream(env.BUCKET, stored.replace(/^daily\//, 'weekly/'), obj.body, obj.size, sha, obj.customMetadata);
    }
    return { state: 'already stored', key: stored };
  }

  let reason;
  try {
    const key = await signingKey(env);
    const statusRes = await crm(env, key, 'GET', '/api/ops/backup/status');
    if (!statusRes.ok) throw new Error(`the CRM answered ${statusRes.status} to the status check`);
    const status = await statusRes.json();
    const backup = (status.backups ?? []).find((b) => b.dubaiDate === today);

    if (!backup) {
      const last = status.lastRun;
      if (status.running) {
        reason = 'the CRM was still taking the backup';
      } else {
        reason = last && last.ok === false
          ? `the CRM's last backup attempt (${last.startedAt}) failed: ${last.error}`
          : 'the CRM has no backup for today';
        /* Ask for one now, so the next run can collect it. */
        await crm(env, key, 'POST', '/api/ops/backup/run');
      }
      throw new Error(reason);
    }

    const fileRes = await crm(env, key, 'GET', `/api/ops/backup/file/${backup.id}`);
    if (!fileRes.ok || !fileRes.body) throw new Error(`the CRM answered ${fileRes.status} for the file`);
    const length = Number(fileRes.headers.get('content-length'));
    if (!length || length !== backup.bytes) throw new Error(`size mismatch: ${length} sent, ${backup.bytes} in the manifest`);

    const metadata = {
      createdAt: backup.createdAt,
      serverVersion: backup.serverVersion,
      tables: String(backup.tables),
      rows: String(backup.rows),
      keyId: backup.keyId,
    };
    const keys = [`daily/${backup.file}`];
    await putStream(env.BUCKET, keys[0], fileRes.body, length, backup.sha256, metadata);
    if (isWeeklyDay(today)) {
      const obj = await env.BUCKET.get(keys[0]);
      keys.push(`weekly/${backup.file}`);
      await putStream(env.BUCKET, keys[1], obj.body, obj.size, backup.sha256, metadata);
    }
    await crm(env, key, 'POST', '/api/ops/backup/stored', { id: backup.id, keys });

    const droppedDaily = await prune(env.BUCKET, 'daily/', DAILY_KEEP_DAYS, DAILY_KEEP_DAYS, today);
    const droppedWeekly = await prune(env.BUCKET, 'weekly/', WEEKLY_KEEP_DAYS, 8, today);
    return { state: 'stored', keys, bytes: length, rows: backup.rows, serverVersion: backup.serverVersion, droppedDaily, droppedWeekly };
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err);
    if (final) {
      await alert(env, `crm.homes.me: NO BACKUP for ${today}`, [
        `There is no off-site backup of crm.homes.me for ${today} (Dubai date).`,
        '',
        `Reason: ${reason}`,
        '',
        `The last good copies are in the R2 bucket, under daily/ and weekly/.`,
      ]);
    }
    return { state: 'not stored', reason, alerted: final };
  }
}

export default {
  async scheduled(event, env, ctx) {
    const result = await copyTonight(env, new Date(event.scheduledTime), event.cron === ALERT_CRON);
    console.log(JSON.stringify({ cron: event.cron, ...result }));
  },
  async fetch() {
    return new Response('Not found', { status: 404 });
  },
};
