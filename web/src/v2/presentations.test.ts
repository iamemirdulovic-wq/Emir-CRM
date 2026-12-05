import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { groupsFor } from './nav.js';
import { PRESENTATION_ROUTES } from '../preview/mock-presentations.js';

function routesIn(appSource: string): string[] {
  return [...appSource.matchAll(/<Route\s[^>]*?\bpath="([^"]+)"/g)].map((m) => m[1] as string);
}

function linksIn(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/\bto="([^"]+)"/g)) {
    if ((m[1] as string).startsWith('/')) out.push(m[1] as string);
  }
  for (const m of source.matchAll(/\bto=\{`([^`]+)`\}/g)) {
    const raw = (m[1] as string).replace(/\$\{[^}]*\}/g, 'x');
    if (raw.startsWith('/')) out.push(raw);
  }
  for (const m of source.matchAll(/\bnavigate\(\s*(?:`([^`]+)`|'([^']+)')/g)) {
    const raw = (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, 'x');
    if (raw.startsWith('/')) out.push(raw);
  }
  return out;
}

function known(table: string[], link: string): boolean {
  const clean = (link.split(/[?#]/)[0] ?? '').replace(/\/+$/, '') || '/';
  return table.some((pattern) => {
    const regex = new RegExp(`^${pattern.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s)).join('/')}$`);
    return regex.test(clean);
  });
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC = path.join(HERE, '..');
const REPO_ROOT = path.join(WEB_SRC, '..', '..');
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

describe('v2 presentations screen, navigation, and preview routes', () => {
  it('places Presentations under PROJECTS for both owners and agents', () => {
    for (const role of ['owner', 'admin', 'manager', 'agent'] as const) {
      const projects = groupsFor(role).find((g) => g.label === 'PROJECTS');
      expect(projects?.items.some((i) => i.to === '/v2/presentations' && i.label === 'Presentations')).toBe(true);
    }
  });

  it('registers /v2/presentations and /v2/presentations/:id with no dead links', () => {
    const appSource = readFileSync(path.join(WEB_SRC, 'App.tsx'), 'utf8');
    const table = routesIn(appSource);
    expect(table).toContain('/v2/presentations');
    expect(table).toContain('/v2/presentations/:id');

    for (const rel of ['Presentations.tsx', 'Lead.tsx']) {
      const src = readFileSync(path.join(HERE, rel), 'utf8');
      const dead = linksIn(src).filter((link) => !known(table, link));
      expect(dead, `dead links in ${rel}`).toEqual([]);
    }
  });

  it('keeps presentations source, styles, and mocks free of em and en dashes', () => {
    const files = [
      path.join(HERE, 'Presentations.tsx'),
      path.join(WEB_SRC, 'styles', 'v2-presentations.css'),
      path.join(WEB_SRC, 'preview', 'mock-presentations.ts'),
      path.join(REPO_ROOT, 'server', 'src', 'v2', 'presentations.ts'),
      path.join(REPO_ROOT, 'server', 'src', 'v2', 'presentations.test.ts'),
    ];
    for (const file of files) {
      expect(DASH.test(readFileSync(file, 'utf8')), `${path.basename(file)} must hold no em/en dash`).toBe(false);
    }
  });

  it('supports listing, starting, building, and sharing presentations in preview mode', () => {
    const findRoute = (method: string, urlPath: string) => {
      for (const r of PRESENTATION_ROUTES) {
        if (r.method !== method) continue;
        const m = r.pattern.exec(urlPath);
        if (m) return { route: r, params: m.slice(1) };
      }
      return null;
    };

    const listMatch = findRoute('GET', '/api/v2/presentations');
    expect(listMatch).not.toBeNull();
    const initial = listMatch!.route.handler({ params: [], body: {}, query: new URLSearchParams() }) as {
      ready: boolean;
      list: Array<{ id: string }>;
    };
    expect(initial.ready).toBe(true);
    expect(initial.list.length).toBeGreaterThanOrEqual(2);

    const createMatch = findRoute('POST', '/api/v2/presentations');
    const created = createMatch!.route.handler({
      params: [],
      body: { text: 'Palm Jebel Ali villas for Mr. Costa' },
      query: new URLSearchParams(),
    }) as { id: string; messages: Array<{ kind: string }> };
    expect(created.id).toMatch(/^[0-9a-f]{24}$/);
    expect(created.messages[1]?.kind).toBe('ask');

    const replyMatch = findRoute('POST', `/api/v2/presentations/${created.id}/message`);
    const built = replyMatch!.route.handler({
      params: replyMatch!.params,
      body: { text: 'Yes, build it' },
      query: new URLSearchParams(),
    }) as { versions: Array<{ n: number; url: string }> };
    expect(built.versions[0]?.url).toBe(`/api/v2/presentations/${created.id}/v1.pdf`);

    const shareMatch = findRoute('POST', `/api/v2/presentations/${created.id}/share`);
    const shared = shareMatch!.route.handler({
      params: shareMatch!.params,
      body: {},
      query: new URLSearchParams(),
    }) as { share: string };
    expect(shared.share).toMatch(/^https:\/\/homes\.me\/presentations\/[0-9a-f]{32}$/);
  });
});
