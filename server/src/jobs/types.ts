/** Every background job type, and the payload it carries. */
export const JOB_TYPES = [
  'meta.fetch_lead',
  'meta.backfill_form',
  'workflow.a.instant_capture',
  'workflow.a.sla_check',
  'workflow.a.sla_reminder',
  'workflow.b.step',
  'workflow.c.route_inbound',
  'whatsapp.send_template',
  'whatsapp.send_text',
  'email.send',
  'push.send',
  'lead.score',
  'ai.extract',
  'ai.summarize',
  'capi.send_event',
  'google.upload_conversion',
  'templates.sync',
  'email.imap_poll',
  'import.run_chunk',
  'campaign.send_batch',
  'list.recycle',
  'task.reminder_sweep',
  'maintenance.cleanup',
  /** One batch of an email campaign; it schedules the next one itself. */
  'email.campaign_batch',
  /** The owners' morning summary, at 09:00 Dubai. */
  'reports.owner_summary',
  /** Anniversaries, and the Monday "best of the week" post. */
  'wall.daily',
  /** The nightly second opinion: who to look at, then one job per lead. */
  'ai.review_sweep',
  'ai.review_lead',
  /** Summarise the notes on one lead, when they have changed. */
  'ai.notes_digest',
  /**
   * Is everything working? Six services, measured and written down.
   *
   * `design/web/system-health.html` promises "Checked by itself every 5
   * minutes", and the thirty-day bars on that page are only honest if
   * something actually records a sample that often.
   */
  'health.check',
  /**
   * The nightly backup, at 02:00 Dubai: a locked dump on disk that
   * deploy/backup-worker then copies off the server to Cloudflare R2.
   */
  'backup.nightly',
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export type JobRecord = {
  id: string;
  type: JobType;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  workflowRunId: string | null;
  contactId: string | null;
};
