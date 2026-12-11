/**
 * How leads are routed, and how long an agent has before one is taken back.
 *
 * Stored in `app_settings` rather than a table of its own: there is one row of
 * this, it is read on every assignment, and `saveSetting` already caches it,
 * audits it and clears the cache on write. Only the owner may change it.
 */
import { saveSetting, setting } from '../config/secrets.js';
import type { AuditActor } from '../audit/audit.js';
import type { Executor } from '../db/client.js';
import { getPool } from '../db/client.js';
import { SLA_FIRST_TOUCH_MS } from '../config/constants.js';
import { parseClock } from './hours.js';

export interface RoutingSettings {
  /**
   * Whether the five-minute rule runs at all.
   *
   * Off, by Emir's instruction on 10 Nov: "remove this 5 mins feature for
   * now, later we will add it." It had spent the day taking imported leads
   * off the agent he had just given them to and dropping two hundred of
   * them back into Incoming marked Bounced.
   *
   * A switch rather than a deletion, because the rule itself is sound and
   * he wants it back once the CRM has settled. Off means off everywhere: no
   * clock is armed, no lead is bounced, and a clock already queued does
   * nothing when it fires.
   */
  slaEnabled: boolean;
  /**
   * Minutes an agent has to accept a lead, and then again to do something
   * about it. Five is the number the business runs on; it is a setting so it
   * can be tightened to three on a launch day without a code change.
   */
  slaMinutes: number;
  /** Minutes before the deadline to nudge the agent. 0 turns the nudge off. */
  reminderMinutes: number;
  /**
   * Assign a new lead the moment it arrives.
   *
   * On by default, and it is the whole reason a client gets a reply inside
   * thirty seconds at three in the morning. Turning it off means every lead
   * waits in Incoming for a person to hand it out — which is sometimes what an
   * owner wants, and is a decision rather than an accident.
   */
  autoAssign: boolean;
  /**
   * Where a lead goes when the clock runs out: back to Incoming for the owner
   * to look at (on), or straight to the next available agent (off).
   */
  bounceToOwner: boolean;
  /**
   * Email the owners whenever a lead arrives.
   *
   * On, because an owner is not sitting in the CRM all day and email is what
   * actually reaches them. Off is a reasonable choice once the volume climbs
   * — fifty leads is fifty emails — so it is a switch rather than a rule.
   */
  emailOwnerOnNewLead: boolean;
  /**
   * Email the agent the lead was given to.
   *
   * On, because without it an agent is only told while they have the CRM open
   * in front of them — the bell, the pop-up and the sound all need an open
   * tab, and push needs Firebase. An agent with the lead in their pocket and
   * no email heard nothing at all until they next signed in, which is how a
   * five-minute rule turns into luck.
   *
   * Email is not the fastest channel. A phone can hold mail for a quarter of
   * an hour before fetching it, so this is the net rather than the alarm —
   * but a net is a great deal better than nothing.
   */
  emailAgentOnNewLead: boolean;
  /**
   * The hours when the five-minute clock does not run.
   *
   * A lead arriving at 03:10 still gets its WhatsApp inside thirty seconds —
   * the welcome does not sleep. What must not happen is holding a sleeping
   * agent to a five-minute call-back and taking the lead off them at 03:15 for
   * failing. The lead stays theirs overnight and the clock starts when the
   * office opens.
   */
  quietHours: boolean;
  /** "22:00" — when the clock stops, Dubai time. */
  quietStart: string;
  /** "08:00" — when it starts again. */
  quietEnd: string;
}

export const ROUTING_DEFAULTS: RoutingSettings = {
  // Off until Emir asks for it back; see `slaEnabled` above.
  slaEnabled: false,
  // The same five minutes the speed-to-lead target has always meant, read from
  // the constant so the two cannot drift apart.
  slaMinutes: SLA_FIRST_TOUCH_MS / 60_000,
  reminderMinutes: 3,
  autoAssign: true,
  bounceToOwner: true,
  emailOwnerOnNewLead: true,
  emailAgentOnNewLead: true,
  quietHours: true,
  quietStart: '22:00',
  quietEnd: '08:00',
};

