import { createHash } from 'node:crypto';
import { z } from 'zod';
import { execute, queryOne, withRetryingTransaction } from '../../db/client.js';
import { normalizeEmail } from '../../lib/email.js';
import { parsePhone } from '../../lib/phone.js';
import { enqueue } from '../../jobs/queue.js';
import { addActivity } from '../ingest.js';
import { cleanText, parseBudgetBand, parseTimeline } from '../parse.js';

/**
 * Post-submit buyer answers from the thank-you panel on homes.me and its
 * project landing sites (budget band and purchase timeline).
 *
 * Kept separate from `/webhooks/website` on purpose: a buyer taps these a few
 * seconds after submitting the form, so posting them to `/webhooks/website`
 * either trips same-minute idempotency or opens a second inquiry. This
 * enriches the open opportunity they just created and re-scores it.
 */
export const websiteAnswersSchema = z
  .object({
    name: z.string().optional(),
    phone: z.string().optional(),
    mobile: z.string().optional(),
    email: z.string().optional(),
    project: z.string().optional(),
    budget: z.string().optional(),
    timeline: z.string().optional(),
  })
  .passthrough();

export type WebsiteAnswersPayload = z.infer<typeof websiteAnswersSchema>;

export function websiteAnswersExternalId(payload: WebsiteAnswersPayload): string {
  const identity = [
    payload.phone ?? payload.mobile ?? '',
    payload.email ?? '',
    payload.project ?? '',
    payload.budget ?? '',
    payload.timeline ?? '',
  ].join('|');
  return `web_ans_${createHash('sha256').update(identity).digest('hex').slice(0, 40)}`;
}

export async function applyWebsiteAnswers(
  payload: WebsiteAnswersPayload,
): Promise<{ matched: boolean; contactId: string | null; opportunityId: string | null }> {
  const rawPhone = cleanText(payload.phone ?? payload.mobile, 64);
  const phoneE164 = rawPhone ? parsePhone(rawPhone).e164 : null;
  const email = normalizeEmail(payload.email);
  const budgetBand = cleanText(payload.budget, 120);
  const band = parseBudgetBand(budgetBand);
  const timelineRaw = cleanText(payload.timeline, 120);
  const timeline = parseTimeline(timelineRaw);
  const project = cleanText(payload.project, 160);

  if ((!phoneE164 && !email) || (!budgetBand && timeline === 'unknown')) {
    return { matched: false, contactId: null, opportunityId: null };
  }

  const updated = await withRetryingTransaction(async (tx) => {
    let contact: { id: string } | null = null;
    if (phoneE164) {
      contact = await queryOne<{ id: string }>(
        'SELECT id FROM contacts WHERE phone_e164 = ? AND deleted_at IS NULL LIMIT 1',
        [phoneE164],
        tx,
      );
    }
    if (!contact && email) {
      contact = await queryOne<{ id: string }>(
        'SELECT id FROM contacts WHERE email = ? AND deleted_at IS NULL LIMIT 1',
        [email],
        tx,
      );
    }
    if (!contact) return null;

    let opp: { id: string } | null = null;
    if (project) {
      opp = await queryOne<{ id: string }>(
        `SELECT id FROM opportunities
          WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL AND project_name = ?
          ORDER BY created_at DESC LIMIT 1`,
        [contact.id, project],
        tx,
      );
    }
    if (!opp) {
      opp = await queryOne<{ id: string }>(
        `SELECT id FROM opportunities
          WHERE contact_id = ? AND status = 'open' AND deleted_at IS NULL
          ORDER BY created_at DESC LIMIT 1`,
        [contact.id],
        tx,
      );
    }
    if (!opp) return null;

    if (budgetBand) {
      await execute(
        `UPDATE opportunities
            SET budget_band = COALESCE(budget_band, ?),
                budget_min_aed = COALESCE(budget_min_aed, ?),
                budget_max_aed = COALESCE(budget_max_aed, ?)
          WHERE id = ?`,
        [budgetBand, band.min, band.max, opp.id],
        tx,
      );
    }
    if (timeline !== 'unknown') {
      await execute(
        `UPDATE opportunities SET timeline = ? WHERE id = ? AND timeline = 'unknown'`,
        [timeline, opp.id],
        tx,
      );
    }

    const parts = [
      budgetBand ? `Budget: ${budgetBand}` : null,
      timelineRaw ? `Plans to buy: ${timelineRaw}` : null,
    ].filter(Boolean);

    await addActivity(tx, {
      contactId: contact.id,
      opportunityId: opp.id,
      type: 'lead.answers',
      title: `Buyer answered on the site: ${parts.join(', ')}`,
      meta: { budgetBand, timeline, timelineRaw },
    });

    return { contactId: contact.id, opportunityId: opp.id };
  });

  if (!updated) return { matched: false, contactId: null, opportunityId: null };

  await enqueue(
    'lead.score',
    { opportunityId: updated.opportunityId, contactId: updated.contactId },
    {
      priority: 4,
      dedupeKey: `score:${updated.opportunityId}:answers:${websiteAnswersExternalId(payload).slice(-8)}`,
      contactId: updated.contactId,
    },
  );

  return { matched: true, contactId: updated.contactId, opportunityId: updated.opportunityId };
}
