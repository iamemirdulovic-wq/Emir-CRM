import { createHash, createHmac } from 'node:crypto';
import type { SessionUser } from '../auth/sessions.js';
import { ownerPredicate, visibleUserIds } from '../auth/scope.js';
import { env } from '../config/env.js';
import { execute, queryOne } from '../db/client.js';
import { AppError, badRequest, notFound, unauthorized } from '../lib/errors.js';

/**
 * Custom client PDF presentations inside the CRM (/v2/presentations).
 *
 * Shares the exact engine, D1 chat history, R2 PDFs, broker contact details
 * and unlisted client share links (`https://homes.me/presentations/{32-hex}`)
 * with `homes.me/studio/presentations` over an HMAC-SHA256 bridge signed with
 * `WEBSITE_FORM_HMAC_SECRET` (`CRM_WEBSITE_HMAC_SECRET` on the Worker).
 */

export const HOMES_ORIGIN = 'https://homes.me';
export const MAX_PRESENTATION_PHOTO_BYTES = 5 * 1024 * 1024;
const PRESENTATION_ID = /^[0-9a-f]{24}$/;

export interface CrmBridgeUser {
  email: string;
  name: string;
  title: string;
  phone: string;
  whatsapp: string;
  languages: string[];
}

export interface PresentationMe {
  slug: string;
  name: string;
  title: string;
  email: string;
  photo: string;
  phone: string;
  whatsapp: string;
  number: string;
}

export interface PresentationSummary {
  id: string;
  title: string;
  state: string;
  versions: number;
  updated: number;
}

export interface PresentationLeadHint {
  id: string;
  name: string;
  project: string | null;
  budget: string | null;
  unitType: string | null;
  language: string | null;
}

export interface PresentationListPayload {
  me: PresentationMe;
  ready: boolean;
  locked: boolean;
  pc: boolean;
  max: number;
  list: PresentationSummary[];
  lead?: PresentationLeadHint | null;
}

export interface PresentationMessage {
  role: 'broker' | 'claude';
  kind: string;
  text: string;
  at: number;
  version: number | null;
}

export interface PresentationVersion {
  n: number;
  at: number;
  pages: number | null;
  title: string;
  url: string;
}

export interface PresentationConvPayload {
  id: string;
  title: string;
  state: string;
  pc: boolean | null;
  updated: number;
  messages: PresentationMessage[];
  versions: PresentationVersion[];
  share: string | null;
}

const LANGUAGE_MAP: Record<string, string> = {
  en: 'en', english: 'en',
  ar: 'ar', arabic: 'ar',
  ru: 'ru', russian: 'ru',
  uk: 'uk', ukrainian: 'uk',
  hi: 'hi', hindi: 'hi',
  ur: 'ur', urdu: 'ur',
  zh: 'zh', chinese: 'zh', mandarin: 'zh',
  fr: 'fr', french: 'fr',
  de: 'de', german: 'de',
  es: 'es', spanish: 'es',
  it: 'it', italian: 'it',
  pt: 'pt', portuguese: 'pt',
  tr: 'tr', turkish: 'tr',
  fa: 'fa', persian: 'fa', farsi: 'fa',
  nl: 'nl', dutch: 'nl',
  pl: 'pl', polish: 'pl',
};

function parseLanguages(raw: unknown): string[] {
  let items: string[] = [];
  if (Array.isArray(raw)) {
    items = raw.map(String);
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      items = Array.isArray(parsed) ? parsed.map(String) : raw.split(',');
    } catch {
      items = raw.split(',');
    }
  }
  const codes = items
    .map((x) => LANGUAGE_MAP[x.trim().toLowerCase()] ?? '')
    .filter(Boolean);
  return [...new Set(codes)].slice(0, 12);
}