/** Bounds, so a typo cannot switch the timer off or make it meaningless. */
const MIN_SLA = 1;
const MAX_SLA = 120;

/**
 * Read a stored value into the shape above.
 *
 * Exported and pure so the awkward cases — an empty string, a word where a
 * number should be, a reminder longer than the deadline it is reminding about
 * — are settled in a test rather than on a live lead.
 */
export function parseRoutingSettings(raw: Partial<Record<keyof RoutingSettings, string | null>>): RoutingSettings {
  const slaMinutes = clamp(number(raw.slaMinutes, ROUTING_DEFAULTS.slaMinutes), MIN_SLA, MAX_SLA);
  /*
   * A reminder at or after the deadline would arrive with, or after, the
   * bounce — so it is capped one minute short of it rather than rejected.
   */
  const reminderMinutes = clamp(number(raw.reminderMinutes, ROUTING_DEFAULTS.reminderMinutes), 0, slaMinutes - 1);
  return {
    slaEnabled: bool(raw.slaEnabled, ROUTING_DEFAULTS.slaEnabled),
    slaMinutes,
    reminderMinutes,
    autoAssign: bool(raw.autoAssign, ROUTING_DEFAULTS.autoAssign),
    bounceToOwner: bool(raw.bounceToOwner, ROUTING_DEFAULTS.bounceToOwner),
    emailOwnerOnNewLead: bool(raw.emailOwnerOnNewLead, ROUTING_DEFAULTS.emailOwnerOnNewLead),
    emailAgentOnNewLead: bool(raw.emailAgentOnNewLead, ROUTING_DEFAULTS.emailAgentOnNewLead),
    quietHours: bool(raw.quietHours, ROUTING_DEFAULTS.quietHours),
    /* Read through the clock parser and written back as it understood them,
       so a value that would not parse never reaches the routing code. */
    quietStart: clockText(raw.quietStart, ROUTING_DEFAULTS.quietStart),
    quietEnd: clockText(raw.quietEnd, ROUTING_DEFAULTS.quietEnd),
  };
}

