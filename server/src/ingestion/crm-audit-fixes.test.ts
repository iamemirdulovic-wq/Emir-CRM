import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  opportunity: null as Record<string, unknown> | null,
  contact: null as Record<string, unknown> | null,
  fieldMappings: [] as Array<Record<string, unknown>>,
  whatsappOutcome: {
    sent: false,
    failed: true,
    errorCode: 'whatsapp_not_connected',
    errorMessage: 'Not sent',
    messageId: 'm1',
  } as Record<string, unknown>,
  emailOutcome: {
    sent: false,
    blocked: { allowed: false, reason: 'email_disabled', message: 'Disabled' },
    retryable: false,
  } as Record<string, unknown>,
  movedStages: [] as Array<Record<string, unknown>>,
  insertedTasks: [] as Array<unknown[]>,
  autoAssign: false,
}));

vi.mock('../db/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/client.js')>()),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes('FROM opportunities')) return state.opportunity;
    if (sql.includes('FROM contacts')) return state.contact;
    if (sql.includes('FROM users')) return { id: 'u1', name: 'Nelson' };
    if (sql.includes('FROM workflow_runs')) return { id: 'run-1', current_step: null };
    return null;
  }),
  query: vi.fn(async (sql: string) => {
    if (sql.includes('FROM opportunities') && sql.includes('is_vip')) {
      return [{ id: 'o1', contact_id: 'c1', is_vip: 0 }];
    }
    return [];
  }),
  execute: vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('INSERT INTO tasks')) state.insertedTasks.push(params ?? []);
    return { affectedRows: 1 };
  }),
  withTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  withRetryingTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
}));

vi.mock('./field-map.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./field-map.js')>()),
  loadFieldMappings: vi.fn(async () => []),
}));

vi.mock('../messaging/send.js', () => ({
  sendWhatsApp: vi.fn(async () => state.whatsappOutcome),
}));

vi.mock('../messaging/email/send.js', () => ({
  sendEmail: vi.fn(async () => state.emailOutcome),
}));

vi.mock('../services/opportunities.js', () => ({
  moveStage: vi.fn(async (input: Record<string, unknown>) => {
    state.movedStages.push(input);
  }),
}));

vi.mock('../jobs/queue.js', () => ({
  enqueue: vi.fn(async () => 'job-1'),
  cancelJobs: vi.fn(async () => 0),
}));

vi.mock('../workflows/runs.js', () => ({
  findRunningRun: vi.fn(async () => ({ id: 'run-1', current_step: null })),
  startRun: vi.fn(async () => 'run-1'),
  setStep: vi.fn(async () => undefined),
  completeRun: vi.fn(async () => undefined),
  cancelRuns: vi.fn(async () => undefined),
}));

vi.mock('../audit/audit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../audit/audit.js')>()),
  writeAudit: vi.fn(async () => undefined),
}));

vi.mock('../config/company.js', () => ({
  companyDetails: vi.fn(async () => ({ name: 'Emigeo Homes' })),
  displayName: vi.fn(() => 'Emigeo Homes'),
}));

vi.mock('../routing/settings.js', () => ({
  routingSettings: vi.fn(async () => ({ autoAssign: state.autoAssign })),
}));

const { shouldContinue, runWorkflowBStep } = await import('../workflows/workflow-b.js');
const { normalizeWebsiteLead } = await import('./sources/website.js');
const { parseBudgetBand, parseTimeline } = await import('./parse.js');