export function signCrmBridgeHeaders(
  secret: string,
  method: string,
  pathWithSearch: string,
  user: CrmBridgeUser,
  body: string | Buffer | Uint8Array = '',
  now = Date.now(),
): Record<string, string> {
  const t = Math.floor(now / 1000);
  const userHeader = Buffer.from(JSON.stringify(user), 'utf8').toString('base64url');
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  const bodyHash = createHash('sha256').update(buf).digest('hex');
  const sig = createHmac('sha256', secret)
    .update(`${method}\n${pathWithSearch}\n${t}\n${userHeader}\n${bodyHash}`)
    .digest('hex');
  return {
    'X-CRM-Time': String(t),
    'X-CRM-User': userHeader,
    'X-CRM-Sig': sig,
  };
}

function absolutePhoto(photo: string | undefined | null): string {
  const p = String(photo ?? '').trim();
  if (!p) return '';
  return p.startsWith('/') ? `${HOMES_ORIGIN}${p}` : p;
}

export function rewriteListPayload(raw: PresentationListPayload): PresentationListPayload {
  return {
    ...raw,
    me: {
      ...raw.me,
      photo: absolutePhoto(raw.me?.photo),
    },
  };
}

export function rewriteConvPayload(raw: PresentationConvPayload): PresentationConvPayload {
  return {
    ...raw,
    versions: (raw.versions ?? []).map((v) => ({
      ...v,
      url: `/api/v2/presentations/${raw.id}/v${v.n}.pdf`,
    })),
    share: raw.share
      ? (raw.share.startsWith('http') ? raw.share : `${HOMES_ORIGIN}${raw.share}`)
      : null,
  };
}

async function loadBridgeUser(userId: string): Promise<CrmBridgeUser> {
  const row = await queryOne<{
    id: string;
    name: string;
    email: string;
    job_title: string | null;
    phone_e164: string | null;
    role: string;
    headline: string | null;
    public_phone: string | null;
    whatsapp: string | null;
    languages: unknown;
  }>(
    `SELECT u.id, u.name, u.email, u.job_title, u.phone_e164, u.role,
            p.headline, p.public_phone, p.whatsapp, p.languages
       FROM users u
       LEFT JOIN agent_profiles p ON p.user_id = u.id
      WHERE u.id = ? AND u.is_active = 1`,
    [userId],
  );
  if (!row) throw unauthorized();
  const phone = row.public_phone || row.phone_e164 || '';
  const whatsapp = row.whatsapp || row.public_phone || row.phone_e164 || '';
  const defaultTitle = row.role === 'owner' ? 'Partner' : 'Property advisor';
  return {
    email: row.email.trim().toLowerCase(),
    name: row.name.trim(),
    title: (row.job_title || row.headline || defaultTitle).trim(),
    phone: phone.trim(),
    whatsapp: whatsapp.trim(),
    languages: parseLanguages(row.languages),
  };
}

async function loadLeadHint(viewer: SessionUser, opportunityId: string): Promise<PresentationLeadHint | null> {
  const id = opportunityId.trim();
  if (!id || id.length > 40) return null;
  const ids = await visibleUserIds(viewer);
  const scope = ownerPredicate('o.owner_user_id', ids);
  const row = await queryOne<{
    id: string;
    name: string | null;
    project_name: string | null;
    budget_raw: string | null;
    unit_type: string | null;
    language: string | null;
  }>(
    `SELECT o.id, c.full_name AS name, o.project_name, o.budget_raw, o.unit_type, c.language
       FROM opportunities o
       JOIN contacts c ON c.id = o.contact_id
      WHERE o.id = ? AND o.deleted_at IS NULL AND c.deleted_at IS NULL AND (${scope.sql})`,
    [id, ...scope.params],
  );
  if (!row) return null;
  return {
    id: row.id,
    name: row.name?.trim() || 'Client',
    project: row.project_name?.trim() || null,
    budget: row.budget_raw?.trim() || null,
    unitType: row.unit_type?.trim() || null,
    language: row.language?.trim() || null,
  };
}

function bridgeSecret(): string | null {
  const s = (env().WEBSITE_FORM_HMAC_SECRET ?? '').trim();
  return s.length >= 16 ? s : null;
}

function assertPresentationId(id: string): string {
  const clean = String(id ?? '').trim().toLowerCase();
  if (!PRESENTATION_ID.test(clean)) throw notFound('Presentation not found');
  return clean;
}

