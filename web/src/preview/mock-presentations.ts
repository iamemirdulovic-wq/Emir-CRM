import { LEADS } from './data.js';
import type { MockRoute } from './mock-settings.js';

/**
 * Stand-in answers for `/v2/presentations` in the local preview (`VITE_PREVIEW=1`).
 *
 * Includes one completed presentation with a PDF card and client link, plus one
 * ask/confirm conversation so both states can be tried in light and dark mode
 * without touching George's PC.
 */

interface MockMessage {
  role: 'broker' | 'claude';
  kind: string;
  text: string;
  at: number;
  version: number | null;
}

interface MockVersion {
  n: number;
  at: number;
  pages: number | null;
  title: string;
  url: string;
}

interface MockConv {
  id: string;
  title: string;
  state: 'idle' | 'queued' | 'working';
  pc: boolean;
  updated: number;
  messages: MockMessage[];
  versions: MockVersion[];
  share: string | null;
}

const me = {
  slug: 'layla-hassan',
  name: 'Layla Hassan',
  title: 'Senior Property Advisor',
  email: 'layla@homes.me',
  photo: '',
  phone: '+971 50 412 8890',
  whatsapp: '+971 50 412 8890',
  number: '',
};

const now = Date.now();
const ID_ONE = 'a1b2c3d4e5f60718293a4b5c';
const ID_TWO = 'b2c3d4e5f60718293a4b5c6d';

const convs = new Map<string, MockConv>([
  [
    ID_ONE,
    {
      id: ID_ONE,
      title: 'Three Dubai Hills options for the Weber family',
      state: 'idle',
      pc: true,
      updated: now - 18 * 60_000,
      messages: [
        {
          role: 'broker',
          kind: '',
          text: 'Three 2-bedroom options under AED 2.8M in Dubai Hills for the Weber family from Munich, handover by 2028, payment plans side by side.',
          at: now - 25 * 60_000,
          version: null,
        },
        {
          role: 'claude',
          kind: 'confirm',
          text: [
            'Here is what I will put in the PDF:',
            'Title: Three Dubai Hills options for the Weber family',
            'For: The Weber family',
            'Projects: club place, hillsedge, parkwood',
            'Payment plans: shown, with a side by side page',
            'Your photo: left out (none on your profile yet)',
            'Shall I build it, or change something first?',
          ].join('\n'),
          at: now - 22 * 60_000,
          version: null,
        },
        {
          role: 'broker',
          kind: '',
          text: 'Yes, build it please.',
          at: now - 20 * 60_000,
          version: null,
        },
        {
          role: 'claude',
          kind: 'build',
          text: 'Your presentation is ready with catalog starting prices, 80/20 milestones, and a side-by-side comparison page.',
          at: now - 18 * 60_000,
          version: 1,
        },
      ],
      versions: [
        {
          n: 1,
          at: now - 18 * 60_000,
          pages: 7,
          title: 'Three Dubai Hills options for the Weber family',
          url: `/api/v2/presentations/${ID_ONE}/v1.pdf`,
        },
      ],
      share: 'https://homes.me/presentations/9f8e7d6c5b4a39281726354433221100',
    },
  ],
  [
    ID_TWO,
    {
      id: ID_TWO,
      title: 'Dubai Marina 6-month DLD sales report',
      state: 'idle',
      pc: true,
      updated: now - 2 * 3600_000,
      messages: [
        {
          role: 'broker',
          kind: '',
          text: 'Market report for Dubai Marina 2-bedroom apartments over the last 6 months.',
          at: now - 2 * 3600_000 - 120_000,
          version: null,
        },
        {
          role: 'claude',
          kind: 'ask',
          text: 'Should this report be addressed to a named client, and would you like only registered DLD sales or also two current off-plan launches in Dubai Marina?',
          at: now - 2 * 3600_000,
          version: null,
        },
      ],
      versions: [],
      share: null,
    },
  ],
]);

let seq = 10;
function nextHexId(): string {
  seq += 1;
  return `${seq.toString(16).padStart(8, '0')}f60718293a4b5c6d`;
}