describe('CRM audit fixes: Workflow B, Meta forwarding, and thank-you answers', () => {
  beforeEach(() => {
    state.opportunity = {
      id: 'o1',
      status: 'open',
      stage_key: 'new_lead',
      sub_status: 'raw',
      owner_user_id: 'u1',
      project_name: 'Palm Central',
      last_contact_at: null,
      deleted_at: null,
    };
    state.contact = {
      id: 'c1',
      full_name: 'Buyer One',
      first_name: 'Buyer',
      language: 'en',
      dnc: 0,
      last_inbound_at: null,
      deleted_at: null,
    };
    state.autoAssign = false;
    state.movedStages = [];
    state.insertedTasks = [];
    state.whatsappOutcome = {
      sent: false,
      failed: true,
      errorCode: 'whatsapp_not_connected',
      errorMessage: 'Not sent',
      messageId: 'm1',
    };
    state.emailOutcome = {
      sent: false,
      blocked: { allowed: false, reason: 'email_disabled', message: 'Disabled' },
      retryable: false,
    };
  });

  it('stops Workflow B while a lead waits unassigned in manual-assignment Incoming, and allows auto-assign test leads', async () => {
    state.opportunity = { ...state.opportunity, owner_user_id: null };
    expect(await shouldContinue('c1', 'o1')).toEqual({ ok: false, reason: 'unassigned' });
    state.autoAssign = true;
    expect(await shouldContinue('c1', 'o1')).toEqual({ ok: true });
  });

  it('does not move a lead to Attempted Contact when neither WhatsApp nor email actually sent', async () => {
    await runWorkflowBStep({ contactId: 'c1', opportunityId: 'o1', step: 'followup_2h' });
    expect(state.insertedTasks.length, 'still reminds the assigned agent to call').toBe(1);
    expect(state.movedStages, 'must not fake Attempted Contact when nothing was sent').toEqual([]);
  });

  it('does not auto-close an unassigned Incoming lead as unresponsive at +96h, while closing an assigned lead', async () => {
    state.autoAssign = true;
    state.opportunity = { ...state.opportunity, owner_user_id: null };
    const skipped = await runWorkflowBStep({ contactId: 'c1', opportunityId: 'o1', step: 'close_unresponsive' });
    expect(skipped.action).toBe('skipped');
    expect(state.movedStages).toEqual([]);

    state.opportunity = { ...state.opportunity, owner_user_id: 'u1', stage_key: 'new_lead', last_contact_at: null };
    const closed = await runWorkflowBStep({ contactId: 'c1', opportunityId: 'o1', step: 'close_unresponsive' });
    expect(closed.action).toBe('closed');
    expect(state.movedStages.length).toBe(1);
  });

  it('preserves meta_lead_ads source and meta_lead_id on Meta Instant Form leads forwarded by homes.me', async () => {
    const lead = await normalizeWebsiteLead(
      {
        name: 'Samyar Buyer',
        phone: '+971501234567',
        email: 'samyar@example.com',
        project: 'The Grounds',
        developer: 'Aldar',
        location: 'Yas Island',
        utm_source: 'facebook',
        utm_medium: 'lead_ad',
        utm_campaign: '1202100001',
        campaign_name: 'AB | THE GROUNDS | GCC | 04/12/26',
        utm_content: '1202100002',
        adgroup_name: 'GCC Broad',
        utm_term: '1202100003',
        ad_id: '1202100003',
        ad_name: 'Grounds Video 1',
        form_id: '888999000',
        form_name: 'The Grounds | AB Form | OTP-copy',
        meta_lead_id: '1655021076364556',
        site: 'Meta Instant Form',
      } as never,
      '1.2.3.4',
      'Worker',
    );
    expect(lead.source).toBe('meta_lead_ads');
    expect(lead.externalId).toBe('meta_fwd_1655021076364556');
    expect(lead.attribution.metaLeadId).toBe('1655021076364556');
    expect(lead.attribution.adId).toBe('1202100003');
    expect(lead.attribution.adName).toBe('Grounds Video 1');
    expect(lead.attribution.formName).toBe('The Grounds | AB Form | OTP-copy');
    expect(lead.realEstate.developer).toBe('Aldar');
    expect(lead.realEstate.preferredLocation).toBe('Yas Island');
  });

  it('synthesizes fbc from fbclid when a website visitor arrives from a Meta click', async () => {
    const lead = await normalizeWebsiteLead(
      {
        name: 'Click Buyer',
        phone: '+971509876543',
        project: 'Palm Central',
        utm_source: 'facebook',
        fbclid: 'IwZXh0bgNhZW0BMABhZGlkAas12345',
      } as never,
      '1.2.3.4',
      'Mozilla/5.0',
    );
    expect(lead.source).toBe('website');
    expect(lead.attribution.fbc).toMatch(/^fb\.1\.\d+\.IwZXh0bgNhZW0BMABhZGlkAas12345$/);
  });

  it('parses all homes.me thank-you budget bands and purchase timelines', () => {
    expect(parseTimeline('Before launch')).toBe('immediate');
    expect(parseTimeline('At launch')).toBe('immediate');
    expect(parseTimeline('Within 30 days')).toBe('immediate');
    expect(parseTimeline('In 1 to 3 months')).toBe('1_3_months');
    expect(parseTimeline('In 3 to 6 months')).toBe('3_6_months');
    expect(parseTimeline('Just researching')).toBe('12_plus');

    expect(parseBudgetBand('AED 2M to 5M')).toEqual({ min: 2_000_000, max: 5_000_000 });
    expect(parseBudgetBand('AED 10M and up')).toEqual({ min: 10_000_000, max: null });
    expect(parseBudgetBand('AED 30M and up')).toEqual({ min: 30_000_000, max: null });
  });

  it('strips phone numbers from agent Incoming responses', async () => {
    const incomingMod = (await import('../v2/incoming.js')) as Record<string, unknown>;
    const mask = incomingMod.forAgentIncoming as
      | ((rows: Array<Record<string, unknown>>) => Array<Record<string, unknown>>)
      | undefined;
    expect(typeof mask).toBe('function');
    const masked = mask!([{ id: 'o1', contactId: 'c1', name: 'Buyer', phone: '+971501234567' }]);
    expect(masked[0]?.phone).toBeNull();
  });

  it('applies post-form website answers to an open opportunity', async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const client = await import('../db/client.js');
    vi.mocked(client.execute).mockImplementationOnce(async (sql: string, params?: unknown[]) => {
      executed.push({ sql, params: params ?? [] });
      return { affectedRows: 1 } as never;
    }).mockImplementationOnce(async (sql: string, params?: unknown[]) => {
      executed.push({ sql, params: params ?? [] });
      return { affectedRows: 1 } as never;
    });
    const { applyWebsiteAnswers } = await import('./sources/website-answers.js');
    const res = await applyWebsiteAnswers({
      phone: '+971 50 123 4567',
      project: 'Palm Central',
      budget: 'AED 5M to 10M',
      timeline: 'Before launch',
    });
    expect(res).toEqual({ matched: true, contactId: 'c1', opportunityId: 'o1' });
    expect(executed[0]?.params).toEqual(['AED 5M to 10M', 5_000_000, 10_000_000, 'o1']);
    expect(executed[1]?.params).toEqual(['immediate', 'o1']);
  });
});