async function callHomesBridge(
  viewer: SessionUser,
  method: string,
  subPath: string,
  options: {
    body?: string | Buffer;
    contentType?: string;
    fetcher?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const secret = bridgeSecret();
  if (!secret) {
    throw new AppError(503, 'presentations_not_configured', 'Presentations need WEBSITE_FORM_HMAC_SECRET configured on this server.');
  }
  const crmUser = await loadBridgeUser(viewer.id);
  const pathWithSearch = `/api/crm-presentations${subPath}`;
  const rawBody = options.body ?? '';
  const sigHeaders = signCrmBridgeHeaders(secret, method, pathWithSearch, crmUser, rawBody);
  const headers: Record<string, string> = { ...sigHeaders };
  if (options.contentType) headers['content-type'] = options.contentType;
  const runFetch = options.fetcher ?? fetch;
  try {
    return await runFetch(`${HOMES_ORIGIN}${pathWithSearch}`, {
      method,
      headers,
      ...(method === 'GET' || method === 'HEAD' || rawBody === ''
        ? {}
        : { body: typeof rawBody === 'string' ? rawBody : new Uint8Array(rawBody) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 25_000),
    });
  } catch {
    throw new AppError(502, 'presentations_upstream_unreachable', 'Could not reach homes.me right now. Try again in a moment.');
  }
}

async function readBridgeJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const msg = (parsed as { error?: string } | null)?.error || `Presentations request failed (${res.status})`;
    throw new AppError(res.status, 'presentations_error', msg);
  }
  return parsed as T;
}

export async function listPresentations(
  viewer: SessionUser,
  leadId?: string | null,
  fetcher?: typeof fetch,
): Promise<PresentationListPayload> {
  const lead = leadId ? await loadLeadHint(viewer, leadId) : null;
  if (!bridgeSecret()) {
    const crmUser = await loadBridgeUser(viewer.id);
    return {
      me: {
        slug: '',
        name: crmUser.name,
        title: crmUser.title,
        email: crmUser.email,
        photo: '',
        phone: crmUser.phone,
        whatsapp: crmUser.whatsapp,
        number: '',
      },
      ready: false,
      locked: false,
      pc: false,
      max: 4000,
      list: [],
      lead,
    };
  }
  const res = await callHomesBridge(viewer, 'GET', '', { ...(fetcher ? { fetcher } : {}) });
  const data = rewriteListPayload(await readBridgeJson<PresentationListPayload>(res));
  return { ...data, lead };
}

export async function startPresentation(
  viewer: SessionUser,
  text: string,
  fetcher?: typeof fetch,
): Promise<PresentationConvPayload> {
  const res = await callHomesBridge(viewer, 'POST', '', {
    body: JSON.stringify({ text }),
    contentType: 'application/json',
    ...(fetcher ? { fetcher } : {}),
  });
  return rewriteConvPayload(await readBridgeJson<PresentationConvPayload>(res));
}

export async function getPresentation(
  viewer: SessionUser,
  id: string,
  fetcher?: typeof fetch,
): Promise<PresentationConvPayload> {
  const cleanId = assertPresentationId(id);
  const res = await callHomesBridge(viewer, 'GET', `/${cleanId}`, {
    ...(fetcher ? { fetcher } : {}),
    timeoutMs: 30_000,
  });
  return rewriteConvPayload(await readBridgeJson<PresentationConvPayload>(res));
}

export async function replyInPresentation(
  viewer: SessionUser,
  id: string,
  text: string,
  fetcher?: typeof fetch,
): Promise<PresentationConvPayload> {
  const cleanId = assertPresentationId(id);
  const res = await callHomesBridge(viewer, 'POST', `/${cleanId}/message`, {
    body: JSON.stringify({ text }),
    contentType: 'application/json',
    ...(fetcher ? { fetcher } : {}),
  });
  return rewriteConvPayload(await readBridgeJson<PresentationConvPayload>(res));
}