/** A stored time, normalised to "HH:MM", or the default if it is not one. */
function clockText(value: string | null | undefined, fallback: string): string {
  const minutes = parseClock(value, parseClock(fallback, 0));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function number(value: string | null | undefined, fallback: number): number {
  if (value === null || value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
}

function bool(value: string | null | undefined, fallback: boolean): boolean {
  if (value === null || value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export async function routingSettings(exec: Executor = getPool()): Promise<RoutingSettings> {
  const [
    slaEnabled, slaMinutes, reminderMinutes, autoAssign, bounceToOwner, emailOwnerOnNewLead,
    emailAgentOnNewLead, quietHours, quietStart, quietEnd,
  ] = await Promise.all([
    setting('ROUTING_SLA_ENABLED', exec),
    setting('ROUTING_SLA_MINUTES', exec),
    setting('ROUTING_REMINDER_MINUTES', exec),
    setting('ROUTING_AUTO_ASSIGN', exec),
    setting('ROUTING_BOUNCE_TO_OWNER', exec),
    setting('ROUTING_EMAIL_OWNER_NEW_LEAD', exec),
    setting('ROUTING_EMAIL_AGENT_NEW_LEAD', exec),
    setting('ROUTING_QUIET_HOURS', exec),
    setting('ROUTING_QUIET_START', exec),
    setting('ROUTING_QUIET_END', exec),
  ]);
  return parseRoutingSettings({
    slaEnabled, slaMinutes, reminderMinutes, autoAssign, bounceToOwner, emailOwnerOnNewLead,
    emailAgentOnNewLead, quietHours, quietStart, quietEnd,
  });
}

/** Save a change, and hand back what the settings now are. */
export async function saveRoutingSettings(
  actor: AuditActor,
  patch: Partial<RoutingSettings>,
  exec: Executor = getPool(),
): Promise<RoutingSettings> {
  const current = await routingSettings(exec);
  /*
   * The patch is merged onto what is stored and then put through the same
   * parser the reader uses, so a value can never be written that reading it
   * back would silently change — and a reminder is re-capped when the deadline
   * it belongs to moves.
   */
  const next = parseRoutingSettings({
    slaEnabled: String(patch.slaEnabled ?? current.slaEnabled),
    slaMinutes: String(patch.slaMinutes ?? current.slaMinutes),
    reminderMinutes: String(patch.reminderMinutes ?? current.reminderMinutes),
    autoAssign: String(patch.autoAssign ?? current.autoAssign),
    bounceToOwner: String(patch.bounceToOwner ?? current.bounceToOwner),
    emailOwnerOnNewLead: String(patch.emailOwnerOnNewLead ?? current.emailOwnerOnNewLead),
    emailAgentOnNewLead: String(patch.emailAgentOnNewLead ?? current.emailAgentOnNewLead),
    quietHours: String(patch.quietHours ?? current.quietHours),
    quietStart: String(patch.quietStart ?? current.quietStart),
    quietEnd: String(patch.quietEnd ?? current.quietEnd),
  });

  // Only what actually moved, so the audit log reads as a list of decisions
  // rather than four rows every time someone opens the screen.
  if (next.slaEnabled !== current.slaEnabled) {
    await saveSetting(actor, 'ROUTING_SLA_ENABLED', next.slaEnabled ? '1' : '0', exec);
  }
  if (next.slaMinutes !== current.slaMinutes) {
    await saveSetting(actor, 'ROUTING_SLA_MINUTES', String(next.slaMinutes), exec);
  }
  if (next.reminderMinutes !== current.reminderMinutes) {
    await saveSetting(actor, 'ROUTING_REMINDER_MINUTES', String(next.reminderMinutes), exec);
  }
  if (next.autoAssign !== current.autoAssign) {
    await saveSetting(actor, 'ROUTING_AUTO_ASSIGN', next.autoAssign ? '1' : '0', exec);
  }
  if (next.bounceToOwner !== current.bounceToOwner) {
    await saveSetting(actor, 'ROUTING_BOUNCE_TO_OWNER', next.bounceToOwner ? '1' : '0', exec);
  }
  if (next.emailOwnerOnNewLead !== current.emailOwnerOnNewLead) {
    await saveSetting(actor, 'ROUTING_EMAIL_OWNER_NEW_LEAD', next.emailOwnerOnNewLead ? '1' : '0', exec);
  }
  if (next.emailAgentOnNewLead !== current.emailAgentOnNewLead) {
    await saveSetting(actor, 'ROUTING_EMAIL_AGENT_NEW_LEAD', next.emailAgentOnNewLead ? '1' : '0', exec);
  }

  if (next.quietHours !== current.quietHours) {
    await saveSetting(actor, 'ROUTING_QUIET_HOURS', next.quietHours ? '1' : '0', exec);
  }
  if (next.quietStart !== current.quietStart) {
    await saveSetting(actor, 'ROUTING_QUIET_START', next.quietStart, exec);
  }
  if (next.quietEnd !== current.quietEnd) {
    await saveSetting(actor, 'ROUTING_QUIET_END', next.quietEnd, exec);
  }  return next;
}

/**
 * May this person see leads nobody has been given yet?
 *
 * While "Give new leads to an agent automatically" is off, the owner hands
 * every new lead out by hand, and George asked on Dec 11, 2026 that brokers
 * not see those leads at all until then: not on Incoming, not as a count, not
 * in the inbox's Unassigned filter, not in a list. Owner, admin and managers
 * still see them (managers can share them out). With the switch on, the pool
 * is open to agents again, as it was built.
 */
export async function seesUnassignedLeads(role: string, exec: Executor = getPool()): Promise<boolean> {
  if (role !== 'agent') return true;
  return (await routingSettings(exec)).autoAssign;
}
