import { createHmac, createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  secret: 'crm-shared-hmac-secret-at-least-32-bytes' as string | undefined,
  userRow: {
    id: 'u-tej',
    name: 'Tej Solanki',
    email: 'tej@homes.me',
    job_title: 'Senior Property Advisor',
    phone_e164: '+971501234567',
    role: 'agent',
    headline: null,
    public_phone: null,
    whatsapp: '+971501234567',
    languages: '["English","Hindi"]',
  } as Record<string, unknown> | null,
  leadRow: {
    id: 'opp-1',
    name: 'Mr. Weber',
    project_name: 'Palm Central',
    budget_raw: 'AED 5M to 10M',
    unit_type: '3 BR',
    language: 'en',
  } as Record<string, unknown> | null,
  executed: [] as Array<{ sql: string; params: unknown[] }>,
}));

vi.mock('../config/env.js', () => ({
  env: () => ({
    WEBSITE_FORM_HMAC_SECRET: state.secret,
  }),
}));

vi.mock('../db/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/client.js')>()),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes('FROM users u')) return state.userRow;
    if (sql.includes('FROM opportunities o')) return state.leadRow;
    return null;
  }),
  execute: vi.fn(async (sql: string, params?: unknown[]) => {
    state.executed.push({ sql, params: params ?? [] });
    return { affectedRows: 1 };
  }),
}));

vi.mock('../auth/scope.js', () => ({
  visibleUserIds: vi.fn(async () => ['u-tej']),
  ownerPredicate: vi.fn(() => ({ sql: '1=1', params: [] })),
}));

const {
  signCrmBridgeHeaders,
  rewriteListPayload,
  rewriteConvPayload,
  listPresentations,
  startPresentation,
  savePresentationContact,
} = await import('./presentations.js');

describe('CRM presentations proxy', () => {
  beforeEach(() => {
    state.secret = 'crm-shared-hmac-secret-at-least-32-bytes';
    state.executed = [];
  });

  it('signs requests with the exact SHA-256 body hash and HMAC format homes.me verifies', () => {
    const body = JSON.stringify({ text: 'Three villas in Dubai Hills' });
    const now = 1796400000000;
    const headers = signCrmBridgeHeaders(
      'crm-shared-hmac-secret-at-least-32-bytes',
      'POST',
      '/api/crm-presentations',
      { email: 'tej@homes.me', name: 'Tej Solanki', title: 'Advisor', phone: '+971501234567', whatsapp: '', languages: ['en', 'hi'] },
      body,
      now,
    );
    expect(headers['X-CRM-Time']).toBe('1796400000');
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const expectedSig = createHmac('sha256', 'crm-shared-hmac-secret-at-least-32-bytes')
      .update(`POST\n/api/crm-presentations\n1796400000\n${headers['X-CRM-User']}\n${bodyHash}`)
      .digest('hex');
    expect(headers['X-CRM-Sig']).toBe(expectedSig);
  });

  it('rewrites relative photo, PDF version URLs, and client share links for crm.homes.me', () => {
    const list = rewriteListPayload({
      me: { slug: 'tej-solanki', name: 'Tej Solanki', title: 'Advisor', email: 'tej@homes.me', photo: '/cms/media/abc.jpg', phone: '+971 50 123 4567', whatsapp: '', number: '' },
      ready: true,
      locked: false,
      pc: true,
      max: 4000,
      list: [{ id: 'a'.repeat(24), title: 'Palm Central', state: 'idle', versions: 1, updated: 100 }],
    });
    expect(list.me.photo).toBe('https://homes.me/cms/media/abc.jpg');

    const conv = rewriteConvPayload({
      id: 'a'.repeat(24),
      title: 'Palm Central',
      state: 'idle',
      pc: true,
      updated: 100,
      messages: [{ role: 'broker', kind: '', text: 'hi', at: 1, version: null }],
      versions: [{ n: 1, at: 2, pages: 6, title: 'Palm Central', url: `/api/presentations/${'a'.repeat(24)}/v1.pdf` }],
      share: `/presentations/${'b'.repeat(32)}`,
    });
    expect(conv.versions[0]?.url).toBe(`/api/v2/presentations/${'a'.repeat(24)}/v1.pdf`);
    expect(conv.share).toBe(`https://homes.me/presentations/${'b'.repeat(32)}`);
  });

  it('proxies list, lead prompt context, chat creation, and contact saving against homes.me', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/api/crm-presentations') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({
          me: { slug: 'tej-solanki', name: 'Tej Solanki', title: 'Senior Property Advisor', email: 'tej@homes.me', photo: '', phone: '+971 50 123 4567', whatsapp: '+971 50 123 4567', number: '' },
          ready: true,
          locked: false,
          pc: true,
          max: 4000,
          list: [],
        }), { status: 200 });
      }
      if (url.endsWith('/api/crm-presentations') && init?.method === 'POST') {
        return new Response(JSON.stringify({
          id: 'c'.repeat(24),
          title: 'Palm Central for Mr. Weber',
          state: 'queued',
          pc: true,
          updated: 200,
          messages: [{ role: 'broker', kind: '', text: 'Palm Central for Mr. Weber', at: 200, version: null }],
          versions: [],
          share: null,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, phone: '+971 58 592 3565', whatsapp: '+971 58 592 3565' }), { status: 200 });
    });

    const listed = await listPresentations({ id: 'u-tej', role: 'agent' } as never, 'opp-1', fetcher as never);
    expect(listed.ready).toBe(true);
    expect(listed.lead?.name).toBe('Mr. Weber');
    expect(listed.lead?.project).toBe('Palm Central');

    const started = await startPresentation({ id: 'u-tej', role: 'agent' } as never, 'Palm Central for Mr. Weber', fetcher as never);
    expect(started.id).toBe('c'.repeat(24));

    const saved = await savePresentationContact({ id: 'u-tej', role: 'agent' } as never, { phone: '+971 58 592 3565', whatsapp: '+971 58 592 3565' }, fetcher as never);
    expect(saved.ok).toBe(true);
    expect(calls.length).toBe(3);
  });
});