export async function sharePresentation(
  viewer: SessionUser,
  id: string,
  enable: boolean,
  fetcher?: typeof fetch,
): Promise<PresentationConvPayload> {
  const cleanId = assertPresentationId(id);
  const res = await callHomesBridge(viewer, enable ? 'POST' : 'DELETE', `/${cleanId}/share`, {
    ...(fetcher ? { fetcher } : {}),
  });
  return rewriteConvPayload(await readBridgeJson<PresentationConvPayload>(res));
}

export async function deletePresentation(
  viewer: SessionUser,
  id: string,
  fetcher?: typeof fetch,
): Promise<{ ok: boolean }> {
  const cleanId = assertPresentationId(id);
  const res = await callHomesBridge(viewer, 'DELETE', `/${cleanId}`, {
    ...(fetcher ? { fetcher } : {}),
  });
  return readBridgeJson<{ ok: boolean }>(res);
}

export async function savePresentationContact(
  viewer: SessionUser,
  input: { phone: string; whatsapp: string },
  fetcher?: typeof fetch,
): Promise<{ ok: boolean; phone: string; whatsapp: string }> {
  const res = await callHomesBridge(viewer, 'POST', '/me', {
    body: JSON.stringify(input),
    contentType: 'application/json',
    ...(fetcher ? { fetcher } : {}),
  });
  const saved = await readBridgeJson<{ ok: boolean; phone: string; whatsapp: string }>(res);
  // Keep CRM profile numbers filled in when blank so future emails/cards carry them too.
  await execute(
    `UPDATE agent_profiles
        SET public_phone = COALESCE(NULLIF(public_phone, ''), NULLIF(?, '')),
            whatsapp = COALESCE(NULLIF(whatsapp, ''), NULLIF(?, ''))
      WHERE user_id = ?`,
    [saved.phone.replace(/\s+/g, ''), saved.whatsapp.replace(/\s+/g, ''), viewer.id],
  ).catch(() => undefined);
  return saved;
}

export async function savePresentationPhoto(
  viewer: SessionUser,
  contentType: string,
  body: Buffer,
  fetcher?: typeof fetch,
): Promise<{ ok: boolean; photo: string }> {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(mime)) {
    throw badRequest('The photo must be a JPEG, PNG, WebP or AVIF.');
  }
  if (!body.length) throw badRequest('Choose a photo first.');
  if (body.length > MAX_PRESENTATION_PHOTO_BYTES) {
    throw badRequest('The photo must be 5 MB at most.');
  }
  const res = await callHomesBridge(viewer, 'POST', '/me/photo', {
    body,
    contentType: mime,
    ...(fetcher ? { fetcher } : {}),
    timeoutMs: 30_000,
  });
  const saved = await readBridgeJson<{ ok: boolean; photo: string }>(res);
  const fullPhoto = absolutePhoto(saved.photo);
  if (fullPhoto) {
    await execute(
      `UPDATE users SET photo_url = COALESCE(NULLIF(photo_url, ''), ?) WHERE id = ?`,
      [fullPhoto, viewer.id],
    ).catch(() => undefined);
  }
  return { ok: true, photo: fullPhoto };
}

export async function fetchPresentationPdf(
  viewer: SessionUser,
  id: string,
  version: number,
  download: boolean,
  fetcher?: typeof fetch,
): Promise<{ bytes: Buffer; contentDisposition: string }> {
  const cleanId = assertPresentationId(id);
  if (!Number.isInteger(version) || version < 1 || version > 200) {
    throw notFound('That version is not stored');
  }
  const search = download ? '?download=1' : '';
  const res = await callHomesBridge(viewer, 'GET', `/${cleanId}/v${version}.pdf${search}`, {
    ...(fetcher ? { fetcher } : {}),
    timeoutMs: 60_000,
  });
  if (!res.ok) {
    await readBridgeJson(res);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const contentDisposition = res.headers.get('content-disposition')
    ?? `${download ? 'attachment' : 'inline'}; filename="presentation-v${version}.pdf"`;
  return { bytes, contentDisposition };
}