export const PRESENTATION_ROUTES: MockRoute[] = [
  {
    method: 'GET',
    pattern: /^\/api\/v2\/presentations$/,
    handler: ({ query }) => {
      const leadId = query.get('lead');
      const found = leadId ? LEADS.find((l) => l.id === leadId) : null;
      return {
        me,
        ready: true,
        locked: false,
        pc: true,
        max: 4000,
        list: [...convs.values()]
          .sort((a, b) => b.updated - a.updated)
          .map((c) => ({
            id: c.id,
            title: c.title,
            state: c.state,
            versions: c.versions.length,
            updated: c.updated,
          })),
        lead: found
          ? {
              id: found.id,
              name: found.name,
              project: found.project,
              budget: found.budgetMax
                ? `AED ${found.budgetMax.toLocaleString('en-US')}`
                : (found.budgetMin ? `From AED ${found.budgetMin.toLocaleString('en-US')}` : null),
              unitType: found.unitType,
              language: found.language,
            }
          : null,
      };
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v2\/presentations$/,
    handler: ({ body }) => {
      const text = String(body.text ?? '').trim() || 'New presentation';
      const id = nextHexId();
      const t = Date.now();
      const created: MockConv = {
        id,
        title: text.slice(0, 60),
        state: 'idle',
        pc: true,
        updated: t,
        messages: [
          { role: 'broker', kind: '', text, at: t - 1000, version: null },
          {
            role: 'claude',
            kind: 'ask',
            text: 'Got it. Who should the presentation be prepared for, and should I include payment plan schedules and starting prices on each project page?',
            at: t,
            version: null,
          },
        ],
        versions: [],
        share: null,
      };
      convs.set(id, created);
      return created;
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v2\/presentations\/me$/,
    handler: ({ body }) => {
      me.phone = String(body.phone ?? '').trim();
      me.whatsapp = String(body.whatsapp ?? '').trim();
      return { ok: true, phone: me.phone, whatsapp: me.whatsapp };
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v2\/presentations\/me\/photo$/,
    handler: () => ({ ok: true, photo: me.photo }),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v2\/presentations\/([0-9a-f]{24})$/,
    handler: ({ params }) => {
      const c = convs.get(params[0] ?? '');
      if (!c) throw { status: 404, code: 'not_found', message: 'Presentation not found' };
      return c;
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v2\/presentations\/([0-9a-f]{24})\/message$/,
    handler: ({ params, body }) => {
      const c = convs.get(params[0] ?? '');
      if (!c) throw { status: 404, code: 'not_found', message: 'Presentation not found' };
      const text = String(body.text ?? '').trim();
      const t = Date.now();
      const nextVersion = c.versions.length + 1;
      c.messages.push({ role: 'broker', kind: '', text, at: t - 500, version: null });
      c.versions.push({
        n: nextVersion,
        at: t,
        pages: 6,
        title: c.title,
        url: `/api/v2/presentations/${c.id}/v${nextVersion}.pdf`,
      });
      c.messages.push({
        role: 'claude',
        kind: 'build',
        text: 'Done. Here is the updated PDF presentation.',
        at: t,
        version: nextVersion,
      });
      c.updated = t;
      return c;
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v2\/presentations\/([0-9a-f]{24})\/share$/,
    handler: ({ params }) => {
      const c = convs.get(params[0] ?? '');
      if (!c) throw { status: 404, code: 'not_found', message: 'Presentation not found' };
      c.share = c.share ?? 'https://homes.me/presentations/11223344556677889900aabbccddeeff';
      return c;
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/v2\/presentations\/([0-9a-f]{24})\/share$/,
    handler: ({ params }) => {
      const c = convs.get(params[0] ?? '');
      if (!c) throw { status: 404, code: 'not_found', message: 'Presentation not found' };
      c.share = null;
      return c;
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/v2\/presentations\/([0-9a-f]{24})$/,
    handler: ({ params }) => {
      convs.delete(params[0] ?? '');
      return { ok: true };
    },
  },
];
