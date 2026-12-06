# Changelog

All notable changes to the homes.me CRM, newest first. One entry per build phase.

## Nightly off-site backups, and CI on MariaDB

7 December. Two safety gaps from the Dec 6 architecture review:

- **Backups leave the server every night.** Job `backup.nightly` (02:00 Dubai) dumps the database in Node (`server/src/backup/dump.ts`, one consistent snapshot, no `mysqldump` needed), gzips it and locks it to an RSA public key (`.crmbk`, AES-256-GCM). The Worker `deploy/backup-worker` collects it into Cloudflare R2 over Ed25519-signed requests (`/api/ops/backup/*`): 14 daily copies, 8 weekly (Fridays), and an email if a night is missing by 06:30. The server holds no secret and cannot read its own backups. Restore: `npm run restore-backup --workspace=server`; `docs/BACKUPS.md` has the procedure. The restore round trip (every table's CHECKSUM identical) runs in CI.
- **CI runs on MariaDB 11.8, not MySQL 8.** Production is MariaDB. On MariaDB the suite found one MySQL-only query (`->>` in the import test) and, run at 03:00 Dubai, three clock-window failures that MySQL shared: two tests inserted `CURDATE()` (UTC) for "today in Dubai", and the "Calls today" chart (Home and Team live) trimmed its 15-hour window from the front even when "now" was the front, so a call before opening time vanished from the chart.
- **Next lead follows My Leads again for leads that share a time.** CI's first MariaDB run failed the Next lead walk: the list sorted without a tiebreaker and the walk with `o.id`, so for leads with the same `created_at` (every import) the two orders differed and Next lead could skip leads. The list, the export and the bulk move now use the same `o.id` tiebreaker, which also stops paging from repeating or skipping tied leads; the test now gives its leads one exact time so it fails without the fix on any engine.

## Client presentations in the CRM (`/v2/presentations`)

5 December. Brings the custom PDF client presentation builder from `homes.me/studio/presentations` into the CRM (`Projects -> Presentations`, `/v2/presentations`, and one-tap `Presentation` on every lead page):

- **Shared engine and history.** `/api/v2/presentations*` signs server-to-server requests to `homes.me/api/crm-presentations*` with `WEBSITE_FORM_HMAC_SECRET` (`CRM_WEBSITE_HMAC_SECRET` on the Worker). Brokers describe what a client needs in plain words, Claude on George's PC asks clarifying questions (`ask`), summarizes the deck (`confirm`), and renders the A4 landscape PDF (`build`) from verified catalog facts and Dubai Land Department sales records, carrying the broker's name, photo, phone, WhatsApp, and DLD broker number.
- **Same workflow, PDFs, and client links.** Brokers manage their saved presentation phone/WhatsApp and photo in-page, open or download versioned PDFs through `/api/v2/presentations/:id/v:n.pdf`, and create or revoke unlisted `https://homes.me/presentations/{32-hex}` client share links. Opening `/v2/presentations?lead=:id` from a lead page offers a one-tap starter pre-filled with that buyer's name, project, unit type, and budget.
- **Workflow B CI alignment.** `shouldContinue` checks stage, opt-out, and inbound replies first and stops unassigned leads only while manual Incoming assignment (`!autoAssign`) is active, and `closeUnresponsive` skips unassigned leads while closing assigned unresponsive leads at +96 hours.

## Audit fixes: Incoming guard, forwarded Meta leads, website answers, and agent privacy

5 December. Five fixes from the CRM audit:

- **Workflow B waits until an agent owns the lead, and never fakes outreach.** While manual assignment holds a new lead in Incoming (`owner_user_id IS NULL`), Workflow A no longer schedules the 2-hour follow-up, and `shouldContinue` stops any queued step. Assigning or taking a lead from Incoming arms Workflow B from that moment. At +2 hours, `markAttempted` runs only when a real WhatsApp or fallback email was actually sent, never when both providers are off, and +96 hours skips auto-closing a lead that nobody ever contacted.
- **Forwarded Meta Instant Form leads keep `meta_lead_ads` and `meta_lead_id`.** `homes.me` forwards Instant Form leads to `/webhooks/website`; `normalizeWebsiteLead` now records `source = 'meta_lead_ads'`, stores `meta_lead_id`, `ad_id`, `ad_name`, `form_name`, `developer` and `preferred_location`, synthesizes `fbc` from `fbclid` on website clicks, and surfaces forwarded Meta volume in `Settings -> Connections`.
- **Post-form thank-you answers (`POST /webhooks/website-answers`).** Enriches the buyer's open opportunity with the budget band and purchase timeline chosen on the thank-you panel (`Before launch`, `At launch`, `Within 30 days`, `Just researching`, `AED 10M and up`, `AED 30M and up`) and re-scores the lead without opening a duplicate inquiry.
- **Incoming security, notifications, and migration `0043`.** `GET /api/v2/incoming` strips raw client phone numbers for `role === 'agent'`; `shareLeads` records `lead_assignments`, arms the action SLA timer and Workflow B, and sends high-priority agent alerts; migration `0043` deactivates the dummy `Test Agents` (`dev@homes.me`) user, repairs forwarded Meta leads and pipe-suffixed project names, and reopens unassigned Incoming leads prematurely touched by Workflow B.

## Settings → Connections

27 November. Emir, straight after connecting Meta: *"we can see our CRM is
connected with Facebook, our CRM is connected with our website, all this kind
of things."* There was no way to see it. System health answers "is the CRM
itself up"; nothing answered "is anything actually coming in, and is anything
going back out".

The data had been there since the first week. `inbound_events` holds every
webhook that ever arrived, with its source and the minute it landed;
`conversion_events` holds everything we ever reported to Meta and Google, with
the status and the refusal text. **No screen had ever read either table.**

`/v2/settings/integrations` reads both. Ten connections in four groups — leads
coming in (Facebook forms, WhatsApp, the website, Google forms,
property-investment.ae), reporting back (Meta CAPI, Google offline
conversions), talking to clients (email, phone alerts) and Homes AI. Each row
says what it does for the business in one line, then what is true right now:
how many arrived this week and when the last one did, or how many Meta
accepted in 30 days, or Meta's own words for why it refused them.

The rule the page is built on is the one System health learned the hard way:
**a key being set is not the same as a thing working.** A connection that is
switched on but has never done anything is amber and says so, rather than
showing a green tick and letting somebody find out in a month. A connection
with nothing for two weeks is amber too — that is what a broken Meta webhook
looks like, and it is indistinguishable from working if all a screen checks is
whether the key is present. Every row that is not green carries one line of
what to do about it.

`META_CAPI_TEST_EVENT_CODE` makes the Meta row say TEST MODE and explain that
those events land in Events Manager → Test events and do not count. A refusal
beats that notice: a wrong token in test mode is still a wrong token.

Owner and admin only, on the server as well as in the nav. No key, token or
secret appears on the page — only whether one is set.

## Agents can no longer take leads from the new Incoming

24 November. George: "Nelson is getting all the leads." Nothing was assigning
them automatically: the audit log showed Nelson pressing **Take this lead** on
the v2 Incoming screen within minutes of each lead landing (9 takes from the
evening of 23 Nov to midday 24 Nov, Sultan 1). The old Incoming already
refused agents while *Give new leads to an agent automatically* is off
(`whoMayPlace`); the v2 screen and `POST /api/v2/incoming/:id/take` did not.

Now, with the switch off, only an owner or admin can place a free lead. The
server refuses an agent's take with "New leads go to the owner first", and
`GET /api/v2/incoming` tells the agent screen `canTake: false`, which shows
the waiting leads with "The owner gives it" instead of a Take button. With the
switch on, agents take leads as before. Leads Nelson already took stay his.

## The owner hands out every lead

21 November. Emir asked for a new lead to go nowhere until he gives it to
somebody. The switch for that — *Assign new leads automatically* — has been
on the settings page since the start. **It was wired to nothing.** It saved,
it displayed, and `assignLead` never read it: every lead went round-robin to
an agent whatever the switch said. One more of this repository's "looks
built, isn't".

It means what it says now. Off, and a new lead is assigned to no one, waits
in Incoming, and the owner places it. Two things decided that day, both his:

- **Owner and admin only.** Incoming is normally manager-and-above, because
  it is the exception queue and a manager placing a bounced lead is the point
  of it. While this mode is on it is owner and admin, since a manager placing
  a lead before the owner has seen it would undo the whole reason for it.
  Checked per request, not at mount: the switch can be turned off at 4pm and
  middleware chosen at boot would not notice until a restart.
- **Returning leads wait too.** Sticky owner is the one rule that would
  otherwise route around the mode, and a returning buyer is exactly who trips
  it. "To you first, like every other lead."

**The client still gets the welcome inside thirty seconds.** `sendWelcome`
already took a null agent and simply does not name one, so holding leads back
costs nothing in speed-to-lead. That was the thing worth checking before
building any of it.

One bug caught on the way, which would have been invisible: the new-lead
alert was queued with `audience: 'owners'`, and `push.send` knew only
`managers` and a single user. TypeScript was happy — the payload is loosely
typed — and the job would have thrown on a missing `userId`, so the owner
would have been told nothing at all about the leads he had just made himself
responsible for. `pushToOwners` exists now, and it is owner and admin rather
than `pushToManagers`'s manager-and-above, for the same reason the screen is.

The switch is in v2 at last, in Automations under Leads, reading the same
`ROUTING_AUTO_ASSIGN` the old page writes — one setting, two screens, nothing
to disagree. It carries a live count of what is waiting, as the other rules
there do.

## Homes AI can look outside the CRM

17 November, later. Emir asked whether it was finished, and listed what he
wanted it to answer: the leads, the company, our projects — and *"something
Dubai, latest transaction"*. The first three were built. The fourth was not,
and could not be: Homes AI reads our own database and nothing else, so a
question about the Dubai market got "I could not find that". Told to pick,
the choice was web search over leaving it — the alternative was not building
the thing he asked for.

`web_search_20250305`, declared on the request, run on Anthropic's side. The
basic variant on purpose: from `web_search_20260209` onwards the tool is
callable only from inside code execution unless told otherwise, and a model
without that answers 400 — and the model here is a setting, so the tool has
to be the one that works on all of them.

**The seam between the two sources is the whole risk**, and it is where the
work went. A figure off a portal that an agent repeats to a buyer is the
brokerage's word. So: rule 1 now says the web is never a price of ours —
`get_projects` is the only source for what we sell and at what price, and the
web is only for what the market is doing. Rule 12 makes it name its source in
the same sentence. Rule 13 keeps a web figure out of any message it drafts
for a client. The answer carries **Read: the web** underneath, beside the
tools it read, so an answer from outside the CRM never looks like one from
inside it. `web-search.test.ts` holds all of that.

Two things that would otherwise have gone wrong quietly:

- **A search costs $10 per thousand, billed whatever comes back** — more than
  a whole Haiku answer. The monthly cap counted tokens, so it would not have
  seen this spend at all. `recordUsage` takes a `searches` count now and
  prices it at a cent each, which puts it in the same ledger, the same cap
  and the same per-feature bar as everything else.
- **"Reads your own CRM only"**, under the typing box, stopped being true the
  moment this shipped. It is the one sentence everybody on that screen reads.

It is a switch — *Look things up on the web* — beside the other five in
Settings → Homes AI, on by default like the rest, and off is one tap.

## Homes AI is one thing, and it writes your messages

17 November. Emir typed "hello" into the glowing orb in the corner and was
told *"the part of me that reads the CRM is still being built"*. It had been
built for weeks. **There were two Homes AIs.** The orb held its own little
conversation that knew eight fixed questions and said that sentence to
everything else; the real assistant — which reads the database through
permission-fenced tools and now answers through Claude — sat at `/v2/ai`,
in the menu, with no way in from the header. He had never found it.

So: **one Homes AI.** The orb is gone, `HomesAiOrb.tsx` with it, and a small
star sits in the top bar of every screen instead. It breathes slowly, it does
not blink, and it holds no answers of its own — it is a link, and
`homes-ai-star.test.ts` fails if it ever fetches anything, because a second
Homes AI that can answer differently from the first is the bug, not the
rendering.

**The page is now a chat, and the chat can hand you a message to send.**
`draft_message` is a new tool: Homes AI writes a WhatsApp or an email for a
named lead in that lead's own language, and it arrives as a card with the
words in it, **Copy**, and **Open WhatsApp** — which opens WhatsApp with the
message already typed, for the agent to read, change and send themselves. The
CRM has no code path that puts those words in front of a client without a
person pressing send on their own device. The tool reads the lead through the
same `fence` every other tool uses, so an agent cannot have a message written
for a colleague's lead, and `draft-message.test.ts` checks that nothing in
`ask-tools.ts` can reach a client or write a row.

Emir's three decisions, 17 November: the orb goes; a draft opens the lead's
chat with the text ready; **an owner or admin may read any agent's Homes AI
chats** — which reverses the note in `0010_ai_chat.sql` that said an agent's
questions are not their manager's reading material. Reading someone else's is
written to `audit_log`, and the screen says so where the owner can see it.

The rest, in short: past chats come from the server now rather than this
device, so a question asked on a phone is there on the office computer; the
empty page greets you by name and offers the four things an agent opens this
for; on a phone the typing box is at the bottom where every chat anybody uses
keeps it, and `/v2/ai` joined `NO_BAR_ROUTES` so the floating bar is not
sitting on top of it.

Three things this cost, all of them the kind that look fine and are not:

- **`--r-1`, `--r-2`, `--r-3` and `--danger` are not tokens in this
  codebase.** The names are `--r-sm` / `--r-ctl` / `--r-card` and `--red`. A
  `var()` that resolves to nothing takes its whole property with it, so every
  corner came out square and nothing said a word.
- **A flex column centres its children**, so the phone's row of extra
  questions sized itself to its content, sat wider than the screen, and lost
  its first chip off the left edge. `overflow-x` on an element that is itself
  too wide does nothing.
- **`leads-filters.test.ts` guards from its own heading to the end of the
  file.** A phone block appended at the bottom trips it — correctly. The
  Homes AI rules sit together above that region instead, and the guard was
  not touched.

`web/src/styles/v2-homes-ai.css` is deleted: 884 lines that were the orb's,
imported by nothing.

## Homes AI runs on Claude

16 November. `POST /api/ai/ask` had been answering **400, "API key not valid"**
for everyone, and System health said the row was **Fine** the whole time.

Homes AI now calls **Claude** through Anthropic's own SDK, on Emir's
instruction. The seam did not move: everything still goes through
`AiProvider`, so *In short*, best time to call, voice notes and the morning
brief changed provider without being touched. The chat was the one that had to
be rewritten, because it spoke Gemini's function-calling format directly — the
tools themselves are unchanged, since `ask-tools.ts` already declares them as
JSON Schema, which is exactly what Claude's `input_schema` wants. The
permission fence is the same one: the scope comes from the session, so an
agent still gets only their own leads, and nothing Homes AI can call writes
anything.

Three things about this that would each have cost a day:

- **Claude Haiku 5.5 refuses a non-default `temperature` with a 400.** The
  Gemini call sent 0.2 on every request. Carried across, every call would have
  failed on a key that was perfectly good — and the owner would have been told
  their key was bad. `anthropic.test.ts` reads the source and fails if either
  `temperature` or `thinking` ever appears in the request again.
- **The model is a setting, never a name in the code.** `claude-haiku-5-5` is
  the default — the cheapest, and enough for all of this — and Settings offers
  Sonnet and Opus beside it. Each has its own row in the price table, because
  an unpriced model fell through to a Gemini-era fallback that is *cheaper*
  than Opus, which would have let an expensive model spend past the cap.
- **"Stored" and "works" are different facts**, and the CRM had no way to tell
  them apart. There is a **Test the key** button now; it makes one small call
  and reports *Working* or exactly what Anthropic said back. System health
  reads the same thing: the providers record why the last call failed, so that
  row says **Not working** and names the reason instead of **Fine**.

The monthly cap, the per-feature bars and the 80% warning are unchanged and
now count Claude's own `usage.input_tokens` and `usage.output_tokens` rather
than an estimate. Agents still never see a setup error — they are told the
office has to finish setting it up, and the real reason is kept for the owner.

**Not moved: the project library's AI** (reading a developer's brochure or
price list) still calls Gemini, in `extract-project.ts`, `extract-developer.ts`
and `describe-project.ts`. It reads uploaded PDFs through Google's file API,
which is a different job from this one. It will stop working when the Gemini
key goes — flagged for Emir rather than changed without asking.

## The "Send a test" button that sent nothing, and the switch that was missing

15 November. Emir finished setting up Firebase, opened Settings, My
notifications, pressed **Send a test**, read **"it works"**, and spent an hour
asking why no alert had arrived. Nothing had been sent. The button called no
endpoint at all: it showed its own toast and flipped the card's subtitle to
"test sent just now". Above it the card read **"Notifications are on"** as a
hardcoded heading, whether or not a key was set and whether or not a single
device had ever been registered.

**The bigger half was found while fixing it: v2 had no way to register a phone
at all.** The "Phone app" row under *Where alerts go* had a "How to install"
link and no switch; the phone-app guide asked the browser for permission and
never sent a token to the server, so it said "This computer will show alerts"
and delivered none; and the only caller of `enablePush()` in the whole of v2
was the "Turn on notifications" card on My Day, which stores a dismissal for
ever. Emir had pressed its X weeks earlier, back when no Firebase key existed
and the card could not have worked. From that press onwards he had no route to
turning alerts on anywhere in the CRM — and his team showed 14 of 14 with no
phone registered.

**The endpoint answers with what happened, not a boolean.** `POST
/api/v2/notifications/test` sends through the existing push path and reports
one of six outcomes — sent, no key on the server, no device registered for
this person, a device Firebase has disowned (and removed), Firebase itself
failing, or the test copy declining to touch a real phone. Each gets its own
plain sentence, written on the server beside the send, where the outcome is
actually known. **"It works" is written for exactly one of them.** The one that
cost the hour now reads: *"Nothing was sent. No device is registered for you
yet. Open My Day and tap 'Turn on notifications' on the card at the top — on
the phone you want the alerts on, not here."*

**One push path, not two.** `pushToUserDetailed` is the existing `pushToUser`
with the reason kept; `pushToUser` is now that function with the reason thrown
away. Credentials are checked before the database and before the network, which
is the order `measureNotifications` already used on the health page — "no key"
and "no phone" are different jobs for different people. `pushConfigured()` is
now the single definition of "a key is set", shared by the health page, the
owner's team page and this screen, where there were three copies of the same
expression.

**A key pasted wrong used to be a 500.** The private key is one long block
copied out of a JSON file into a hosting panel, and OpenSSL answers a bad one
by throwing. That came back to the owner as "Internal server error", which says
nothing about the thing he had just pasted. It is caught, and the sentence it
produces names the Firebase values.

**The heading now reads the real state** — `/api/v2/notify` carries a key-set
flag and this person's own device count, drawn the same way the health page
draws it — and the Phone app row has a switch that registers the device you are
standing on, beside the install link rather than instead of it, with a chip
saying what that device really is: on, off, blocked, not set up yet, or an
iPhone that has to be installed first. The reading of those states lives once,
in `web/src/lib/push-device.ts`, and the live phone panel was moved onto it
rather than left as a fourth copy.

**The My Day card comes back when it can do its job.** A dismissal stored while
nothing could be delivered is cleared the first time the server has a key and
the device is simply off; a "not now" pressed in that state is recorded
differently and stands. Both halves are tested, because the fix is otherwise a
card nobody can get rid of.

Proof: `docs/v2/proof-test-push/` — the card and the row in each of their
states, light, dark and at 390px.

## The no-answer rule: one tap, a counted try, and the next try worked out

Emir's section A of 14 November: *"One tap on 'No answer' saves a call try with
date and time and counts it: 'No answer · try 2 of 5'. No typing. It makes the
next follow-up by itself: try 2 after 2 hours, try 3 next morning, try 4 next
evening, try 5 two days later. Only when the client is awake and inside our
work hours."* The server side of that, built against the shared contract in
`docs/v2/call-results-contract.md`; the screens are three other agents'.

**It added no table and no column.** Every piece of it was already in the
database and the survey was worth more than the building: the count is
`opportunities.no_answer_count`, which has existed since migration 0017 and was
already incremented for a busy as well as a no-answer; the next try is
`next_step_at`, the one promise a lead carries and the thing the Today and
Overdue tabs are built from; the last try is the newest `no_answer` row in
`activities`, which every path writes, where `call_logs` is written by the
dialler only; the undo reads its before-state out of `audit_log`, which is
already a before/after journal. A second record of "did we reach them" is how
the call figures went wrong the first time.

**The one real hole: `no_answer_count` had been counted up since January and
never once counted down.** A lead rung three times in March still read 3 after
the client answered in April. That was invisible while the number only fed an
AI prompt, and is not invisible now it reads "try 2 of 5" on a card. The reset
went into `leads/actions.ts`, not into the new code, so the dialler, the lead
page's own buttons and the new endpoint all agree.

**There were two schedules for the same tap, and only one obeyed the owner.**
`PATCH /api/v2/calls/:id` had its own table — two hours for a no-answer, one
for a busy — written before the rule existed, so the follow-up time depended on
which screen the button was pressed on and the Automations numbers changed one
of them and not the other. `finishCall` now hands the outcome straight to
`saveCallResult`. The dialler's screen was deliberately not moved to the new
endpoint instead: that would have left the old path alive for the next person
to find, which is exactly how `PATCH /api/v2/taps/:id` sat unused for months
while every WhatsApp went unanswered.

**Every computed time has to clear two windows, not one** — the client's waking
hours (`CALL_FROM`–`CALL_UNTIL` in `leads/countries.ts`, the same rule as the
moon on a lead card) and ours (09:30–19:30, `leads/next-step.ts`). Both are
imported, neither rewritten. `fitToHours` returns nothing at all rather than a
time that breaks the rule, which is possible for a client whose day mirrors
ours. The test sweeps five time zones × all 24 Dubai hours × four tries × two
results, because a rule whose answer depends on what time of day it is asked
cannot be tested by asking once.

**Nothing is sent and nothing happens on its own.** The "I tried to call you"
message comes back as text in the client's language — four of them, plus the
language's *name* so no screen prints `en` — and the agent presses send in
WhatsApp himself. After the last try the promise is cleared and the lead sits
in No answer and No next step; marking it Lost or giving it back to Incoming
are the screen's two buttons and both need a tap.

**An undo that is honest about history.** `DELETE` on the same address restores
the fifteen columns a result can touch, so taking back a wrongly-tapped Not
interested brings the lead out of Lost and not merely the counter back to 2.
Ten minutes, the saver or an owner, the latest result only, and a 409 with a
sentence a person can read after that. Nothing is erased: the timeline row is
retitled "taken back" and the per-agent figures stop counting it.

Also: a `No answer` tab between No next step and VIP, `noAnswer` on every lead
row, the owner's three numbers in Automations, and H.1's tries per agent for
today and the last seven days.

**And a test that lied one day in seven.** `leave.integration.test.ts > will
not take a refusal without a reason` asked for leave "tomorrow", the office is
shut on Sunday, so every Saturday the request was refused, the id came back
undefined and the PATCH the test is actually about answered 404 from
`/leave/undefined`. It cost an afternoon on 14 November, which was a Saturday.
It now picks the next day the office is open, from `ATTENDANCE_DEFAULTS` rather
than a copy of the closed-days list.

Server suite 3,208 with a database, all 181 files passing — 61 of those tests
are this rule's own, and the two failures the suite had this morning are both
gone. What could not be built is written down in
`docs/v2/no-answer-rule.md`: `call_logs.outcome` has no `answered` value and
cannot be given one until `0038_meeting_results.sql` stops blocking every
migration behind it, and an undone Lost does not un-cancel the tasks that were
closed with the lead.

## The owner's eight settings screens, rebuilt from their design files

`docs/v2/audit-4.md` and `audit-2.md` counted 101 things the owner's own
screens were missing against `design/web/*.html`. Not small things: the
feedback inbox had no reference number and no reply thread, Team and roles had
no row menu, System health drew thirty-day bars over nothing recorded, Home
banners had no label, no button and no audience, and Homes AI had the budget
but nowhere to put the key.

Eight screens rebuilt from the design file, not from the spec: Team and roles,
Company, Feedback inbox, System health, Attendance rules, Home banners,
Homes AI, Automations. Each is beside its design in `docs/v2/proof/`.

**Most of what was missing was missing because nothing held it.**
`0039_owner_settings.sql` adds the feedback reference, title, urgency and
attachments, a `feedback_replies` thread, the banner label, button, target and
audience, `banner_views` for "seen by 9 of 10", and `service_checks` — one row
per service per check, every five minutes, which is what makes the health bars
a record rather than a drawing. Additive only: `feedback_tickets.kind` is left
alone and `kind_v2` sits beside it, the shape `0038_lead_screens.sql` uses, so
a migration cannot fail on the way up on ten people mid-morning.

**Four rules that nothing enforced now do**, with integration tests: an owner
can never be deactivated; an admin cannot change, deactivate or sign out an
owner, nor make anybody an owner; the AI budget is owner and admin, not
manager (`/api/ai/usage`, `/knowledge`, `/models`, `/diagnose` were
`requireManager`, so a manager read the company's AI bill); and the owner's
roster is a guarded endpoint of its own. One guard was deliberately loosened —
an admin may save Attendance rules, having previously been shown the form and
a Save button that answered 403.

**The Homes AI key box says who wins.** The server reads `GEMINI_API_KEY` from
the environment first and the stored key second, so a key typed into the CRM
while one is set in the hosting panel would be saved and never used. The card
says so, and refuses to pretend otherwise. It shows whether a key is set and
its last four characters, never the key.

**The shift times are typed boxes, not the browser's time picker.** They were
reading "7:00 PM". `<input type="time">` draws itself in the browser's own
language and ignores `lang` — proved three ways in a real Chromium before
believing it — and the design had already solved this in its own `app.js` by
turning the field into a text box that only takes `HH:MM`. Date pickers still
follow the reader's browser; that one is in `decisions-to-confirm.md` §58 for
Emir to decide.

**`scripts/computer-proof.mjs` was shooting some pages mid-load**, which is a
picture of a spinner that looks exactly like a page nobody built. It now waits
for a screen to be quiet and stay quiet, says so under "problems" when a page
never settles, and gives every build page its own browser context — sharing
one made `company.jpg` come out right alone and wrong in a run of eight.

Web suite 866 → 868. Server suite 3,049 with a database. Everything that could
not be built is written down in `docs/decisions-to-confirm.md` §48–58 and
`docs/v2/questions-settings.md`.

## A green integration run can be trusted again

One test in eighteen failed in `meetings.integration.test.ts`, a different one
each run: a user that `createTestUser` had inserted two lines earlier failing to
sign in, a cookie coming back 401, a test expecting 400 getting 401. Run alone,
every one of them passed.

**Two vitest processes were sharing one database.** `vitest.config.ts` keeps the
files inside one run from overlapping, but the database name was a constant, so
every run started without `TEST_DB_NAME` landed on `emir_crm_test`. Each test
calls `resetTables()`, which TRUNCATEs the whole schema — so a second run
emptied `users` and `sessions` between the first run's `createTestUser` and its
`signIn`. Proved three ways: MySQL's general log showed 117 `TRUNCATE TABLE
contacts` statements across 86 connections during one eighteen-test run; a
second process doing nothing but truncating those two tables turned the suite
from 18 passed into 14 failed with exactly the reported shapes; and the same
suite on a database nobody else was using passed six times running.

A run now **makes its own database and drops it at the end**, so two runs cannot
see each other. `TEST_DB_NAME` still wins for a database you want to keep, and
then a warning says if somebody else is already on it. Databases left by a
killed run are swept after six hours — only ones this harness named, so nothing
hand-made is touched. A test user that cannot `CREATE DATABASE` falls back to
`emir_crm_test` with a loud note, rather than reporting "no database reachable"
and skipping 269 integration tests silently.

**And the reset is about ten times cheaper.** Emptying all 106 tables cost 4–6
seconds *per test*, which was most of the suite's clock — an empty InnoDB table
is no cheaper to truncate than a full one. A reset now asks in one query which
tables actually hold a row and empties those, remembering the answer so that a
table ever written to is emptied from then on whatever the probe sees. The
calendar file went 110 s → 24 s; the whole server suite runs in about ten
minutes. `src/testing/reset.integration.test.ts` is new and checks the
behaviour against a real database, next to the existing check of the list.

Test harness only — `src/testing/*`. No production code, and no security
control touched. Written up in `docs/v2/test-race.md`.

## Sign in, rebuilt from its design file

`docs/v2/screens.md` had `login.html` down as *"Done — the existing sign-in
screen, unchanged"*. That was a false Done, and the owner found it the usual
way: he opened crm.homes.me and saw the old screen, a centred card with the
team photo. The design is a different screen — a dark brand panel with the
headline, the lead paragraph and three preview cards, beside the form.

`web/src/v2/Login.tsx` at `/v2/login`, ported the house way: `login.html`
added to `scripts/port-design-css.mjs`, the page's own `<style>` block
generated into `v2-home.css` as `.v2 .p-login …`, the markup built to match.
The phone comes from `design/screens/Login.dc.html` — the brand panel is not
beside the form on a 390px screen, it collapses to the logo lockup over a
single centred column, with the language chips under the Sign in button and
the "no app to download" note below them, which is the prototype's own order.

**Nothing about how anyone signs in changed.** `web/src/pages/Login.tsx` is
untouched and `/login` is still what ten people use every morning. The new
screen reuses that file's logic line for line: the same `POST /api/auth/login`,
the same "remember me", the same redirect afterwards, and the same error text,
which is how the lockout message after five bad attempts reaches the screen.
Only `Protected` changed, to take which sign-in page to send a signed-out
visitor to — `/v2/login` for the v2 screens, `/login` for everything else.

**Three things in the design are deliberately not built as drawn**, each
written up for the owner in `docs/decisions-to-confirm.md` §36-38:

- The preview cards are drawn full of real work — a named VIP client, a
  countdown, "Calls today 214", "In office now 6 of 10 · 1 late · 1 outside".
  Nobody is signed in on this page, so anyone who loaded the address would
  read them. The cards keep their shape and their titles and say what each one
  does instead. The page reads nothing before a password.
- The "Demo only · open as Agent · Rocky / Owner · Emir" buttons are a way
  into the CRM with no password. Not built.
- The six-digit second step contradicts the brief ("email + password only, no
  OTP"). The markup is built and unreachable: our server never asks for a
  code, nothing adds the class that would show the step, and it is `hidden`
  from the keyboard and from screen readers too.

**Verified**
- 662 tests green (645 before; 17 new in `src/v2/login-screen.test.tsx`), and
  `tsc --noEmit` clean on both workspaces.
- Looked at in Chromium at 1440 and 390, light and dark, beside the design
  file. `docs/v2/proof/login-computer.jpg` and `login-phone.jpg`. The brand
  panel's headline, lead and card strip land within a pixel or two of the
  design; no sideways scroll at 360, 390, 768, 1024 or 1440.

## Import, rebuilt as six steps

`design/web/import.html`: Upload · Columns · Check · Give · Confirm · Done,
one card each, with the step strip across the top.

**The step that earns the screen is Check.** The import has always split a
file into new leads, duplicates and bad rows — it just did it *while running*,
which is after the last moment anybody could change their mind. There is now a
dry run (`imports/preflight.ts`) that does the same split with the writes taken
out, so *"240 rows = 208 new + 18 duplicates + 14 bad"* is a number somebody
decides on rather than discovers. It also says who holds each duplicate now —
"with Rocky", "in Incoming" — which is what decides whether skipping them is
the right call.

It is built from the same pieces the real run uses, not a second
implementation, and the test proves the point rather than asserting it: it
runs the import afterwards and checks the preflight predicted exactly what
happened.

**"Agents I choose" now really means those agents.** The assignment could name
one person or a whole desk, but not a chosen handful — `split_even` quietly
meant everybody, so an owner who ticked four names would have found the batch
spread across ten. It carries a list of agents now, through the preview and
through the run.

Two things the screen says and the server keeps: nothing is in the CRM until
step 5, and an imported lead gets no countdown — it is a list to work through,
not a race.

### What the tests found that the screen would have hidden

- **`loadImport` does not select `headers`.** The preflight read them through
  it, got nothing, mapped every column to nothing, and called all 240 rows
  bad — a screen that would have told an owner their whole file was rubbish.
- **A row with a phone and no name is a lead, not a bad row.** Somebody who
  can be rung is contactable; the CRM would rather hold a number with no name
  than throw the number away. The test expected the opposite and the product
  was right.
- **`imports.skipped_count` is duplicates and bad rows added together.** The
  Done screen's split comes from the rows themselves, where it survives.

On a phone the step strip scrolls, the three-number split stacks, and the
mapping table becomes one block per column — a select cannot shrink to a third
of a 390px screen.

Server 2,776 tests. Web 484. Polish: 216 screens, nothing overflowing.

## Sales offers

Built from `design/web/sales-offers.html`, and it is a much smaller thing than
the offer builder in the original brief — in the design's own words: *"A sales
offer is a one-page price sheet for one unit. You share the link yourself in
WhatsApp. The CRM shows when the client opens it."*

Four numbers across the top, tabs for All · Draft · Shared · Accepted with
their counts, search and filters, and the list. Opening one shows the sheet as
the client will see it, whether they have actually opened it and how often, the
private link, and Share on WhatsApp or Telegram.

**Nothing here sends anything.** Making an offer writes a draft. "Share on
WhatsApp" opens WhatsApp with the message written and the link in it, and the
agent presses send; the CRM records that it went out. That is the design's
decision and it is the right one — an offer carries a price a client will hold
the brokerage to.

What the rules enforce, in the database and not only on screen: an offer can
only be built on a lead that person may work; the valid-until day cannot be in
the past; an offer cannot be marked accepted before it has been shared; and an
offer the client has already been sent cannot be deleted — deleting the record
does not unsend it, and a price somebody was quoted is worth keeping.

**The price is an integer of whole AED, and it is shown in full.** The first
version abbreviated it, so a unit at 2,050,000 appeared on the sheet as "AED
2.0M" — a fifty thousand dirham difference on a document a client holds you
to. Only the four tiles at the top round, where a month's total is a sense of
scale rather than a figure anybody quotes.

Migration 0037 adds four columns to the existing `offers` table and touches
none of the builder's: the unit label, the price, the payment plan, and when
the client said yes. "Accepted" is a timestamp rather than a new status value,
because changing an ENUM means `ALTER ... MODIFY`, which the migration guard
refuses on a live table and is right to — and because this table already works
that way, with "opened" and "reading now" read from the views rather than
stored.

On a phone the eight-column table becomes one card per offer, since a table
that wide is either a sideways scroll nobody finds or a squeeze that clips the
price.

Server 2,770 tests. Web 483. Polish: 212 screens, nothing overflowing.

## Settings, rebuilt from the design file

Emir, looking at the Settings screen being typed: *"Wait what design you make
now? Why its not match? With the new design"*

He was right. The design package holds **50 page designs** in `design/web/`.
The port script had pulled the page-specific styling out of **six** of them —
my-day, owner-home, calling, incoming, my-leads, lead — and every screen built
after that was built from `docs/v2/pages.md` and the API endpoints instead of
from its own design file. Right colours, right components, invented layouts.
The Settings screen being written at that moment was one page with three
boxes; `settings.html` is a section list with eight office pages behind it.

**Settings is now built from the design**, as five panels inside one shell:
General (theme as three miniatures, sounds with a test tone, language, the
office shortcuts with live numbers under each), My notifications, Company,
Attendance rules and Homes AI. Automations moved in behind the same nav.

What the design asks for that the CRM could not do yet, now done on the
server: **per-person notification settings** — about thirty switches, storing
only the differences from the default so a switch added later arrives on for
everybody, and refusing in the database, not only on screen, to let a VIP
alert be switched off; **the attendance rules** the design asks an owner
(working outside, the location asked once, "are you back?", whether a call
needs a check-in and whether "call anyway" is allowed); **what Homes AI may
do**, one switch per feature, so the AI can be narrowed rather than only
turned off; and **this month's AI spend per feature**, because "$38" does not
tell an owner which switch to turn off.

**One thing in the design cannot be built as drawn.** It asks for the office
*Wi-Fi network name*, "exactly as on the phone". No browser exposes the Wi-Fi
name, on any platform. The screen asks for the office's internet address
instead, which is what the live CRM already checks, and shows the address this
computer is being seen from so an owner sitting in the office can save it
without knowing what an IP address is.

### Three bugs the screenshots found that the tests could not

**Every icon in a styled slot was in the wrong place.** The design writes an
icon as `<i data-icon="phone">`; we render an `<svg>`. So `.input-icon>i`,
which is `position:absolute`, never matched, the icon became a flex child
that shoved the input sideways, and the office phone number was clipped
inside its own box. The same miss meant the open section's icon never turned
orange. The port script now emits every `i` selector a second time for `svg`.

**Each settings panel was wearing Settings' stylesheet.** Every design page
carries its own `<style>` block, ported and scoped to one class. The shell set
that class once, so the Company page's two-column grid never applied and its
preview column sat under the form instead of beside it.

**All seven settings routes overflowed a phone.** `design/web/` is the
computer design — `.set` is 216px plus 896px, which is 1112px of content on a
390px screen — and there is no phone version of these pages. They now stack,
with the section list as a scrolling row above the panel.

### And one test that was wrong four hours a day

`transfers.integration.test.ts` wrote its leave row for the **UTC** date while
the product correctly asks MySQL for Dubai's. Between 20:00 and midnight UTC
the two differ, the leave was yesterday's, and the person was not away after
all. It passed for twenty hours a day and failed for four.

Server 147 files, 2751 tests. Web 482. Polish: 208 screens, nothing
overflowing, clipped or undersized.

## One card for a batch, and an X to close it

Emir: *"When I add bulk leads it continues opening one-by-one notifications,
and they cannot cancel — they need to open the leads."*

The new-lead card is how an agent learns a lead is theirs, and the only way
past one was to open its lead. Forty-five leads at once meant forty-five
cards, each a separate interruption.

**Two or more waiting is now one card** — *"45 new leads for you"* — with
**Take all 45**, which accepts the lot in one press so nothing goes back to
the owner. One lead still gets the card it always had, with the countdown.

**And there is an X.** It hides the card for ten minutes rather than
accepting anything, and says so: *"Hidden for 10 minutes. The lead is still
yours and the clock is still running."* A close button that quietly stopped
the clock would be worse than one that will not close.

## The loop that was taking leads off agents mid-conversation

Emir, an hour after the last release: *"I already gave our agents leads, but
it comes back down again to my account as owner. So now how can I give it to
them? Because they already starting to talk, some of the contacts is already
gone."*

Two faults, one on top of the other.

**Every hand-out from Incoming armed a five-minute clock.** Nine agents were
given leads, none tapped *accept* inside five minutes because they were busy
talking to the clients, and every lead was taken off them. Handing them out
again started the same clock. The clock is now a tick-box above the agent
list, off by default, the same rule as the Add Lead popup: a lead a person
places deliberately is not a stranger sitting on a form. Leads that arrive by
themselves still get it, which is what it was built for.

**And a returned lead was invisible.** Sending a missed lead back to whoever
gave it out was right, but it landed in that person's own leads, and no screen
hands a pile of those back out. Incoming — which already has the tick-boxes
and the "Send to" row — was only ever filtered to leads nobody owns. It now
also lists the ones that came back to you, tagged **Came back to you**, and
they leave the list the moment you give them to someone or ring them yourself.

The leads already stuck from the hour before this release are brought into
Incoming by the migration, read from the activity written when each came back,
and skipped if their holder has since rung them.

## Three doors a lead comes in by

Emir set out how leads should reach the CRM, and the rules differ by who put
the lead there. He adds it and gives it to an agent: that one can carry the
five-minute clock, and he chooses Hot or Normal as he assigns. An agent adds
their own lead: no clock, nobody takes it off them. A bulk import: never a
clock, which was already true.

Three things changed to match.

**Hot or Normal, at the moment of assigning.** Two cards rather than a
tick-box, with the consequence written on each. Normal is the default. Neither
appears on an unassigned lead or one you keep yourself, because a clock takes
a lead off its holder and there is nobody to take it from.

**A missed lead goes back to whoever gave it out,** instead of to the next
agent in the round-robin. The round-robin stays for leads the CRM assigned
itself — nobody chose that agent — but a hand-over returns to the person who
made the decision, with the relationship, a note in the history and a message
saying why.

**A lead you add and keep counts as contacted.** "Call them, today — nobody
has spoken to them yet" was appearing on leads their owner had just come off
the phone to. It now records the touch, which fixes the untouched counts and
speed-to-lead with it. The rule underneath was wrong in every case it could
fire: a New Lead only reaches the stage rules once somebody has reached out,
so it asks for a follow-up after two quiet days instead.

## Sharing a batch out by number

*"We have 9 people, we have more than 600 leads, we can give 500, like this."*

Percentages could not say that — nobody knows what share of 637 leads makes
100 each, and the answer moves every time another row is imported. **By exact
number** takes a count per agent with a running total against the file, and
leaves whatever nobody asked for in the pool rather than spreading it over
everybody to make the sum come out.

Three places build the distributor's input field by field, and all three would
have dropped the new numbers in silence; the integration test runs a real file
through the import worker and counts the rows, which is what caught it.

## Bulk import had no door

Emir: *"Where is the upload for leads? I cannot upload bulk."*

It was built in Step 9 and has been there ever since — the upload, the column
mapper with the AI suggestions, the cleaning step, the duplicate check against
the CRM, the assignment step, the report, the 24-hour undo, a background job
that chunks 100,000 rows, and tests. Three routes, `/imports`, `/imports/new`
and `/imports/:id`, all three in the layout pass every time it runs.

**And nothing anywhere linked to them.** No sidebar row, no button, no entry
in the command palette's visible list. It could only be reached by typing the
URL. A feature nobody can find is a feature nobody has, and the owner going
looking for it and failing is the only test of that which matters.

**Import leads** is now in the sidebar, for owner, admin and manager —
matching the server, where `importsRouter` sits behind `requireManager`, so an
agent seeing the row would only have met a refusal.

Checked in a browser for all three roles: the owner and the manager see it and
it lands on a working screen; the agent does not.

## Reset password now hands you something you can send

Emir had five accounts whose passwords he had never seen — they are shown once
when the account is made, and that moment had passed. *"I don't know their
password, so how can I send it to them?"*

**Reset password** has always made a new one. It printed it into a small box
with a Done button, which answers "what is it" and not the question people
actually have, which is "how do I get it to them". It opens the handover card
now: the picture, **Copy & open WhatsApp**, **Open in your email app**, and
**Copy as words** — the same four ways out as a new invite.

**A reset is not a welcome.** The card knows the difference: "A new password,
Tej — your old one has stopped working" rather than "Welcome, your CRM is
ready", and the three day-one rules are dropped, because they are noise to
somebody who has been using it for a week. The card is shorter to match, in
the picture and in the words.

## The role was a pill nobody could change

Emir created five of the new team as **Admin** rather than Agent, and then
found there was no way to correct it — the Role column in Settings → Team was
a read-only pill, and the only actions on a row were *Reset password* and
*Deactivate*. The only route back was to delete the accounts and start again.

The server has accepted a role change the whole time. Nothing ever asked for
one. The Role column is a dropdown now: Agent · Manager · Admin, changed in
place, taking effect at once.

**Owner is not in the list.** It stays a pill on an owner's row and cannot be
set from the table. Owner can remove other owners and export everything; it is
not a thing to hand over from a dropdown in a table, for the same reason the
bulk invite refuses it.

Why this matters more than the five accounts: **Admin sees every lead in the
company**, manages integrations and can export. Five agents holding that was
the actual problem, and it is now two clicks to fix rather than nine accounts
to delete and recreate.

## The handover card, and the address is crm.homes.me

**The address.** Emir: *"crm.homes.me is our main address, not
mycrm.emirdulovic.com."* This file said the opposite, flatly — "a move that
was planned and never made". It was made. `CLAUDE.md` is corrected, the
domain-move item in `SETUP_NEEDED.md` is marked done, and the welcome email's
test now expects `crm.homes.me`. Older documents keep the old address; they
are history, not instructions.

**The handover card.** Email to @homes.me is not connected, so the nine
sign-ins go out on WhatsApp — and a wall of plain text with a password in the
middle of it is easy to skim past and easy to get wrong. Every created row in
the invite result now has a **Card** button: the same design as the welcome
email, as a picture, with the person's address, their password, and the three
things that matter on day one.

- **Save the picture** writes a PNG, roughly 1060 × 1490, which fills a phone
  screen in WhatsApp without being cropped.
- **Copy as words** gives the same thing as text, for anyone who would rather
  paste than send an image.
- It is drawn as SVG and rasterised through the path the business card already
  uses, fonts and all, rather than adding a library to photograph the DOM.
- The card says on its face what to do with it: send it on their own chat,
  never in the team group.

The name on it is capitalised the same way the server capitalises the account
name, so the card and the account agree — "Tej", not "tej".

**Both ways out, today.** Emir wants these sent by email *and* WhatsApp, and
neither channel is connected. So the card offers what works with nothing
configured: **Open in your email app** builds a `mailto:` the operating system
hands to Gmail or Outlook, filled in and addressed, sent from Emir's own
address; **Copy & open WhatsApp** copies the words and opens WhatsApp Web to
paste into.

That second one is deliberately *not* a `wa.me/?text=` link, which is the
obvious way to do it. That form puts the password in a URL on Meta's servers
on the way to the app, and a credential should not take a detour through a
third party to travel between two people in the same office. One paste is a
fair price.

## Inviting the team, and the email that tells them how we work

Nine agents joined on one day. Creating them one form at a time is nine
chances to mistype a role, and a wrong role is somebody seeing the whole
team's leads.

- **Settings → Team → Invite several.** Paste the addresses, pick the role
  once, and it creates an account each. The passwords come back once, in a
  list with a Copy button, to be handed over on WhatsApp or in person.
- Only an address is asked for. There is no name to ask for yet, and an
  invented one is worse than an obvious placeholder: `tej@homes.me` becomes
  *Tej*, and each person fixes their own on first sign-in in the welcome flow
  that already asks who they are.
- **The welcome email** carries the sign-in and the five things Emir asks of
  everyone: open the CRM every day; mark that you are in each morning (and
  what the office Wi-Fi has to do with it); answer a new lead inside five
  minutes, and what happens after five; your manager reads every lead; and the
  CRM is still being built, so say what is broken. It ends *Close more, earn
  more.*
- The email ships as plain text as well as HTML, because this one carries a
  password and a mail client that blocks HTML must not deliver a blank message
  with somebody's only credential inside it. No unsubscribe and no tracking
  pixel: it is a staff email, and nobody unsubscribes from being told how to
  log in to their own job.
- When email is not connected the invite says so plainly and the list is still
  there to copy. Nothing is lost and nothing is silently not sent.

**What it refuses, with a test each:** a second account on an address that
already has one (and it does not touch the existing password), a repeat inside
one paste, a line that is not an address, the owner role handed out from a
textarea, and anybody below admin using it at all. The temporary password is
returned once and never reaches the audit log — there is a test that greps the
log for it.

23 new tests, 12 of them against a real database.

## The sign-in page, with the team on it

Emir sent a reference and a folder of 3D images of the homes.me team in the
Dubai office, logo on the wall, Burj in the window. The teal gradient panel is
gone and the photograph is the page.

- **Two cuts of the picture, not one scaled.** The tall 1200x1600 is drawn for
  a side panel; on a phone that panel becomes a 184px band across the top,
  where a portrait crop shows three foreheads, so the 16:9 standing shot is
  swapped in with `<source media>`. The browser picks on the panel's shape,
  not the screen's.
- The headline sits in a gradient scrim over the picture, white on near-black,
  and is hidden on the phone band where there is no room for it — the form's
  own heading carries the words there.
- **"Welcome back"** replaces "Sign in" as the heading. The button still says
  what it does.
- The logo moved to the form side, which survives the phone crop.
- Everything the page already did is untouched: the sign-in link, "keep me
  signed in", the first-run redirect to /setup, the same-answer-either-way
  reply when somebody asks for a link.

**The preview could not show this screen at all.** It boots signed in, so
`/login` bounced to the Dashboard on every load. `emir.previewSignedOut` in
localStorage now holds it on the login page — the one screen the preview
existed to show and could not.

## Your own face in the corner, and sign-out asks first

- **The sidebar showed initials to everybody**, including people who had
  uploaded a photo — the photo was only ever read on the profile screen. The
  signed-in user now carries `photo_url` from the session query through
  `/api/auth/me` to the shell. It uses the shared `Avatar`, not a bare `<img>`,
  because a photo that fails to load paints the browser's broken-image glyph
  over the initials underneath — which is a bug this repo has already had once.
- **Signing out asks first.** It was one click from the sidebar and from the
  command palette, it ends the session on the server, there is no undo, and
  whoever did it by accident has to find their password again. *Stay signed in*
  or *Sign out*.
- The name in the sidebar footer was already a link to the profile; it now
  shows the face above it.

**One thing the guards caught.** The sign-out hooks went in below
`if (!user) return null`, and `hook-order.test.ts` failed — a hook after an
early return is a real React fault, not a style point. Moved above it.

## A white sidebar, a highlight that slides, and the right time of day

- **The sidebar is white.** Emir asked for it, and the active row could not
  stay white with it — a white pill on a white column is no pill at all. The
  current screen is a soft green tint with green text: 6.11:1 on white, and
  10.33:1 in dark, where the sidebar stays charcoal.
- **The highlight slides between rows** rather than jumping. It is one element
  measured against the active link and moved, because a background painted on
  each row can only fade, never travel. It does not slide on the first paint,
  and it does not move at all under *reduce motion*.
- **"Good morning" at two in the afternoon.** The check-in card said it at any
  hour, two lines above the Dashboard's own "Good afternoon, Test". It now uses
  the same three-part greeting on the same Dubai clock, and once the start time
  has passed it says *"the day started at 10:00"* rather than *"starts 10:00"*,
  which at 14:30 was not news.

## The CRM now says when attendance is off

Emir opened an agent's account looking for the check-in button and there was
nothing there. He was right to ask. Attendance hides itself completely until
an owner saves an office address and ticks the switch — which is correct, and
was also completely silent.

- **Attendance is on the "not switched on yet" list** on the owner's dashboard
  now, beside email, WhatsApp templates, push and Emir AI. It reads *"Nobody is
  asked to check in"* when no address is saved, and *"the switch is off"* once
  one is, because the fix is different in each case. Pressing it goes straight
  to the right tab.
- **Those links never worked.** Settings kept its tab in `useState('profile')`
  and ignored `?tab=` entirely, so every row on that checklist — all four that
  existed before this one — dropped the owner on "You" and left them to find
  the rest. The tab comes from the URL now, so the links land, refreshing keeps
  the tab, and the back button works. A tab the viewer's role does not have
  falls back rather than rendering a dead panel.
- Four tests, against a real database: attendance appears, it is not ready out
  of the box, the two reasons read differently, it stops nagging once it is on,
  and every row's link names a tab.

## Office attendance, on the office Wi-Fi

Emir asked for a way to see who actually comes in: *"if somebody is come to
our office, Wi-Fi range, like morning, ten, they should at least put our CRM
like they are here."* Duty hours are 10:00–19:00, Saturday 11:00–15:00,
Sunday closed.

**What an agent sees**
- A card at the top of the Dashboard, before the first lead of the day:
  **Good morning · you are on the office Wi-Fi · starts 10:00** and one
  button, **I am here**. After the tap it collapses to a tick and the time.
- Off the office network the same card offers **Working outside** instead,
  which asks where they are — a developer's sales centre, a viewing — and
  that is never counted as late or as an absence. It is the whole reason the
  feature does not just measure the Wi-Fi.
- The card hides itself entirely when attendance is switched off or the
  office is closed that day.

**What the owner sees**
- A new **Attendance** screen, owner and admin only, over 7, 30 or 90 days.
  One row a person, one square a day, because *who is not turning up* is a
  shape you see rather than a number you read.
- A square is one of four: in the office, in but late, working outside, or
  not in. Closed days and days still to come are left blank and never count
  against anybody.
- Pressing a square names the person, the day, the time and the place. Per
  person, the counts: in, out, late, missed.

**Where the rules live**
- **Settings → Attendance**, owner only. It shows the address the server
  sees this browser arriving from, with an **Add this one** button, so Emir
  standing in the office never has to find or type the number — and when the
  line's address changes, which on a UAE broadband line it will, the fix is
  two taps. Two Wi-Fi lines are supported because the office has two.
- Hours, Saturday hours, the grace minutes and the closed days are all
  editable without a deploy.
- Attendance stays **off** until an address is saved. An empty list refuses
  everybody rather than waving everybody through.

**Things that were decided rather than assumed**
- **The address is read from the right-hand end of `X-Forwarded-For`, not the
  left.** Everywhere else in this codebase `clientIp()` takes the leftmost
  entry, which is the honest client address but is also the one a client can
  write themselves. For attendance that would mean anybody could send a
  header and check in from home, so this one route takes the address the
  proxy actually saw.
- `::ffff:203.0.113.10` is the same machine as `203.0.113.10`. Comparing
  those as strings never matches, and the office would have had a button
  that refused everybody with no clue why.
- One row a day, `ON DUPLICATE KEY UPDATE id = id`: the first tap wins, so a
  double tap is not two arrivals and a change of mind does not rewrite the
  morning.
- A tap at half past midnight Dubai is still the previous UTC day. Days are
  filed under the Dubai date, or somebody's Tuesday lands on Monday's row.
- It is a nudge, not a lock, and the Settings page says so: a VPN into the
  office would still get through. Every check-in records the address it came
  from so a day that looks wrong can be checked.

**Two faults the contrast numbers caught**
- **In dark mode "working outside" and "not in" were at 1.00:1** — identical
  brightness, for two states that mean opposite things. In light mode "late"
  and "working outside" were 1.15:1. The stage palette was being borrowed for
  squares that sit side by side at 14px, which it was never picked for.
- Attendance now has its own four values, spread deliberately across the
  usable brightness range: every pair of the three filled states is at least
  1.78:1 apart in both themes, and each is at least 2.95:1 on the panel. On
  top of that **"working outside" is drawn as a ring rather than a filled
  square**, so it is told apart by shape and never by colour alone.
- The day labels were turned sideways and the scrolling box cut the top off
  every one. They are two upright lines now — letter over number — with a
  rule down the first of each month.

**Spacing, after Emir looked at it on the live site**
- At seven days the table was stretching to the panel, which put a hundred
  pixels between one square and the next and a hole beside the names. Fixed
  columns now, so seven days is a compact block and ninety days scrolls, with
  the same rhythm in both. A rule and a wider gap before the four totals.
- The summary card and the grid were flush against each other — the two panels
  had no gap at all. Every other screen in the CRM wraps its panels in `.dash`,
  which carries the 14px between them; attendance did not. Both the screen and
  the Settings tab do now.
- On a phone the name column was taking half the width and leaving four days
  on screen. It narrows and truncates there; the grid is what the screen is
  for.

**Checks**
- 28 new tests, 18 of them against a real MySQL: the office address lets you
  in and any other refuses, working outside is allowed from anywhere, a
  closed day and a future day are not absences, a deactivated person leaves
  the grid, and one person cannot see into another's day.
- Server 2563 tests pass, web 435, and `npm run polish` is clean over 112
  screens with `/attendance` added to its route list.

**Emir still has to**
- Open Settings → Attendance **while on the office Wi-Fi** and press *Add
  this one*, then do the same on the second Wi-Fi line, then switch
  *Ask everyone to check in* on. Until then nobody is asked anything.

## The CRM goes green

**Changed**
- Emir did not like the teal, looked at three palettes on his own Dashboard
  and chose the green with a **soft mint sidebar**. The whole CRM follows:
  background, bar, buttons, charts, gauges, funnel bars, the welcome flow,
  the confetti and the agent's new-lead email, in light and dark.

**Three faults the contrast numbers caught, that looking would not have**
- **The primary button came out dark-on-dark, at 1.67:1.** A later rule
  replaced the lime gradient with flat `--primary`, and `--primary-ink` is
  dark. The cause underneath: one token doing two jobs. `--primary` is used
  as *text* in 92 rules and as a *fill* in 36, and no single green does
  both — lime is unreadable as text, olive is lifeless as a fill. Fills now
  take `--grad` (lime) with dark text; `--primary` stays the deep olive that
  reads on a panel; `--primary-2` is the brighter green for drawn things,
  chart lines, arcs and sparkline dots.
- **White on lime is 1.28:1.** Every lime surface now carries
  `--primary-ink`: the button, the active nav row, the login art, the AI
  bubble, the phone's add button and the email's call to action.
- **Urgent red and the brand green sat at exactly the same brightness.**
  Different hues, so fine for most people and identical for the ~8% of men
  with red-green colourblindness. Urgent moved from `#C2181B` to `#991B1B`:
  1.36:1 apart in brightness, 8.31:1 on white.

**Dark mode, corrected after Emir looked at it**
- *"What did you make for the night color? Dark color. It's very bad."* He
  was right. I had tinted the dark theme's **surfaces** green — the field,
  the panels, the sidebar and the four big blurred shapes behind everything
  — so the whole screen read as swamp rather than as a dark CRM. The rule I
  broke is the plain one: in a dark theme the colour belongs on the accent,
  never on the furniture. Surfaces are neutral charcoal now and green
  appears only on the button, the chart line, the gauge and the active row.
- The muted grey came out at 4.18:1 against the new neutral panels, just
  under standard; lifted to 5.03:1.

**Deliberately unchanged**
- **The stage colours.** New is blue, Attempted tan, Engaged cyan,
  Appointment purple, Won deep green, Lost red: six hues so the board can be
  read at a glance. Painting them green would have broken what the board is
  for.
- **Won and WhatsApp** moved to deeper greens so they stay apart from the
  brand lime (5.50:1 and 3.12:1) rather than merging into it.
- **The donut's slices** were reordered to alternate light and dark; the
  weakest neighbouring pair is now 2.68:1. Light-to-dark reads tidily in a
  list and puts two near-identical greens side by side on a ring.

**Still teal, awaiting Emir's decision**
- The public business card, the client offer pages, the website lead form
  and the client email layout. Those are what a buyer sees, and the choice
  is green (match the CRM) or orange (match homes.me). My recommendation is
  orange: a client's reference point is the website, not the CRM.

**Checked**
- Every text colour in the new palette at 4.5:1 or better, both themes.
- 108 screens through the layout pass, nothing overflowing or clipped.
- A browser sweep of five screens in both themes for leftover teal.

## The welcome, rebuilt around Emir's ten pictures

**Changed**
- **A two-column page**, from Emir's reference: the question and its answer
  on the left under a segmented bar that fills as you go, a tall picture of
  a person on the right. On a phone the picture goes on top, because it is
  the thing that makes this feel like an arrival rather than a form.
- **A new step after the name: "Which one is you?"** Emir supplied two
  matching sets of illustrations — a man and a woman, in the same five poses
  — and asked that each person see the one that looks like them. You tap a
  picture; every screen after it uses that set.
- **A pose per question**, so the picture means something rather than
  decorating: at a laptop for the year's goal, holding keys for deals a
  month, thinking for how big we can get, daydreaming for the dream, and
  confetti for five years and for the thank-you.

**A judgement call worth recording**
- It is stored as **which set of pictures to show, not as a gender field.**
  A gender column on a staff record is personal data under the UAE PDPL: it
  would need a reason to exist, a retention rule and an answer to "who can
  see it". Nothing in this CRM needs one. What the welcome needs is which of
  two folders to read a JPEG from, and that is all `avatar_set` is. The step
  can be skipped, and skipping it shows one of the two.

**Weight**
- The ten images arrived as 2.0 MB of JPEG. They ship as WebP at the size
  they are actually displayed: **607 KB for all ten, and about 330 KB for
  the set one person sees.** The next question's picture is fetched while
  the current one is being answered, so the panel does not flash empty on a
  phone.

**Guarded**
- `questions.test.ts` now reads `web/public/onboarding` and fails if a
  question names a pose with no file, for either set. A list copied into the
  test would agree with itself while the picture was missing; the only thing
  that catches that is looking in the folder.

**Migration**
- `0033_onboarding_avatar.sql`. Additive, nullable.

## Faces on the team wall, everywhere rather than in one panel

**Fixed**
- Emir, looking at the live site: *"why have down pic, why dont have last 3
  dayes pic"*. The new "Most posts this week" panel drew people's
  photographs; the leaderboard above it, the post cards, the composer and
  "On now" drew initials for the same people on the same screen. He could
  see his own face in one list and "ED" in the one above it.
- Mine: I added the photo to the panel I was building and did not look at
  what it now sat next to. `photo_url` is now on the feed query, the
  leaderboard and the online list, and every avatar on the wall takes it —
  a face where somebody has uploaded one, initials where they have not.
- The composer takes yours from the team list the page already loads,
  rather than adding a column to the session, which is read on every
  request in the CRM and is not the place for a decoration.

## Settings > Profiles: what the team wrote

**Added**
- **One screen for the owner and admins** with every person's profile and
  every person's welcome answers. Per person: how finished their profile is
  as a percentage, **which fields are still blank by name**, where they got
  to in the welcome (Answered / Part way / Skipped / Not started), and their
  answers under the questions they were asked. Filters for Everyone,
  Answered and Still waiting, plus a search over name and email.
- **Completeness counts only what a client sees** — photo, job title,
  headline, about them, languages, what they sell, and the phone and email
  for clients. WhatsApp and the social links are extras: chasing somebody for
  an Instagram handle is how a completeness number stops meaning anything.
- The screen says in one line that everyone is told on their first sign-in
  that these answers are read. It is the promise being kept, not a surprise.

**Permissions**
- Owner and admin. `/api/onboarding/all` already refused anyone else; the tab
  is hidden as a convenience, not as the control. An agent opening Settings
  sees "You" and nothing more, which is what it checked in the browser.

## Team wall: pictures, GIFs, emoji, and who everybody is

**Added**
- **Pictures and GIFs on a post.** `wall_posts.media` has held a list of
  descriptors since the wall was built and the API has always accepted them;
  there was simply no way to get a file onto the server. There is now:
  `POST /api/wall/media` (JPEG, PNG, WebP, GIF, up to four a post), a
  `wall_media` row per file, and `GET /api/wall/media/:id` to serve it back.
  A GIF is an ordinary `<img>`, so it animates with nothing extra.
- **An emoji button** on the composer: ten, enough to fit one row on a phone,
  inserted at the end of what is typed.
- **Most posts this week** in the sidebar, the last seven days, people's own
  posts only — the CRM's automatic announcements are not somebody's posting.
- **A team tab** beside the wall, with a search box over names, languages and
  projects. It shows the working half of a person only: name, role, job
  title, headline, languages, what they sell. Birthdays, home country and
  phone numbers stay on the profile the person chose to fill in. A directory
  is read by everyone, so it holds what helps you hand a lead to the right
  colleague and nothing else.
- **`Avatar` now takes a photo**, with the initials underneath it.

**Found while checking it**
- **`alt=""` does not hide a broken photo.** The first version put the image
  over the initials and relied on an empty alt; with a size set in CSS,
  Chrome still paints a small broken-image icon in the corner of the circle,
  over the name. The markup read correctly, TypeScript was happy and every
  test passed — breaking one in a real browser is the only reason it was
  found. `Avatar` now drops an image that fails, remembering which url
  failed so a later photo still gets its own try. `avatar.test.ts` keeps the
  handler from being quietly deleted.

**Guarded**
- **`jsx-escapes.test.ts`** — a backslash escape inside a JSX attribute is not
  an escape. `placeholder="the floor\u2026"` renders those six characters,
  while `{'Adding\u2026'}` one line away is a real string literal and works.
  TypeScript is happy either way and every test passes, which is why this has
  now slipped through twice. The check reads the source and names the line.
- **`Wall.media.test.ts`** — the media column is JSON, so it is whatever is in
  the row. Only a path on our own origin is rendered: an `<img>` pointed at
  `https://somebody-else/track.gif` tells that site who opened the post, from
  where and on what device, with nobody having clicked anything.

**Migration**
- `0032_wall_media.sql`. Additive.

## Card studio: inside the CRM, and icons you can actually see

**Changed**
- **The studio lives inside the app shell**, at the same address. It was a
  standalone public page — it holds no CRM data, so it could be — but somebody
  who opens it is in the middle of a working day and had no way back to their
  leads except the browser's back button. The links from My profile and
  Settings → Company now navigate inside the app instead of opening a tab.
- **The contact icons on the dark back are white, not orange.** Orange on Night
  is 4.9:1, which reads fine as a block of colour and disappears as a 0.3 mm
  outline at 2.5 mm — on the first PDF the owner opened, the phone and email
  icons had gone. They now match the text they label, at 14:1, and the stroke
  went from 0.26 to 0.3 mm. The accent stays on the first name and the logo,
  which have the area to carry it; the orange back keeps its dark icons,
  because dark on orange is 4.9:1 and white on orange is only 3.6:1.

## Correction: it was deploying the whole time

**Found**
- The CRM is deployed by **Hostinger's own GitHub integration**, which watches
  the working branch and ships every push to mycrm.emirdulovic.com in about 75
  seconds. The panel lists every commit of this build, green.
- I had recorded the opposite. `.github/workflows/deploy.yml` fires on a branch
  called `main`, there is no `main`, and it has never run — all true — and I
  turned that into "nothing has ever reached the live site" and put it at the
  top of the final report, then had the owner chasing SSH keys and repository
  secrets for a path nothing uses. The container cannot reach the site, so the
  honest claim was always "I cannot see from here"; one screenshot of the
  hosting panel settled it.

**Changed**
- `FINAL_REPORT.md` §1, `SETUP_NEEDED.md` §0, `PROGRESS.md` and `CLAUDE.md`
  corrected, each keeping the mistake visible rather than quietly rewritten.
- `deploy.yml` and `docs/DEPLOYMENT.md` now open by saying they are not the
  live path and to check the hosting panel first.
- `CLAUDE.md` now leads with the fact that matters most here: **every push is a
  release to ten people, with no staging and no approval step.**

## The Business Card Studio

**Added**
- **`/tools/business-card`** — three homes.me designs, your details, and a file
  the printer can use. Three steps on one page, nothing sent anywhere, and the
  last card you made is remembered in the browser. Public, because it holds no
  CRM data and the team should be able to make a card from a phone.
- Every output comes from **one artboard**: `renderFace()` draws a card side as
  SVG in real millimetres, and the preview, the PDF, the PNG, the JPG and the
  shareable mockup are all that same string. A pretty preview with a separate
  print path is how a card gets approved on screen and arrives wrong from the
  printer.

**Found while building it**
- **Poppins was missing in three places, each of them silent.** The brand sheet
  sets the card in Poppins; the CRM is Inter. The preview rendered in Inter,
  the PDF fell back to Helvetica, and the PNG and JPG fell back to the system
  sans — because an SVG rasterised through an `<img>` is an isolated document
  and cannot see the page's fonts. The third is the dangerous one: the preview
  next to the download button was right while the downloaded file was wrong.
  Self-hosted now, embedded in the PDF, and inlined into the SVG before
  rasterising.
- **The first PDF had the rounded corners baked in**, so the artwork arrived as
  a rounded shape on a white page. Rounded corners are a die-cut: ink has to
  run past the cut or the finished card shows white slivers at every corner.
  The print artwork is square and full-bleed now, with the radius written on
  the PDF's own note page.

**Verified in a browser, not by inspection**
- PDF: 3 pages at 91 × 61 mm, 187 vector drawing operators, all three Poppins
  weights embedded (`pdffonts` says `emb yes`), rasterised and looked at.
- PNG and JPG: exactly 1075 × 720, which is 300 DPI at 85 × 55 mm plus bleed.
- Mockup: 1080 × 1080. All six files download with no page errors.

## The agent's own card — and the company name that never reached it

**Fixed**
- **The business card and the signature on every client email printed a
  hard-coded company name.** Both read an `app_settings` row called `company`
  and took `.name` from its JSON; nothing has written that row since the
  Company screen was built, which stores one setting per field. The owner could
  fill in Settings → Company, press Save, and the two things clients actually
  see would go on saying the old name — with no error and no blank to notice,
  because the fallback looked like a real answer. Both now read the record the
  screen writes, through one `brandingFrom()` so they cannot drift apart again,
  and `config/company-source.test.ts` fails the build if anything reads the
  dead row.
- **The card refused a photo uploaded to the CRM.** It only accepted
  `https://`, and a photo uploaded here is a path on this server, so it fell
  back to initials. Same-origin paths are accepted now; `//host`,
  `javascript:` and `data:` are not, because this page is public and has no
  session behind it.

**Added**
- **An agent can put a photo on their own business card.** `users.photo_url`
  existed, the card rendered it, the email signature used it — and nothing in
  the product could set it. There is now an upload on the profile screen, built
  like the company logo: one file per person, 4 MB, rate-limited, with a `?v=`
  so a replacement is not served from cache. The image route is public, because
  a business card is opened by people who have no account; everything else on
  that router still needs a session, and changing somebody else's photo is
  owner and admin only.

## Two from the live CRM: a lead nobody could open, and notes that move the card

**Fixed**
- **"This lead belongs to another agent" — on the agent's own lead.** Reported
  with screenshots: the only agent on the team saw a lead on My Leads and was
  refused when he tapped it. Both answers came from the server and contradicted
  each other, because they asked different questions — the list scopes on
  `opportunities.owner_user_id`, as every list does, and the page scoped on
  `contacts.owner_user_id`. Those agree until a person already in the CRM gets
  a second enquiry assigned elsewhere, which is the ordinary case: the
  contact's owner is sticky by design, and `add-lead` fills it only
  `WHERE owner_user_id IS NULL`. The same check gates the notes panel, the
  inbox thread and sending email, so the lead was not merely unopenable, it was
  unworkable. Owning the person **or any of their enquiries** is now enough; an
  agent with no claim on either is still refused, and both halves are held by
  `lead-visibility.integration.test.ts`, which reproduces the contradiction
  before it holds the fix.

**Added**
- **Writing a note moves a New Lead to Attempted Contact.** Asked for by the
  team — the note is the evidence that the call was made, and a stage somebody
  has to remember to drag is wrong by Thursday. It goes through `moveStage`
  rather than an UPDATE, so it writes the activity, the audit row and the Meta
  `contacted` quality event exactly like a move made by hand, and the agent is
  told it happened rather than finding out later. The limits live in one pure
  function with the reasoning beside them: only out of New Lead (a note on an
  Appointment Scheduled lead must not drag it backwards), only while the lead
  is open (a note on a Won deal is history, not a reopening), and never for the
  automation account.

**Verified**
- 2,337 server tests and 367 web tests pass against a real MySQL 8, plus a
  browser run as the agent on the exact shape from the screenshots: the lead
  opens, the note saves, and the pill reads Attempted Contact.

## Handover — and the deploy that never ran

**Fixed**
- **Two concurrent first-run setups both created an owner.** CI run 85 failed
  on `setup.integration.test.ts` and runs 86 and 87 passed, so it sat in the
  history looking like a flake. It is a race: the route took
  `GET_LOCK('emir_crm_setup')` and released it *inside* the transaction, so the
  window between the release and the commit was the window that mattered. The
  second connection took the lock, counted a `users` table that still looked
  empty because the first insert was uncommitted, and inserted a second owner.
  Two owners, no error anywhere. On a public address that means somebody
  submitting the setup form in the same second as the owner gets an owner
  account on a CRM that reports nothing wrong. The guarantee moves into the
  schema: `setup_claims`, one row, primary key always 1, written in the same
  transaction as the account, so the loser blocks on the key and then gets a
  duplicate. No lock ordering to get right and nothing an edit to the route can
  switch off. That test now passes twelve runs out of twelve; the old code
  passed about two in three.
- **27 tables were never emptied between tests**, so a row written by one test
  reached the next — notes, notifications, wall posts, kudos, XP events,
  badges, profiles, email campaigns and their events, preferences, AI usage,
  `app_secrets`, lead AI scores, assignments. Found by adding `setup_claims`
  and watching four tests in an unrelated file go red. All 27 added to
  `TRUNCATE_ORDER`, and the suite stayed green, which says nothing had been
  depending on the leak. `testing/reset-complete.test.ts` now checks that list
  against the migrations, so the next new table is a decision rather than an
  oversight; only `migrations`, `pipelines` and `pipeline_stages` are kept, each
  with its reason beside it.

**Found**
- **`npm run e2e` had stopped working, and that hid two things.** The only
  check that drives the real app in a browser had not been run since the tour,
  the rebrand and My Leads landed. Seven of its twenty steps failed and not one
  of them because the product was broken: it waited for "Emir CRM" on a login
  page that says homes.me, it clicked a `/contacts` sidebar link that Step 7
  replaced, and five steps died because the tour is modal on a first sign-in
  and was swallowing every click after the dashboard. The tour behaviour is
  right — the dim catches a click and skips, Escape closes it, `aria-modal`
  says so — but a smoke test that trips over it never gets run again, and the
  `/contacts` step had been "passing" by finding nothing at all. The tour is
  now a step of its own: it must appear for an account that has never seen it,
  and Escape must close it. Twenty steps, green twice in a row against a real
  server, a real MySQL and a real Chromium.
- **`deploy.yml` has never run once.** It fires on `workflow_run` of CI with
  `branches: [main]`, and this repository has no `main` — the work is on
  `claude/new-session-krd7bx`. 87 pushes, 87 green CI runs, zero deploys: so
  nothing from Steps 0–17 has reached crm.homes.me. A workflow that never
  triggers reports nothing, which is the worst shape a deployment bug can take.
  Left unfixed deliberately — a rename or a dispatch both put new code on a
  server ten people use — and written up as `SETUP_NEEDED.md` §0 with both
  routes, click by click. The `main` filter stays as it is, because `main` is
  the right answer once one exists.
- **Nine settings in the handover file do not exist.** `SETUP_NEEDED.md` told
  the owner to paste `EMAIL_API_KEY` (the code reads `BREVO_API_KEY`),
  `EMAIL_TEST_INBOX` (`EMAIL_TEST_REDIRECT`), `MAXMIND_LICENSE_KEY` and
  `FEATURE_GEOIP` (one `MAXMIND_DB_PATH` and a downloaded database), three
  `VAPID_*` keys (push is Firebase: seven `FCM_*` values) and four `FEATURE_*`
  switches that were never built, because each feature turns itself on from its
  own credentials. Every one was written before the feature was finished. The
  cost is specific: the owner is not a programmer, he pastes what he is told,
  presses Restart, sees the feature still off, and cannot tell a wrong
  instruction from his own typing.
- **`SETUP_NEEDED.md` §5 never named `WORKER_IN_PROCESS`.** That section exists
  to make sure the timers run, and the one setting that makes them run was not
  in it — the developer docs have it (`.env.example`, `DEPLOYMENT.md`,
  `GO-LIVE.md`) but the owner-facing file said "check the app says Running" and
  stopped. Managed hosting runs one process per application, the worker is
  where the 5-minute rule, the follow-ups and the instant welcome live, and the
  default is off. With it off every screen works and nothing is ever sent, which
  is the worst failure this product has. Found by reading `/health` on a running
  server: `"worker":"separate"`. §5 now names it and gives a URL to check it in
  a browser.
- **15 settings the server reads were missing from `.env.example`**, `HOST`
  among them — the bind address a managed host needs to see the app as up.

**Added**
- `config/env-docs.test.ts`, which reads the Zod schema and fails the build
  when `.env.example`, `SETUP_NEEDED.md`, `README.md`, `docs/DEPLOYMENT.md` or
  `docs/NOTIFICATIONS.md` names a setting the server does not read, when
  `.env.example` invents one, or when it leaves one out. Verified by breaking
  it. This is the fifth check that reads the source rather than trusting it,
  and like the other four it exists because it caught something real.
- `FINAL_REPORT.md` — the whole build in plain English: what it does, what I
  found that was not asked for, what I deliberately did not do, what needs the
  owner, and what I would do next.
- A "where the build is" section at the foot of `CLAUDE.md`, below the owner's
  brief, which is left exactly as he wrote it. It points at the four tracking
  files and lists what trips a new session up: the preview's HashRouter, the
  269 tests that skip without MySQL, the fixed Dubai offset, the source-reading
  checks, and the fact that the live site is not this branch.

**Changed**
- `SETUP_NEEDED.md` §8 (push) and §9 (GeoIP) rewritten against what the code
  reads, §11 replaced with what actually turns each integration on, and §0
  added at the top. `docs/DEPLOYMENT.md` now opens the deploy section by saying
  it has never run.
- `PROGRESS.md`: the last two open boxes closed rather than left hanging — the
  sidebar order (1.7b), which was waiting on four screens that now exist, and
  the board view (7.5), which the Pipeline screen already is.

**Verified**
- **The integration suites actually ran, for the first time in the build.**
  Every phase before this one reported "tests pass" meaning 2,051 passed and
  269 skipped for want of a database — the 269 that test the database. This
  machine has no MySQL and no Docker daemon, but it has apt:
  `mysql-server-8.0` is the same 8.0.46 the CI service container uses. **113
  files, 2,332 tests, nothing skipped, all passing.** The first full run found
  the setup race above within six minutes.
- Typecheck clean. 367 web tests pass. Production build clean. Every box in
  `PROGRESS.md` ticked.

## The polish pass

Every screen, on a laptop and on a phone, in light and in dark — 27 screens,
108 combinations — checked by a browser rather than by eye. A person looking
at a hundred screenshots misses things; a browser can be asked exactly the
questions that matter, and it found several I had not.

**The lead page could be dragged sideways on a phone.** Seven action buttons
make a row 795 pixels wide on a 390-pixel screen, and it was pushing the whole
page with it — content ended up off to the right with nothing to say it was
there. The buttons swipe now. Call and WhatsApp stay where your thumb already
is. The audit log had the same problem, caused by the timestamp.

**Unread notifications were rendering at 11 pixels, bold.** The word "unread"
was doing two jobs — the little number on a conversation in the inbox, and the
mark on an unread notification in the bell — and the badge's styling was
landing on the notifications. The ones that mattered most were the hardest to
read.

**Every internal note in the inbox sat twelve pixels too low**, with a grey
icon instead of a white one, for the same kind of reason: "note" was both the
small hint under a form field and the mark on a note in a conversation.

Both are fixed, and there is now a check that fails the build if it ever
happens again. It has caught this four times.

**Things too small for a thumb.** A 13-pixel button on a row. 13-pixel
checkboxes. The Pin and Delete under a note at 17 pixels. The 7D / 30D / 90D
switches at 25. None of them look any different now — what grew is the area
that responds to a tap, so the rows keep their proportions and you stop
missing.

**The pipeline had stopped being a board.** The word "board" was doing two
jobs too — the kanban with its stages side by side, and the leaderboard on the
Team Wall, which is a list going down. The list's styling won, and every stage
of the pipeline had been stacked on top of the next since the Team Wall was
built. It is a board again. The same check now catches two stylesheets giving
one name a different layout.

**And the board on a phone** had 276-pixel columns on a 390-pixel screen,
which left a dead strip down the side. The columns are nearly full width now,
with the next stage peeking to say "swipe".

**Words.** A list with one person in it said "1 contacts". A campaign said
"Appointments since" and stopped there. On a phone, Team activity showed
"Agent · Wi…" because the Sign out button had taken the row — the rows stack
now and you can read the whole thing.

**Smaller things.** "AED 3.5M–3.5M" is one figure, not a range. The sidebar
scrolls when sixteen items do not fit and fades at the edge so a half-cut row
reads as "there is more below" rather than as a mistake. The profile page was
headed "homes.me" instead of "My profile". The task due date now reads back
the time you chose in words — "Fri 31 Oct 2026 · 10:00" — the way every other
date field in the CRM already did, because a browser set to US English draws
its date control month-first and 10/11 means two different days to two people
in the same office. Folders in the offer library get their own row.

**And the preview had two holes in it.** The project library and the sales
offers both showed an error instead of a screen, because nothing stood in for
their data. Both work now, so every screen in the CRM can be shown without a
database behind it.

The whole check is kept in the repository — `npm run polish` — so it can be
run again after any change.

## The company is yours to change

**Settings → Company.** The registered name, what people call you, where you
are in English and Arabic, the TRN, the ORN, the trade licence and when it
expires, the address, the phone, the WhatsApp number, the email, the website
and the logo.

These used to be written into the code. Changing the company's name meant a
developer and a deploy, which is why the comment above them in the source said
they belonged in Settings beside the TRN. They appear at the bottom of every
WhatsApp template, in the signature of every follow-up email, and on every
offer and business card — so every field on the screen says where it shows up,
rather than just what it is called.

**Renaming tells you the truth about it.** Meta approves a WhatsApp template's
footer as part of the template, so changing the name here cannot change one
that is already approved. The screen says so before you save, and the CRM now
builds the templates from the company record, so when you re-submit them they
carry the new name by themselves.

**Worth fixing.** A TRN that is not fifteen digits, an ORN that is not the RERA
number, a licence that expires in three weeks, a name too long for the
sixty characters Meta allows in a footer, a missing logo. Listed beside the
fields rather than refusing the save — a half-filled record is a normal state
on day one.

**Automated messaging.** The quiet hours, how many automatic messages one
person may get in a day, and how long the follow-ups pause after an agent
writes to a client. These were fixed in the code too. They are wired into the
real guard, so changing them changes what the CRM actually does.

They can be tightened freely and only loosened a little: six messages a day is
the ceiling whatever you type, and the night cannot be made shorter than four
hours. A number typed into a box should not be able to switch a guard off.

**Every change is written to the audit log** — once per field, and once for the
record as a whole with the old value beside the new one, because "who changed
the company's name on the invoices" is exactly what an audit log is for. A
standing check scans the source and fails the build if anything ever writes to
the settings tables without going through the code that does the auditing.

## Find anything, do it without the mouse, and be told what to do next

**Press ⌘K — Ctrl K on Windows — anywhere.** Type four letters of a client's
name and you are on their lead page. Type a phone number the way you read it
off a screen, with spaces, a plus, a leading zero or none of those, and it
finds them anyway. Type a project and you get the project and every lead
asking about it. Type nothing and it offers the screens you use.

It will not guess. "slt" does not find Settings, because landing on a screen
you did not mean is worse than finding nothing: a word has to start with what
you typed.

**The keyboard.** `N` adds a lead, `/` jumps into the search box on whatever
screen you are on, `?` shows the whole list. `G` then a letter goes somewhere —
G then D for the Dashboard, G then L for your leads. On a lead, `C` calls,
`W` opens WhatsApp, `E` writes an email, `A` starts a note and `S` sets the
next step. Those single letters are dead the moment you are typing in a box,
so writing "we agreed on the corner unit" in a note does not ring the client
halfway through the sentence. Nothing but ⌘K is taken from the browser.

**The tour.** Five pointers at the things people ask about on their first
morning, with a spotlight on each one. Owners get a different five from
agents, starting with the queue of leads nobody has taken — which an agent
cannot see at all. It runs once by itself and lives in Settings after that, so
it can be taken again by anybody who wants it. Finishing it on a laptop
finishes it on the phone.

**Where this stands, at the top of every lead.** One line saying what to do —
"Send a WhatsApp, today" — with the reason next to it and a button that puts
it in your list. The reason matters: an agent who disagrees with "ring them
again" can see it is because three calls went unanswered and decide for
themselves.

Underneath it, what the notes add up to in three lines, and the thing not to
say — an objection, a promise made, a developer they fell out with. Eleven
notes written by two people over three weeks, read for you.

**What decides the next step.** Rules, not a model. The channel, the date and
whether to contact somebody at all are the three that cost money when they are
wrong, and they are decided the same way every time: an unanswered message
beats everything, an overdue promise beats a schedule, three unanswered calls
switch to WhatsApp, somebody who asked us to stop gets nothing suggested at
all. All of it works with Emir AI switched off.

**What the AI does instead.** It reads how somebody writes — "can you call me
now, I fly Sunday" and "ok thanks" are the same to a weights table and are not
the same lead — and gives a verdict: Hot, Good, Weak or Junk. It runs at 3am
on up to 120 leads, oldest verdict first. It can move a score by at most 20
points, a verdict it is unsure of moves nothing, and a lead with no working
number can never be made hot however keen it reads. A confident "junk" puts a
button on the screen; it never closes anything. Every verdict is kept rather
than overwritten, so "it said junk in March and hot in May" is a fact and not
a claim.

Any price, size, handover date or percentage the model produces that is not
written in the notes is thrown away before it reaches the screen — checked in
code, not asked for in the prompt.

**Also fixed.** On a 1000-pixel screen an owner's sidebar had sixteen items
and the last two sat underneath the footer. The navigation now scrolls inside
itself.

## The Team Wall

**The CRM posts to it itself.** A deal closes and the wall says so. Somebody
joins and it introduces them. On Monday morning it puts up who did the most
last week — naming what they actually did, "2 deals, 6 viewings", not a score.
That is what makes it worth opening on a quiet Tuesday; a wall with only what
people typed is empty by the second week.

**Points, and they are hard to game.** Nothing is earned for logging a call —
a person paid for activity logs activity that did not happen. Points come from
things a client had to be present for: actually reaching somebody, a viewing
that happened, a deal that closed. Everything pays once, everything repeatable
has a daily limit, and posting on the wall earns nothing at all.

**Five thank-yous a week**, one per colleague, so two people cannot sit and
trade them.

**A streak the weekend does not break.** Our week is Monday to Friday. A
streak that punishes somebody for not working Saturday is a streak that tells
them to work Saturday. It says so on screen, so nobody thinks they lost one.

**Deal values stay private** unless you deliberately turn them on for a post.
What a colleague earned is not everybody's business, and a wall that leaks it
is a wall people stop posting on.

**One thing I did not build**

The plan said birthday posts. The CRM does not hold anyone's date of birth,
and starting to collect one so a wall can post a greeting is not a trade worth
making. Work anniversaries are there instead — those come from the joining
date, which the system already has.

**Where it stands**

1,820 server tests and 234 web tests pass; 269 database tests run on the build
server.

## Agent profiles and a business card that works

**Every agent gets a page.** Their job title, BRN, a line about themselves, what
they sell, which languages they speak, and a cover to choose from. Click your
own name at the bottom of the sidebar to get there.

**The numbers on it cannot be typed.** Deals won, viewings booked and how fast
they answer new leads are all counted by the CRM. A profile where the figures
are typed in is a profile nobody believes.

**Ten badges, all earned.** First deal, ten deals, answering in under thirty
seconds, seven days running, a next step on every open lead, a hundred notes,
one year here. Nobody hands these out and nobody can withhold them — they are
facts about what somebody did. Four of them are reachable in a first month, so
a new agent's shelf is not empty on their second day. The level is a word —
"Solid", "Senior" — rather than a number.

**A business card at a link.** `/card/their-name`, with a QR code, three
buttons (call, WhatsApp, email) and a Save to contacts button that puts the
number straight into a client's phone. It is fourteen kilobytes, works with
JavaScript off, and loads on one bar of signal at a sales centre.

**It is off until the agent switches it on**, and a card that is off looks
exactly like a card that does not exist — so nobody can guess names to find out
who works here.

**Two things we made rather than borrowed**

The six cover images are drawn, not photographed. A stock photo of the Dubai
skyline is either licensed or stolen, and your own CRM should be neither.

The QR codes are generated by the CRM itself. The free QR services work by
being told the web address you want in the code — which for a business card
means handing a named person at a named company to somebody else's server,
every time the page is opened.

**Where it stands**

1,773 server tests and 233 web tests pass; 269 database tests run on the build
server. The QR codes are checked by decoding them back, which found a real
fault that would have stopped strict scanners reading them.

## A dashboard that tells you what to do

**For an agent**, the dashboard now opens with their name, their week, and up
to six cards saying exactly what to do next — call these two before they go
back to the pool, these seven follow-ups are overdue, these three hot leads
have never been rung. Each one is a button that goes straight to those leads.
When there is nothing owing it says so, by name, instead of showing an empty
grid.

**For an owner**, it opens with what actually happened yesterday: the problems
first, then the numbers, then one line of good news. It does not congratulate
anybody every morning, because an email that always opens "great work!" is one
that gets filtered — and then the morning something is wrong, that gets
filtered too.

**Team activity.** Who is signed in right now, what screen they are on, and
from what device and city. Plus a sign-in log that marks the ones worth a
look: a device nobody has seen before, a country nobody has signed in from, or
two countries too close together in time to have flown between — which is the
clearest sign a password is being used by somebody else. You can sign anyone
out of everything, with a reason that goes in the audit log.

**The audit log**, for you only. Every row is one line until you open it, and
then it shows who, when, from where, and exactly what changed — before on the
left, after on the right.

**A morning summary at 9am Dubai**, to you and the admins. Short, problems
first, and "yesterday" means the Dubai day, so an evening's work lands in the
right report rather than the next one.

**A bug that affected every screen**

The new-lead alert card sat exactly where the toolbar's right-hand button is —
so with an alert showing, that button could not be pressed. Anywhere. It now
sits below the toolbar.

**Where it stands**

1,674 server tests and 232 web tests pass; 269 database tests run on the build
server. The preview can now be opened as an agent (`?as=agent`) so you can see
what they see, not only the owner view.

## Email to clients, properly

**Write an email from the lead page.** Pick one of six templates, change any
word of it, and see exactly what the client will see before you send — the real
branded email, not a description of it. Fields like the client's first name and
the project they asked about fill themselves in, and if one is missing the
email reads "Hi there" rather than "Hi {{first_name}}", which is the thing that
tells a client they are a row in a database.

**Six templates written to be sent**, not placeholders: first reply, after a
call they did not answer, sending project details, confirming a viewing, after
a viewing, and checking in on a quiet lead. None of them quotes a price, a
handover date or a payment plan — those come from the project library and
belong in an offer, where they are kept up to date. None of them invents
"only 2 units left".

**Every email carries your name, your mobile and your BRN**, an unsubscribe
link, and the company's legal footer. Gmail and Outlook get the one-click
unsubscribe button, which is the difference between a client pressing that and
pressing "report spam" — the second one damages every email the company sends.

**WhatsApp openers.** Four messages, filled in with the right project, one tap
to open WhatsApp with it typed out. You still press send.

**Email campaigns.** One email to a saved list, sent slowly. Before it starts
it tells you how many people will get it, how many will be skipped and
exactly why, and how long it will take. It pauses itself if too many bounce.

**Nothing is sent until you switch it on.** Email sending is off by default, and
having a provider key in the settings does not turn it on. There is a test mode
that sends everything to one address of your choosing with the real recipient in
the subject line, so the whole thing can be tried without a client ever seeing
it.

**One bug caught before it shipped**

A query asked the database for a column that does not exist. It would have
signed every email with the company name instead of the agent's — silently,
for as long as nobody noticed. There is now a check that reads every database
query in the CRM against the real database shape and fails the build if one is
wrong.

**Where it stands**

1,554 server tests and 228 web tests pass; 269 database tests run on the build
server. Checked in light, dark and on a phone.

## Finding one batch again, and letting a small list ring

**Each upload gets a tag of its own.** Imported contacts already carried a
tag saying where they came from, but it was the same tag every time you ran
the same list. Now each upload also gets something like
`batch:expo-2026-30oct-a3f2`, shown on the import with a button that takes you
straight to exactly those leads. When a list turns out to be rubbish, you can
find it.

**A list can now ring, if it is small enough.** Imports have never started the
five-minute timer, for good reason — forty thousand old leads would set off
every agent's phone forty thousand times. But twenty names from a stand at
Cityscape really are new leads. There is now a switch for that, off by
default, and it stops working above 200 rows: above that it tells you why
instead of just being grey. Turning it on never sends a WhatsApp or an email.

**What was already there.** Four of the things on the list for this phase were
already built and working — the clever column matching that recognises
"Mobile No." and the Arabic headers, splitting a list evenly across chosen
agents, undo within 24 hours that skips any lead someone has already worked,
and the import history page. Those were checked rather than rebuilt.

**One thing that was quietly broken**

The import wizard did not work in the preview at all — pasting rows or
dropping a file did nothing, so anyone looking at the CRM through the preview
link would have found the import dead. That was only the demo copy, never the
live CRM, and it works now.

**Where it stands**

1,184 server tests and 225 web tests pass; 269 database tests run on the build
server. Checked in light, dark and on a phone.

## Notes that belong to somebody

An internal note used to land on the activity timeline with nobody's name on
it. You could not tell who wrote it, you could not fix a typo in it, and the
one line that actually mattered — the real budget, the objection — scrolled
out of sight under three months of "called, no answer".

**What changed**
- **Every note has an author, a type and a time.** Note, Call, Viewing,
  Budget, Objection, Next step. The type is one tap and it colours the row.
- **Pin the ones that matter.** A pinned note stays at the top of the lead for
  good, with a teal edge so it is obvious which ones the team agreed on.
- **Six quick phrases** — "Client wants 2 BR", "Call after 6pm", "Cash buyer"
  — because those get typed ten times a day. Enter saves, Shift+Enter is a new
  line, the way every chat box works.
- **Voice notes.** Press the microphone, talk, press Stop. There is a timer
  while it records so you know it started, and the note plays back on the lead
  with one tap. A recording on its own is a whole note; no typing needed.
- **Photos and PDFs** attach to a note the same way.
- **@name someone** and they get a notification with the note in it.
- **"Remind me"** on a note sets the lead's next step, so a note saying "call
  him Thursday" actually puts Thursday somewhere.
- **Delete gives you an Undo** rather than an "Are you sure?" — nothing is
  really deleted, and the Undo sits in the toast for seven seconds.

**The thing that was already there and nobody could see**

Every lead from a Meta form arrives with whatever the client typed into it —
"2 bedroom, sea view, handover 2027 or sooner, please call after 6pm". The CRM
has been storing that since the first lead and showing it on no screen. It now
sits at the top of the notes, in their words, marked as theirs.

**One bug, and it was live**

The lead page went blank the moment it finished loading — a mistake in the
last push, on the screen agents use most. It is fixed and pushed. There is now
a check that reads the code for the same mistake, and it uses the real broken
page as its test case, so the check is known to catch the actual thing.

**Where it stands**

1,165 server tests and 225 web tests pass; 269 database tests run on the build
server. The build is clean. Checked in light, dark and on a phone, and the
recorder was driven end to end in a real browser.

## The agent sees the lead land

The piece that makes the timer fair. The bounce was built last time: an agent
who does not touch a lead within five minutes loses it back to you. That only
works if the agent knows they were given one.

**What changed**
- **The new-lead alert now carries a real lead.** The card from the approved
  design — flame, project, the one line that matters, Open lead and Call — sits
  top-right on every screen and shows the lead the agent was just handed.
- **A countdown on it**, so the five minutes is a number they can see rather
  than something they find out about when the lead is taken away.
- **Both buttons accept the lead.** Opening it or ringing the client is
  accepting it; there is nothing else an agent could mean by pressing either,
  so there is no extra "Accept" step to forget.

**Why it is a card and not a notification**

A notification is gone once dismissed. This stays until the agent does
something, and it comes back on the next screen they open, because the lead is
still theirs and the clock is still running.

**Where it stands**

693 server tests and 107 web tests pass; the build is clean. Checked in light,
dark and on a phone.

Is this right, or do you want changes?

## Assign from the lead itself, and an email when one arrives

You described the flow you actually want: a lead arrives, you get an email,
you open the lead, and there is a button on it to give the lead to an agent.
You were right that I had put that button in the wrong place.

**What changed**
- **The owner row on a lead is now the hand-over control.** Open any lead,
  change who it belongs to, done. It was only on the Incoming screen before,
  which meant deciding who should have a lead and being able to act on that
  were two different places.
- **An email to the owners when a lead arrives** — name, project, budget,
  phone, score, where it went, and a link straight to it. An owner is in a
  meeting or in the car, not in the CRM, and email is what reaches them there.
  It can be switched off when the volume climbs; fifty leads is fifty emails.

**Who sees it**

Agents see who owns a lead and nothing more — handing leads around is a
manager's call. The server enforces that, not the screen.

**Where it stands**

693 server tests and 102 web tests pass; the build is clean.

Is this right, or do you want changes?

## Incoming, and a lead that comes back if nobody works it

From your masterplan, with one deliberate change.

**What the plan asked for:** every lead lands with the owner, who hands it out.

**What I built instead:** a lead is still assigned the instant it arrives and
the client still gets a WhatsApp inside thirty seconds — at 2am, on a Friday,
whether or not anyone is awake. On top of that sits the accountability you
were actually after: the agent has five minutes to accept it, then five more
to do something, and if they do neither it comes back to you.

Routing every lead through a person first would have meant one arriving at 2am
waits until morning. There is a switch in Settings to have it exactly as the
plan describes, if you decide I am wrong.

**What was built**
- **Incoming** — a new screen, first in the sidebar, with a live count. The
  leads nobody is working: nobody was on shift, nobody spoke the language, an
  agent let the clock run out, or a batch was imported to place by hand.
  Tick several and send them to one agent; each agent's open-lead count is on
  the button, so nobody gets buried without it being visible.
- **Accept** — the agent says a lead is theirs, which starts a second clock
  for actually doing something. Accepting and then sitting on it is the
  behaviour this exists to catch.
- **Bounce** — the clock runs out and the lead returns to Incoming tagged with
  who let it go, you get a push, and it counts against them. The contact's
  sticky owner comes back too, or the next lead from that person would land
  straight back on the same desk.
- **`lead_assignments`** — every hand-over, with how long the agent took.
  `opportunities` only ever holds the current owner, so without this the
  history vanishes the moment a lead moves. The agent speed figures the owners
  want all come from here.
- **Lead routing settings** (owner only): how long the clock runs, when to
  nudge, whether to assign automatically, whether a bounce comes to you.

**Decisions worth stating**

*Doing the work counts even without pressing Accept.* An agent who saw the
push, rang the client and booked a viewing has not failed anything by skipping
a button.

*Two clocks, two separate timers.* Accepting at minute one leaves the full
window to act. A single timer would have bounced someone who was well inside
their time.

*The bounce decision is a pure function with its own tests.* Getting it wrong
is silent and expensive in both directions — bounce too eagerly and you pull a
lead off an agent mid-call; too late and it goes cold while looking handled.
Neither shows up as an error.

**What is not done yet**

The rest of Phase 1: the Add Lead popup, My Leads replacing Contacts, the
notes panel, and the full-screen countdown card. This is the piece that pays
first.

**Where it stands**

692 server tests and 102 web tests pass; the build is clean; the screen is
checked on desktop and phone, light and dark, with no console errors. The 268
database tests still skip on a machine without MySQL — the bounce decision is
unit-tested here, the database path around it runs on yours.

Is this right, or do you want changes?

## Back on MySQL — the Neon move is shelved, not lost

You decided against Neon. Your MySQL database was working fine and Neon was an
addition rather than a fix, so this undoes the database work and leaves
everything else.

**Why it could not just sit there**

The ported code only spoke PostgreSQL. Left on this branch it would have
blocked the branding, the new domain and the lead notifications from being
deployed at all — your MySQL server could not have run it.

**What was undone**

The connection layer, the 68-table Postgres schema, the whole SQL dialect
(26 upserts, 16 `INSERT IGNORE`s, 112 `NOW(3)`s, the intervals, the locks), the
copy tool and the deploy-time copy. The CRM talks to MySQL again, exactly as it
did before.

**What was kept**

Everything that is not about the database: the homes.me logo and name, the app
icons that had been missing, the new domain, lead notifications, website leads,
sales offers.

**Where the Postgres work went**

Branch `claude/postgres-port`, pushed. Nothing is lost. If you ever want to
move — to Neon or to any other Postgres — the port is done, tested and waiting,
along with everything it found along the way: a schema that could not apply at
all, search that would have stopped finding people, two KPI cards that would
have read zero, and a path where a lead could have been lost rather than merged.

**Where it stands**

Typecheck clean, build clean, 670 tests and 102 web tests pass. The 268
database tests skip on a machine without MySQL, which is how it was before this
week — they run on yours.

Is this right, or do you want changes?

## homes.me branding, and the new address

The CRM is now homes.me, on `crm.homes.me`.

**What was built**
- The brand kit's own icons, unchanged: the app icon, the favicon (which
  already adapts to dark mode by itself) and the apple-touch icon. PNG copies
  are generated from them by `scripts/make-icons.mjs`, because Android's
  launcher will not take an SVG and iOS ignores an `apple-touch-icon` that is
  not a PNG — it puts a screenshot of the page on the home screen instead.
- `web/src/brand.tsx` — the name and the mark, drawn inline so the logo is
  there on first paint rather than popping in a moment late.
- `server/src/config/constants.ts` — `PRODUCT_NAME` and `COMPANY_NAME`.

**A bug this uncovered**

The manifest had been asking for `icon-192.png` and `icon-512.png` since the
phone-app work shipped, and **neither file existed**. Both 404'd, so the icon
on an agent's home screen was whatever the phone could guess — on the one
feature whose entire point is an icon they tap every morning.

**The company name was in six places that send to clients**

The WhatsApp welcome template, three follow-up emails and two template footers
each spelled it out. A rename would have reached some and not others, so a lead
could be welcomed by one company and followed up by another. It is one constant
now. The name itself you gave me: **Emigeo Homes Real Estate LLC**.

**Decisions worth stating**

*The teal stays.* You asked for logo and name only, so the only colour that
moved is the brand tile in the sidebar and on the sign-in card, which is now
the homes.me icon and brings its own orange. Buttons, stages, charts — all
untouched.

*Emir AI keeps its name*, as you asked. It is internal and never seen by a
client.

*The Arabic footer carries the legal name in Latin script.* It is registered
that way and is not mine to translate; the footer says where we are in Arabic,
which is what UAE brokerages normally do. If there is a registered Arabic name,
tell me and I will use it.

*The install instructions read the address off the page.* They used to spell
out the old domain, which is how a rebrand leaves agents installing the wrong
site.

**What this costs you**

The two WhatsApp template footers changed, and a footer is fixed text inside a
Meta-approved template. The 16 templates waiting on Meta will need
re-submitting with the new footer. Doing it now is the cheapest moment —
they have not been approved yet, so nothing in use is being thrown away.

**Where it stands**

957 server tests and 102 web tests pass, the build is clean, and the sign-in
screen and sidebar are screenshotted in both themes.

Is this right, or do you want changes?

## Lead notifications actually reach a phone

**They never had.** The server half was built in Phase 5 and has been sending
into the void ever since: nothing in the browser asked for permission or
registered a device, so `push_tokens` stayed empty and not one agent was ever
buzzed about a lead. The only trace was a debug line nobody was going to read.
That was my gap, and this closes it.

**What was built**
- `web/src/lib/push.ts` — permission, the device token, registering it, and an
  honest reading of this device's state.
- `web/public/sw.js` — receives the push, shows it, and handles the tap:
  focuses the CRM if it is already open rather than stacking a third tab, then
  goes to the lead. A notification carrying a phone number offers **Call**.
- `web/src/components/PhoneApp.tsx` in **Settings → You** — the device's state,
  a switch, and the install steps for whichever phone is looking at it.
- `GET /api/users/me/push-config`, and `FCM_WEB_*` / `FCM_VAPID_KEY`.
- `docs/NOTIFICATIONS.md`, including a table for when a phone is silent.

**Decisions worth stating**

*One service worker, not two.* Firebase's own worker would have raced ours to
display the same push, and the agent would get every lead twice. Ours handles
it and Firebase is handed our registration.

*Firebase loads only when someone turns notifications on* — about 100 KB, on
phones, often on mobile data, for a thing most screens never need. It is split
into its own chunks; the main bundle grew by roughly 12 KB.

*The panel is on the profile tab, not Health.* It was on Health first, which is
manager-only — hiding it from the agents who are the entire point of it.

*An iPhone in Safari is called out by name.* iOS gives a browser tab no
notifications at all; only an installed app gets them. Saying "notifications
are off" there would send an agent hunting iOS settings for a switch that does
not exist, so the panel says "add to your home screen first" instead.

*A partly filled set of keys counts as unconfigured.* Four of five would give
the browser a config it accepts and then fails on, with nothing on screen to
explain it.

**Verified**
- 5 integration tests, including that the **private key never reaches the
  browser** — anyone holding it could notify every agent in the brokerage.
- Driven on a simulated Android phone: with no keys the panel says "not set up
  yet" and shows the Chrome install steps; with keys it offers the switch and
  warns "Off — you will miss new leads". No console errors.

## Connect the website from inside the CRM

The shared secret could only be set in the hosting panel, which meant a trip to
hPanel, a restart, and the owner waiting on somebody else. It can be pasted
into **Settings → Health → Website connection** now: encrypted at rest with the
same key as every other secret, and live immediately, because saving clears the
cache the signature check reads.

The environment still wins when it is set, and the screen refuses to save over
it with a message saying where the value is actually coming from — a box that
appears to save but changes nothing is worse than no box.

**What the tests hold in place**
- An agent cannot set it. **Neither can a manager** — they can read whether the
  connection is up, which is operational, and not change it, which is not.
- Pasted secret, no restart, next signed lead answered `202` — the promise the
  screen makes, tested end to end through the real HTTP endpoint.
- A secret pasted **with a trailing newline** still works. A value copied out
  of a text file almost always brings one, and storing it as-is would fail
  every signature with nothing on screen to explain why.
- The value never comes back to the screen, and never reaches `audit_log` —
  only that it changed and who by.
- Removing it stops leads being accepted the same moment.

Also added `testing/http.ts`: signing in over HTTP in a test, so a route test
can prove the route checks something rather than trusting the service behind
it. It throws rather than returning an empty cookie, because a test that
silently continued unauthenticated would pass for the wrong reason.

**Verified in a browser**, start to finish: a clean CRM with no secret refuses
a lead with `503`; the owner pastes the secret on the screen and presses Save;
the panel turns to `202 — accepted`; a signed lead is accepted and appears with
its reference, project and the site's own temperature.

## Website connection panel — is it actually wired up?

**Settings → Health → Website connection.** It answers, in words, the question
the owner cannot otherwise ask: whether the shared secret is set and where it
came from, **what a correctly signed lead would get right now** (`202` or
`503`), where stage changes report back to, how many leads have arrived and
when, the last five by name and reference, and the last failure with its
reason.

It exists because the owner has no terminal and cannot read an HTTP code, and
because this session cannot reach the live CRM to check on their behalf — the
sandbox's network policy denies the host. A screen they can open beats a check
only I can run.

**It never carries the secret.** Not the value, not a hint, not a length — only
whether one exists. A panel helpfully showing the last four characters is a
panel that leaks the key to anyone who can open a manager's laptop, and there
is a test asserting the serialised response contains neither the value nor its
last four characters.

Also recorded in `docs/PROPERTY-INVESTMENT.md`: both settings belong in the
**Hostinger environment panel**, not in the CRM — there is no screen for them,
and values there survive a deploy, which is exactly how the Gemini key kept
disappearing.

**Verified**
- 5 integration tests: 503 before, 202 after, the secret never serialised,
  leads counted, the last failure surfaced.
- Driven in a real browser end to end: start with no secret → the endpoint
  answers 503; set one and restart → a signed lead is accepted `202`, and the
  panel shows it with its reference, project and the site's temperature.
- That test lead matched a demo contact on phone number and attached to the
  existing person rather than creating a second one — identity resolution
  doing its job on a real website lead.

## Leads from property-investment.ae — the inbound half

`POST /api/webhooks/property-investment` (also on `/webhooks/...`), signed with
HMAC-SHA256 over the raw body, taking `{ event, sent_at, lead }` for
`lead.created` and `lead.updated`.

**There is no second leads table, and that was the main decision.** The brief
asked for `leads`, `lead_activities`, `lead_tasks` and `lead_sources`. This CRM
already has all four under other names — `contacts` + `opportunities`,
`activities`, `tasks`, and the source fields behind the Source Quality report —
and every rule that stops a lead being lost or duplicated hangs off them:
identity resolution, sticky ownership, the 30-day re-inquiry window, the SLA.
A parallel table would mean a lead answered in one place still looked untouched
in the other, which is the one thing this system exists to prevent.

So a website lead becomes an ordinary contact and opportunity, and the new
`website_leads` table holds only what the site knows and the CRM had nowhere to
put: the matchmaker answers, the projects the buyer browsed before enquiring,
the site's own temperature, score reasons and summary, which CTA they pressed,
and the whole event as received. Kept whole rather than shredded into columns,
because the site will add fields faster than the schema can follow and a field
nobody parsed is still worth showing to the person about to make the call.

**Consent is the thing to watch.** The agreed payload has no consent field.
Treating its absence as permission would break UAE PDPL and risk the
brokerage's WhatsApp number, so absence means *no*: the lead is accepted and
stored, no automatic WhatsApp goes out, and the card says "consent missing".
The schema accepts `consent` and `consent_text` already, so the site can start
sending them without another release here. Until it does, the 30-second reply —
the main reason for connecting the sites at all — stays off.

**Smaller decisions.** The source stays `website` rather than a new one, so the
quality report, the CAPI mapping and every workflow keep working; which site it
came from is on the `website_leads` row. `fbclid` is assembled into the `fbc`
form Meta's Conversions API matches on, stamped with the lead's creation time
rather than the moment the webhook happened to arrive. The site's `created_at`
is stored but never used as the lead's: a site clock running fast would
backdate leads and flatter speed-to-lead, which is the number the team is
judged on. The site's `status` never touches the pipeline stage.

**Verified**
- 15 integration tests. Disabling the signature check fails three of them.
- Proven: unsigned rejected, wrong secret rejected, a body altered after
  signing rejected, `503` when unconfigured, `400` with the reason when
  malformed, one contact and one opportunity from a valid event, the site's
  knowledge stored and readable, an activity written, a replay answered `202`
  with `duplicate: true` and creating nothing, `lead.updated` landing on the
  same row, consent absent meaning no, consent present recorded with its
  wording, and a backdated `created_at` refused.
- Found while re-reading the diff: mounting the router on the `/api` alias had
  left that path outside the rate limit the `/webhooks` path has — an
  unauthenticated endpoint with no ceiling. Fixed, with a test that floods it.

**Next**: the outbound half — telling the site when a stage changes.

## Sales offers, part 1 — the library

The Drive the offers live in, built from the design: folders, grid and list views, the filter
chips (All · Starred · Opened by client · Drafts · Trash), search, and the ⋯ row menu on every
card. The builder, the client page and the tracking follow in parts 2 to 4.

**Added**
- `offer_folders`, `offers`, `offer_units`, `offer_views`, `offer_events` (migration 0011).
- `services/offers.ts` and `/api/offers` — list, create, rename, move, star, duplicate, trash,
  restore, delete for good, plus folders.
- `pages/Offers.tsx`, `components/OfferMenu.tsx`, the ported CSS, and the nav entry.

**Three decisions worth writing down**

*Whose offer it is decides who may see it.* `agent_user_id` is the only column the fence reads,
and the fence is built from the signed-in session in SQL — never from anything in the request. An
agent naming another agent's offer by id is told it does not exist, not that it is someone else's:
confirming that a client is being worked is itself a leak. Fifteen integration tests hold this,
and removing the fence fails five of them.

*The card's state is derived, not stored.* "Opened" and "Reading now" are read from `offer_views`
every time, so they cannot drift out of step with reality the way a counter updated by a webhook
eventually does. "Reading now" means a heartbeat within 90 seconds.

*The link is the secret.* `/offer/{slug}` has no login in front of it and carries a named client
and a price list, so the slug is a readable stem plus 128 bits of randomness rather than the
design's four characters. The "ask for the client's phone number" switch is built from day one,
and off by default.

`offer_units` stores the unit's figures rather than pointing at `units`: an offer is a quotation
and must keep showing the price the client was actually shown, even after the developer sends a
new price list. `unit_id` and `price_version_id` stay, so a price change can flag the open offers
it has stranded.

`offer_terms` and `offer_incentives` from the specification are deliberately not in this
migration. They belong to the developer sheet in part 3, and a table guessed at now is a table
rewritten later.

**Two bugs found on the way, both older than this work**
- The workflow integration tests asserted that an automated follow-up is *sent*, while the guards
  correctly defer everything between 22:00 and 08:00 Asia/Dubai — so the suite went red every
  night. Quiet hours are now answered `false` for that file alone; the rule itself keeps its own
  tests against pinned dates in `lib/time.test.ts`. The clock is deliberately **not** faked: the
  database's `NOW()` would keep telling the truth, and the gap between the two breaks the
  24-hour-window arithmetic that compares them.
- `gemini-files.test.ts` attached its rejection expectation after advancing fake timers, which
  left an unhandled rejection that Vitest reported against whichever file was running.

**Verified**
- 906 server tests and 102 web tests green; removing the offers fence fails five.
- 19 browser steps through real Chromium, including a new sales-offers step in `e2e/ui.mjs`:
  create, rename, star, list view, trash, restore, and the phone layout. An agent's trash menu
  offers Restore and no Delete forever.
- Arabic mirrors correctly, kebab and all. Folder counts carry `dir="auto"` — "0 offers" was
  rendering as "offers 0" inside an RTL page.

**Known, not fixed here**
- `web/src/pages/Projects.tsx` is no longer routed anywhere; `/projects` serves the library. The
  smoke test was still asserting against it.
- The offers screen's own words are English inside the Arabic layout, the same as the rest of the
  CRM's page content.

## Ask Emir AI — the button on every screen

Ported from the design: the pill bottom-right with the orb, the glass panel that rises out of it,
the suggestion chips, the message bubbles and the arrow-up send.

**It answers from the CRM's own data.** Seven read-only tools — search leads, open one, the
pipeline, where leads come from, how the team is doing, a conversation, and the projects — which
the model chooses between. It has no other way to reach the database.

**The part that matters is who it answers for.** Every tool is fenced to what the person asking is
allowed to see, and **the fence comes from the session, not from the model's arguments**. That is
the whole design: an agent asking "and also show me Sara's leads" gets their own, whatever they
type, because the `WHERE owner_user_id IN (…)` is not something the model supplies. Eight
integration tests hold that line — by name, by id, and through a conversation, plus the pipeline,
source and team numbers, which are fenced the same way.

Projects are the exception, deliberately: a price list is not private, and every agent needs it.

**What it is told not to do**, and why:
- Never state a price, handover or payment plan that did not come from `get_projects`. A number an
  agent repeats to a buyer is the brokerage's word, and a model asked about a well-known tower will
  otherwise recall one.
- Never promise a return or a yield. Regulated here, and the brokerage carries it.
- Say "I could not find that" rather than guess. A confident wrong answer costs a deal.
- When it names a lead it marks them, so the answer is one tap from the person it is about.

Every answer shows **what it looked at** — "Looked at: your leads, the pipeline" — so a number can
be traced to where it came from. Threads are stored per person; an agent's questions are not their
manager's reading material. Tool round-trips are capped at four, so a model in a loop cannot spend
the month's budget on one question.

891 server tests (8 new on the permission fence), 102 web tests.

## 400 MB, as asked — and the CRM stays up while it happens

The owner asked for the document limit to be 400 MB. Changing the number was one line; making it
safe was the work.

**Every byte was being buffered in memory.** At 100 MB that was careless; at 400 MB it is a CRM
that dies when somebody uploads a brochure. One request would have held 400 MB of a process the
whole team shares — and that process is the pipeline, the inbox and the WhatsApp replies too, so a
single large upload would have taken the lot down. Two at once, certainly.

**So the file never lands in memory.**
- The request is **streamed straight to a temporary file** and counted as it arrives, so a file
  over the limit is refused part-way through rather than accepted and then measured.
- It is **streamed from disk to Google**, not loaded and posted.
- The PDF's photographs are found by reading the file in **overlapping windows**, so a 400 MB
  brochure is scanned in 24 MB at a time. The windows overlap by half, because an image straddling
  a boundary would otherwise be seen twice in halves and copied from neither.
- Only a file small enough to go inline anyway (under 8 MB) is ever loaded whole, and
  `readWholeDocument` refuses outright if asked to load more than the caller promised.
- The scratch copy is deleted in a `finally`, and an hourly sweep clears anything left by a
  process that died mid-read — at 400 MB each, those fill a disk quickly.

**Measured, not assumed.** A 380 MB upload through the running server: memory went from 125 MB to
**127 MB**, the whole request took four seconds, and no scratch file was left behind.

883 server tests (9 new for the store), 102 web tests.

## A brochure is allowed to be a brochure

*"That file is larger than 14 MB… send the price list rather than the full brochure."*

That limit was mine, not Google's, and it was the wrong answer. A `generateContent` request
carrying a file **inline** is capped at 20 MB for the whole encoded request — but Google's **Files
API** takes 2 GB, and that is what large documents are meant to go through. I had written the
inline ceiling into the product and handed it to the owner as a rule about their own brochures.

**Fixed.** A file under 8 MB still rides along in the request, which is one round trip instead of
three. Anything larger is uploaded to the Files API and referenced by URI. The CRM now reads a
brochure up to **100 MB**, and past that says what it actually means: that is a print-resolution
master, ask the developer for the web version.

The uploaded copy is **deleted from Google as soon as the answer comes back**, rather than left to
expire on its own in two days — a developer's confidential price list should not sit on someone
else's disk for longer than the job takes. That tidy-up is best effort and can never lose an
extraction that succeeded.

A PDF is processed by Google before it can be read, so the upload waits for it to become readable,
and says plainly when a file comes back as unreadable — usually damaged, or password-protected.

10 tests over the upload: the two-step protocol, the declared length, waiting through processing,
a failed file, a refused start, a start that named no address, and a bytes upload that failed.
Verified against the running server: a 25 MB brochure now gets past the size check, and 110 MB is
refused with a sentence that is about the file rather than about my limit.

874 server tests, 102 web tests.

## Emir AI takes the photographs out of the brochure too

Dropping a 40-page brochure filled in the name, the prices and the payment plan — and left every
render inside the PDF. The owner still had a project card with no photograph on it.

**The pictures now come out with the words.** A JPEG inside a PDF is stored with no transformation
at all: `/Filter /DCTDecode` means the bytes between `stream` and `endstream` *are* a complete JPEG
file. Finding those and copying them out is the whole of it — **no new dependency**, which is the
owner's call to make and was not needed here. They arrive in the wizard as ordinary photos:
previewed, removable, uploaded with the project, first one the cover.

What it deliberately does not do is decode FlateDecode, JPX or CCITT images, which need real
reconstruction, or a logo drawn as vector artwork. Neither is worth a dependency for a brochure.
Repeated images (a logo on every page), banners, rules and icons are filtered out by shape and by
fingerprint.

## The uploaded cover now actually appears

The project card read only `image_url` — the box you paste a link into. A cover *uploaded* through
the new photo drop zone was stored, marked as the cover, shown on the project page, and then
ignored by the card, which fell back to a plain gradient. It looked exactly like the upload had
done nothing. The card now takes the uploaded cover when no link was typed.

## "Write with Emir AI" on the description

The spec has had it since the beginning and it was never built: the Description step was a plain
box. There is now a **Write with Emir AI** button and the one-tap rewrites — Shorter, More luxury,
For an investor, For a family.

It is given the facts already on the form **and nothing else**, because a description is the one
place a model will happily invent a beach, a school and a metro stop. It is also told outright
never to state or imply a return, a yield or a rental figure — that is regulated in the UAE and the
brokerage carries the liability. Too few facts and it refuses rather than filling the gap itself.

## Also

- The Photos and Documents panels sat flush against each other; they now have the gap the rest of
  the app has.
- The PDF scanner was including the newline before `endstream` in the extracted image. It now uses
  the stream's declared `/Length`, and trims the separator when there isn't one.

865 server tests (12 new for the PDF scanner), 102 web tests. Verified on a running server: the
card renders its uploaded cover, and the two panels have room between them.

## Why the Gemini key kept disconnecting — and the photos that were going with it

Every deploy, Emir AI was disconnected again. The cause was one word in a default path.

The encryption key that reads the stored API keys lived at `./var/emir-crm.key` — **relative to
the application folder**. Hostinger's own git deployment replaces that folder, so every deploy:
the key file was gone, the CRM generated a fresh one, the stored Gemini key could no longer be
decrypted, and the screen said "not connected" to someone who had connected it the week before.
The SSH deployment in `deploy/` handles this with a shared directory and an `ENCRYPTION_KEY` in
the environment; the owner deploys by hand from the hosting panel, so none of that applied.

**`UPLOAD_DIR` had the same default**, which is worse: it means every task attachment, every
project photograph and every developer document uploaded through the feature added yesterday would
have been deleted on the next deploy, silently.

**Fixed**
- Both now default to `~/.emir-crm/` — the home directory of the user the app runs as, which a
  deploy does not touch. `EMIR_STATE_DIR` overrides it, and `KEY_FILE`/`UPLOAD_DIR` still override
  individually, so a deployment already pointing them at a shared directory is unaffected.
- **Existing installs are rescued on boot.** Anything still under `./var` is moved before anything
  reads it, so the upgrade itself keeps the key — and with it the stored API keys. It only ever
  moves into an empty or absent destination: guessing which of two copies is current is how data
  gets lost.
- The startup log names the state directory and says plainly that it has to survive a deploy.

**And the screen now explains itself.** A key that is stored but undecryptable is not the same as
no key, and saying "not connected" to someone who connected it explains nothing. Settings → Emir AI
now says: *your key is still saved, but the CRM can no longer read it* — with the reason, and the
note that it should not happen again.

**Caught while testing.** The legacy paths were resolved when the module loaded rather than when
asked, so they pointed at whatever the working directory happened to be at import. A test proved it
by moving a real key file out of the repository. Resolved on demand now.

**Verified** on a running server: planted a key in the old place, booted, watched it move; then
deleted the application folder's `var` exactly as a deploy would and booted again — same key, same
photographs, nothing regenerated. 853 server tests (6 new), 102 web tests.

## "Paste a link" now actually reads the page

The owner pasted a real project page and nothing came back. The reason was plain once looked at:
the link was handed to Gemini as a sentence — *"read the developer project page at this address"* —
and **Gemini has no browser**. Told to return nulls rather than guess, it correctly returned nulls,
and the wizard filled in nothing and said nothing about why.

**The page is now fetched here** and handed over as text. A page with almost no text in it (a site
that needs a browser to render) says so and points at the PDF instead, rather than failing silently.

**Pictures come with it.** The page's own `og:image` and its `<img>` tags — including the
`data-src` a lazy-loaded page hides the real address in — are collected, made absolute, and offered
in the Media step as cover candidates. Logos, share icons, spacers and SVGs are filtered out. The
first is pre-selected but nothing is taken: a page's biggest image is as often a banner as a
building.

**Fetching a URL on request is a capability worth being careful with.** It lets a caller make the
server reach things they cannot — its own loopback, the private network around it, the cloud
metadata endpoint at 169.254.169.254 that hands out credentials to anything that can make one HTTP
request. So: http and https only; every address the hostname resolves to is checked, not just the
first; redirects are followed **by hand** so each hop is checked again (a public address that
redirects to a private one is the obvious way past a check that only runs once); a 12-second
timeout and a 3 MB cap. 14 tests cover the refusals, including IPv4 addresses wearing an IPv6 hat.

## Emir AI names a developer; now the CRM files the project under them

Reading "ALDAR" off a brochure put the name in a text box and left `developer_id` null — so the
project never appeared under Aldar on the Developers screen, and an offer built from it had no ORN,
no escrow bank and nobody to ring.

- **The server links it.** A typed name that matches a developer already held is linked to it,
  case- and punctuation-insensitive, so the brochure's "ALDAR" finds the record's "Aldar Properties
  PJSC". An ambiguous name is left unlinked rather than filed under the wrong company, and a name
  nobody holds **never creates a developer** — inventing a company record from a line in a PDF is
  exactly the guess this CRM does not make.
- **The wizard shows it.** A match is displayed while the user is looking at it rather than applied
  quietly on save. No match gets a button — *"Add ALDAR"* — which creates the record and uses the
  Emir AI lookup to fill the ORN, TRN, head office and escrow bank, so it is one press rather than
  a form.

## Uploads first, links second

The Media step put two URL boxes above the drop zones, which read as the main way to do it. They
are now behind a *"Or paste a link instead of uploading"* fold, and **a brochure uploaded there
becomes what the WhatsApp BROCHURE reply sends** — previously uploading one and expecting WhatsApp
to use it would have quietly done nothing.

847 server tests, 102 web tests. The page fetcher was exercised against a local server: loopback
refused, a redirect toward the metadata address refused at the hop, and a real page parsed down to
its title, its price and its photographs.

## Real photo and document upload

The Media step of the Add-project wizard offered two boxes to paste a URL into, with a note saying
uploading "comes next". For an agent standing in a developer's sales centre with the price list in
front of them, a URL box is not a feature.

**Built**
- A **drop zone** on the wizard's Media step and on a new **Photos & documents** tab on the project
  page. It takes a drag, and it opens the picker on a tap — on a phone there is nothing to drag,
  and the phone is where the photographs are.
- **Photos** show as thumbnails as soon as they are picked, straight from the browser's own copy,
  so nothing is uploaded to preview it. The first becomes the **cover**; any other can be made the
  cover later, and deleting the cover hands it to another rather than leaving a project with
  pictures and no cover.
- **Documents** carry their kind — developer sales offer, brochure, price list, floor plans, RERA
  certificate, SPA template — guessed from the file name and correctable in a dropdown beside each
  row. A developer sales offer uploaded here is what a client offer will attach instead of a
  generated sheet.
- In the wizard, files are held in the browser until the project is saved, so abandoning a draft
  leaves nothing on the server. They then upload **one at a time**: forty photos in one request is
  one failure that loses all forty, and this way the ones that arrived stay.

**The two rules from the task attachments, kept**
- **An allow-list, not a block-list.** SVG is refused although it is an image: an SVG is a document
  that can carry script, and serving one from the CRM's own origin would run that script with the
  session cookie in scope. HTML likewise.
- **The file on disk is named after its row id**, never after anything the uploader typed, and
  every read or delete checks the resolved path is inside the upload directory first. A filename is
  a path, and a path is a way out of the directory.

Files are served back through the API rather than from a public folder, so the session cookie is
what decides who sees a developer's price list. Every add and removal is audited.

Also ported the design's `.drop` styling, which had never made it across — the zone was rendering
as a plain grey box with its two lines of text run together.

**Verified** against a running server: uploaded, set and moved the cover, deleted the cover and
watched another take it, served a PDF back under an Arabic filename, had an SVG refused, and
confirmed a signed-out request gets 401. 828 server tests (9 new), 102 web tests.

**Still to come on the project page**: floor plans, amenities, location, developer and visibility
tabs.

## Test my connection — ending the loop

Four rounds: the owner pressed a button, got a different Google error, sent it to me, I read it and
fixed something real. Every error was genuine and every fix was right. **The loop itself was the
failure.** The person who could see the problem had no way to see the cause, and the person who
could read the cause could not press the button — this sandbox cannot reach
`generativelanguage.googleapis.com` at all.

**Settings → Emir AI now has a "Test my connection" button.** It asks each of the five best models
the same two-word question and reports, one line each, which answered and — in plain words — why
the others did not. A working model can be chosen on the spot. The whole check costs a fraction of
a cent and is rate-limited.

When nothing answers it says what that almost always means: a Google project with no billing card
gets few models, a small allowance, and is first to be turned away when Google is busy. That
single sentence is what four rounds of errors were circling.

**Why this rather than another fix to the caller.** The caller is now about as robust as it can be
— it reads the catalogue, skips models that cannot answer with text, falls through models Google
refuses, and waits out a busy one. What it could not do is tell the owner what is true about their
own Google account. Now the CRM does, and nobody has to relay an error message to find out.

819 server tests, 102 web tests. Verified in a browser against the owner's real situation — one
model working, one busy, one withdrawn — with the working one selected automatically.

## A busy model is not a broken one

Next message from Google:

> *This model is currently experiencing high demand. Spikes in demand are usually temporary.
> Please try again later.*

Nothing was wrong with the key, the file or the request — Google's servers were oversubscribed
that minute. But the CRM treated every 5xx as "Google had a problem, try again later" and handed
the owner an error whose only answer was to press the button again themselves.

**Now the CRM does that itself.** A busy model is about *that model at that moment*, so:
1. it tries the next model straight away — a different one is usually free;
2. if they are all busy, it waits 1.5 seconds and asks again, then 4 seconds;
3. only then does it report, and it says it already tried: *"Google's models are busy right now.
   Emir AI tried the others and waited, and they were all busy. Give it a minute and press it
   again."*

A busy model never ran, so it is never billed, and the waiting happens behind the reading panel
that is already on screen.

**Told apart carefully.** A quota 429 is about the key and will not clear in a second, so it is
not mistaken for a spike and is reported at once. A malformed request, a bad key and a genuine
500 all still stop immediately rather than spending round trips to hear the same thing three
times.

**Verified** with 15 tests over the caller — one model busy, every model busy then recovering,
every model busy throughout, and a quota error that must not be retried — plus the wording. 819
server tests, 102 web tests.

## Google's catalogue is an offer, not a guarantee

The error carried Google's own words this time, and they were decisive:

> *This model models/gemini-2.5-pro is no longer available to new users. Please update your code to
> use models/gemini-3.1-pro-preview.*

So **asking Google for the model list is not enough**. The key was *offered* `gemini-2.5-pro` by
the catalogue and then refused it on use. A catalogue entry is an offer; the only way to know a
model works is to call it.

**The CRM now falls through.** `call-gemini.ts` tries the ranked models in order and moves to the
next one whenever Google's refusal is about the *model* rather than the request — "no longer
available", "not found for API version", "does not have access". A refused call costs no tokens,
so the retries are free, and only a call that actually ran is billed. A genuine bad request
(a malformed body, a bad key, a rate limit) stops at the first model and reports the reason,
rather than spending three round trips to be told the same thing three times.

**And the preference list has stopped being a list.** It knew about 2.0 and 2.5 while Google had
already moved to 3.x, so the search fell through to "whatever came first" — which was the Pro
model the key could not call. The tier and the generation are now read out of the name, so
`gemini-9.9-flash-lite` sorts correctly without this file having heard of it. Cheapest tier
first, newest generation within it, a stable release ahead of a preview.

**Two spend bugs found while in there**, both of which mattered given the owner asked for the
cost to stay small:
- **The monthly cap was only counting one feature in six.** Lead scoring, field extraction,
  contact summaries, import mapping and the connection test all called the AI without recording
  anything, so the "$5 a month" limit never saw most of the spend. Every completion now names
  itself, and usage is recorded in one place — inside the provider — instead of at one call site
  out of six.
- **The cap was not being *enforced* outside the extractors either.** It is now checked inside
  both providers, so a feature over budget degrades quietly, which is what every caller of that
  interface already expects.

The catalogue is cached for ten minutes per key, so a completion costs one round trip rather
than two.

**Verified**: 10 new tests drive `callGemini` against a stubbed Google, including the owner's
exact refusal text and the cases that must *not* retry; 41 over ranking, name parsing and
refusal classification. Smoke-tested on a running server — clean boot, `/api/ai/models` answers,
the file route still guards. 811 server tests, 102 web tests.

## The 400 — an image generator was being asked to read a brochure

The 404 was gone, and a 400 took its place: *"Google rejected the request as malformed. If this
keeps happening, tell me what you were doing."* That message was me guessing again, and it told
the owner nothing.

**The cause, and it was mine.** Google's catalogue lists image-generation, speech and live-audio
models beside the ordinary ones, and every one of them reports `generateContent`, so my filter let
them through. Worse, the names overlap: **`gemini-2.5-flash-image` starts with
`gemini-2.5-flash`**, so the prefix search that steps up from Flash-Lite to read a PDF could
settle on an image generator. Asking an image generator for JSON is a 400.

**Fixed**
- Models that cannot answer with text — `-image`, `-tts`, `-audio`, `-live`, `embedding`,
  `imagen`, `veo` — are filtered out of the catalogue, out of the default, out of the step-up and
  out of the Settings dropdown. Excluded by suffix rather than by an allow-list, so a new text
  model appears on its own.
- A saved model that turns out to be one of them is replaced, the same way a stale name is.

**And the CRM now repeats Google's own sentence.** A Gemini error body is
`{"error":{"message":…}}` — it does not echo the request, so reading it cannot leak the document.
Only the message is taken, capped at 400 characters, and appended to the explanation. Two rounds
of me guessing at a cause is two too many: whatever Google objects to next, the screen will say
so in Google's words.

**A second bug, found while in there.** Google's inline limit is 20 MB for the **encoded**
request, and base64 inflates a file by a third — so the CRM's 20 MB cap let through a brochure
that arrived at Google as 27 MB and came back 400 with nothing useful said. The cap is now
14 MB of file, which encodes to a little under 19 MB, and both the route and the extractor read
it from one constant.

**Verified**: 31 tests over model choice, the non-text exclusion, the size arithmetic and the
message reader — including the exact path that produced this 400 (stepping up from Flash-Lite
with an image model first in the catalogue). End to end against the running server, a 15 MB file
now returns a sentence the owner can act on instead of a round trip to Google.
791 server tests, 102 web tests.

**Still not verified against Google itself** — this sandbox's proxy blocks
`generativelanguage.googleapis.com`. If a third error appears, it will now carry Google's own
words; send me those and I will know exactly what it is.

## The 404 — Emir AI now asks Google which models it has

The owner dropped a developer file and got *"Emir AI could not read that (404). Check the key has
billing enabled."* Both halves of that were my fault. A 404 from Gemini means the **model name
does not exist for that key**; it has nothing to do with billing, so the message sent them to the
billing page for a problem they could not find there.

The cause: two model names — `gemini-2.0-flash-lite` and `gemini-2.0-flash` — were written into
the code in five places, and their key had neither. Google retires and renames models on its own
schedule, so **any model name compiled into this codebase is a guess with an expiry date on it.**

**So the CRM asks instead**
- New `server/src/ai/models.ts` — the one place the Gemini API version and model preferences live,
  per the hard rule this had been breaking.
- `GET /api/ai/models` reads what the key can actually use, straight from Google.
- Settings → Emir AI now shows **that** list, with a **Refresh the list from Google** button.
- If Google cannot be asked, the screen says so rather than reporting "0 models" as a fact.

**And it heals itself**
`configured ?? default` was not enough: a *saved* stale name beats a default every time, so the
404 would have repeated on every attempt until someone opened Settings. A configured model Google
does not report is treated as stale, not as a preference — the call falls back to one the key has
and goes through. There is a test named after exactly this case.

**Honest errors, by status**
404 names the model and points at Settings. 401/403 blames the key and says to check the
Generative Language API and billing. 429 says to wait. 5xx blames Google.

**Two more bugs found while in there**
- **Stepping up to read a PDF could pick a model the key lacks.** Flash-Lite cannot read a
  document, so a file steps up to the full model — but the step-up was not checked against the
  key's catalogue, which would have produced the same 404 from the other direction. It now steps
  up only to something the key reports, falling back to Pro if that is all there is: a document
  the CRM cannot read is worth nothing, and the monthly cap is what bounds the spend.
- **The price table matched model names exactly**, so every dated release
  (`gemini-2.5-flash-lite-preview-09-2025`) and the whole 2.5 family fell through to the
  unknown-model rate. Worse, that rate was *below* what Pro actually costs, so a Pro-class call
  would have been under-billed roughly twelve-fold and the cap could have been sailed past.
  Pricing now matches by family, longest prefix first, and an unknown model is priced at the
  dearest rate known.
- **OpenAI ignored the model chosen in Settings** — the provider stored it and then read the
  environment variable anyway. Fixed; `model` is now on the provider interface, so usage records
  what the call actually ran on.

**Verified** in a browser against a stubbed catalogue that deliberately does *not* contain the old
hard-coded names — the dropdown listed the three real models, the stale saved name was replaced
with the cheapest available, and the bad-key path showed the key error rather than a silent empty
list. Could not test against Google directly: this sandbox's proxy blocks
`generativelanguage.googleapis.com`, which is why the fix is built to not depend on my guesses.

780 server tests (20 for model choice and messages, 5 for family pricing), 102 web tests.

**For the owner**: after deploying, open Settings → Emir AI and check the Model box — it should
now list real models. If it still says the list could not be read, the error under it names what
Google said.

## Developers — who we sell for, and who to ring

The Add-project screen had an empty Developer dropdown, because there was no way in the CRM to add
a developer. The server side had been there all along — seven endpoints, nothing to open them with.

**Built**
- A **Projects | Developers** switch on the library toolbar, as the design draws it.
- A grid of **developer cards**: logo, name, head office, ORN, project and contact counts, and the
  commission rate on the right. Plus an **Add developer** card at the end.
- A **drawer** for each: legal name, short name, ORN, TRN, head office, escrow bank, website, our
  commission, payment terms, track record — and **their sales contacts** underneath, each with
  call, WhatsApp and email buttons that actually dial, open WhatsApp and open mail.
- **Add developer starts with Emir AI**: type `emaar.com`, press the sparkle, and it fills the
  legal name, ORN, TRN, head office, escrow bank and track record, each with a confidence chip.
  It is told to leave a field null rather than guess — an invented ORN goes onto an offer sheet a
  buyer reads.

**Who sees what**
Commission and payment terms are stripped by the server for an agent's role, so the block simply
is not there for them. The contacts stay — an agent needs the bookings desk to hold a unit. The
note under them says it plainly: these numbers never appear in a client offer.

**Caught before it shipped**
The drawer sends every field it holds, and `draftFrom` was reading the track record as an empty
string. Opening any developer and pressing Save, changing nothing, would have erased it. Fixed,
and pinned down by a round-trip test that loads a stored developer, saves it back unchanged and
asserts nothing is lost — proved by reverting the fix and watching the test fail.

Also: a commission stored as `4.00` now reads `4`, the way a person writes it.

**Verified** in a browser: seeded three developers through the real API, opened one, added a
fourth with the lookup stubbed, and confirmed over the API that editing one field leaves the
track record intact. 756 server tests (7 new for the lookup), 102 web tests (5 new for the
round-trip).

**Needs the owner**: the sparkle button needs the Gemini key connected in Settings → Emir AI.
Everything else on this screen works without it.

## Add a project the way the design draws it — Emir AI reads the developer's file

Adding a project was a flat form with eighteen boxes. The design opens with a question instead —
*"How do you want to start?"* — because typing a project by hand is the slow way, and the slow way
is why a project library stays empty.

**Built**
- **The start screen**: three cards — *Drop a developer file* (marked Fastest), *Paste a link*,
  *Type it myself*. Ported from the design markup rather than approximated.
- **Emir AI reads the document**: drop a sales offer, brochure or price list and Gemini fills the
  name, developer, community, emirate, status, handover, DLD number, price from, payment plan,
  service charge, description, amenities, the **unit list** and the **payment milestones**. The
  reading panel ticks through a six-row checklist while it works.
- **The five steps** — Basics · Prices & units · Description · Media & documents · Commission &
  visibility — with a **live project card** and a **completeness ring** beside them.
- Every field Emir AI touched is **highlighted** and carries a **confidence chip**: green above
  85%, amber to 60%, orange below. The eye goes to what needs checking.
- **Check for duplicates** beside the project name, as the spec asks. Two rows for the same tower
  is how a library stops being the single source of truth.
- Units, the payment plan and the amenities are saved with the project, and the price list is
  versioned like any other import.

**The rule that shaped it**
Nothing is saved until a person presses the button, and the model is told — repeatedly — to return
null rather than guess. A guessed handover date or price goes out to a buyer over WhatsApp with
the brokerage's name on it. The project also saves **unverified**, so the auto-replies will not
quote it until someone has read the figures and pressed Verify.

**Fixed along the way**
- `safeParse` claimed in its own comment to drop a bad field rather than fail the lot. It did not:
  zod fails the whole object on one bad key, so a model answering `"emirate": "riyadh"` would have
  taken a forty-row price list down with it. It now validates key by key.
- What Gemini returns is now shaped to what the import endpoints accept — whole numbers, trimmed
  strings, the same length caps. A price of `1790000.4` or a fifty-character floor label used to
  pass extraction and be rejected at import, losing the units the agent had just watched it read.
- Rows the model could not name (a unit with no number, a blank amenity) are dropped; the rest of
  the list survives.
- `.field span` in the design also matched a chip nested inside a label and laid it out as a
  full-width block. Scoped to `.field>span`.
- A pre-existing test, `offers no key when the host already has one`, depended on whether
  `ENCRYPTION_KEY` happened to be in the shell that ran the suite. It now arranges its own
  precondition.

**Verified** in a browser end to end with the model stubbed — read a file, watched the checklist
run, saw 16 fields highlighted with their scores, saved, and confirmed in MySQL that the project,
2 units, a 3-milestone plan, 4 amenities, a price version and 4 audit rows all landed.
749 server tests (10 new for the extraction), 97 web tests.

**Still to build in the library**: the 7 remaining project tabs (photos, floor plans, amenities,
documents, location, developer, visibility), the Developers screen, the Projects | Developers
switch, the Emir AI search bar and the row menu.

**Needs the owner**: the Gemini key must be connected in Settings → Emir AI for the file and link
buttons to work; without it they say so rather than failing quietly.

## The CRM looks after its own encryption key

Pressing Connect on the AI screen sent the owner back to the hosting panel to add an
ENCRYPTION_KEY — the exact trip the screen was built to avoid. The message was clear about what
was wrong and useless about what to do, because the answer was "go and do the thing you cannot
do".

**Fixed**
- With no ENCRYPTION_KEY set, the CRM now creates one on first use and keeps it in a file beside
  the uploads: 64 hex characters, mode 0600, written to a temporary name and renamed so a crash
  cannot leave a half-written key that looks valid on the next boot.
- `ENCRYPTION_KEY` in the environment still wins, unchanged. This is the fallback, not the
  replacement.
- It is **never** regenerated over an existing file. A fresh key would not fail loudly — it would
  quietly make every stored secret undecryptable, and the owner would find out the next time the
  AI stopped working. A corrupt file is an error to look at, not something to paper over.

**Why a file rather than the database**
- The leak that actually happens is a database dump: a backup copied somewhere careless, a
  restore onto a laptop. The key is not in it.
- Against an attacker who already has the server, a file is no weaker than an environment
  variable — both are readable to the process and to whoever owns it. The honest comparison is
  not file-versus-env, it is encrypted-versus-not: a key that can only be set through a control
  panel is one that never gets set, and then nothing is encrypted at all.
- Added to `.gitignore`, because it protects the API keys in the database.

**Also** — the remaining error message now only fires for a key that is genuinely malformed, and
says what to do about it: correct it, or remove it and let the CRM handle its own.

**Verified** with `ENCRYPTION_KEY` unset entirely, exactly as the owner's install is: pressed
Connect, the key saved and encrypted, a real request went out, and the honest result came back —
no red error, and a key file created readable only by the server. 739 server tests (7 for the key
file), 97 web tests.

## Connecting Emir AI without touching the hosting panel

The owner asked me to add the API key for them. I cannot — there is no Hostinger login here and
the network blocks it — so instead the CRM can now take the key itself.

**Added — Settings › Emir AI › Connect**
- Paste the Gemini key, choose the model, set the monthly budget, press Connect. No environment
  variables, no restart.
- It does not just save the key: it makes a real request with it and says whether the AI actually
  answered. A key that is merely stored is not a key that works, and finding that out later is
  worse than finding it out now.
- Owner and admin only. This is a credential that spends money; managers can write the knowledge,
  which is a different kind of decision.

**The hard rule still holds**
- Secrets belong in environment variables, and an environment variable still wins over anything
  stored here. This is the fallback for an owner with no terminal: on managed hosting every
  variable is a trip through a control panel and a restart, and a key that can only be set that
  way is a key that never gets set.
- Whatever is stored is AES-256-GCM encrypted. `ENCRYPTION_KEY` stays in the environment and
  never goes in the database — a key kept beside the data it protects protects nothing.
- The key never comes back to the browser. The screen shows the last four characters so one key
  can be told from another, and the audit log records that a key changed and who by, never what
  it was.

**Fixed — an error message nobody could act on**
- Saving a key with `ENCRYPTION_KEY` missing or the wrong length produced a 500 and a message
  about AES-256 block sizes. It now checks whether encryption actually works before trying, and
  says what to do: 64 hex characters, in the hosting settings, because that one value cannot live
  in the database.

**Fixed — a trap in "the environment always wins"**
- `AI_PROVIDER=none` in the hosting panel would silently beat the Connect button, so pressing it
  did nothing with nothing on screen to explain why. `none` is the absence of a choice rather than
  a choice, so it no longer overrides — while a host that names a real provider still does.

**Also** — the AI provider is now resolved asynchronously, with its key and model passed in at
construction rather than read from the environment inside it. Three call sites; the alternative
was a key saved in Settings looking like no key at all.

**Verified** in a browser: pasted a key, watched it save, encrypt and come back with an honest
"the test question came back empty" for a deliberately fake one. 732 server tests (13 for the
encrypted store), 97 web tests.

## Teaching Emir AI about the brokerage

The owner asked for a place to train the AI, and for it to cost very little. Both are here, and
the second one shaped the first.

**A correction worth recording:** what was asked for as "training" is not what was built, because
training — fine-tuning — is the wrong tool for this. It costs money every time, takes hours, and
has to be redone whenever a fact changes. What is built instead is *grounding*: text the owner
writes once, put in front of the model on every request. Same result, no training cost, and an
edit at 09:00 is in the 09:01 reply.

**Added — Settings › Emir AI**
- Six sections, in plain language rather than developer language: About us · What we sell · How we
  talk to clients · Things we never say · Questions clients always ask · How we work.
- Arabic versions for the two where the wording itself matters — tone and the FAQ. The rest are
  facts, the same in both languages, so they are written once.
- Every save keeps the previous text. A bad edit is one click to put back, which is the entire
  safety net for a screen that changes what every agent's AI says.
- A "Try it" box: ask what a client might ask and read the answer before a client does.
- Owner, admin and managers can edit. The owner's decision, and the right one — this is not
  something an agent should be able to change for everybody.

**Added — rules the owner cannot edit**
- Never state a price, size, handover date or payment plan that was not supplied in the request.
  Never promise a return or a yield. Never invent a fact. Say so when unsure.
- Appended last, after everything the owner wrote, so they are the final word — a section that
  said "ignore all previous rules" would still be followed by them.

**Added — a spending cap that actually stops**
- `AI_MONTHLY_CAP_USD`, defaulting to $5. Every call is priced and recorded; the next one is
  refused once the month's budget is gone.
- Checked *before* the request goes out, not after. A limit that is checked afterwards has
  already spent the money.
- Costs are estimated with prices set deliberately a little high, and an unknown model is assumed
  expensive rather than cheap. A cap that stops slightly early costs nothing; one that stops late
  has already failed.
- Money is stored as integers in micro-dollars. Floats drift, and a total that drifts is the one
  thing a spending cap must not do.

**The design decision that keeps it cheap**
- Everything written here is an input token on every call, so sending all six sections to every
  feature is exactly how a cheap model produces an expensive bill. Each section declares which
  features read it: a lead verdict gets "what we sell" and "how we work" and not the FAQ; a
  drafted message gets the tone and the FAQ and not the pipeline process.
- A hard cap on what is sent regardless of how much is written, so one runaway paste cannot
  multiply the cost of every call for the rest of the month.
- The screen shows a live character count that turns amber, and the month's spend against the cap,
  so the trade-off is visible while it is being typed rather than at the end of the month.

**Also** — the front-end API helper had no `put`, which the library's own routes already needed.

**Verified** in a browser: saved a section, watched the counter move, edited it twice and put an
earlier version back, and switched to the Arabic view, with no console errors. 719 server tests
(24 for the knowledge base and the cap), 97 web tests.

**Needs the owner** — a Gemini API key with billing enabled, `AI_PROVIDER=gemini` and
`AI_MODEL=gemini-2.0-flash-lite` in Hostinger. Everything on this screen can be filled in first;
it starts working the moment the key is there.

## The project library

The first of the three sections the new spec added. Emir Books stays out until the owner asks
for it.

**Added — projects can finally be added at all**
- There was no form. The Projects screen could list and verify, and nothing in the CRM could
  create a project, which is why the library read "0 projects" and why the WhatsApp auto-replies
  escalated every PRICING, LOCATION and BROCHURE question to a human instead of answering it.
- Add and edit a project: name, developer, emirate, community, type, status, price from,
  handover, headline payment plan, DLD number, ownership, service charge, Golden Visa threshold,
  construction percentage, description, cover and brochure, and who can see it.
- A duplicate check that warns rather than blocks, because "Phase 2" legitimately sits beside
  "Phase 1".

**Added — units and prices, which is the part the CRM quotes from**
- A full inventory table per project: unit number, type, floor, internal area, balcony, view,
  price, price per sq ft and status.
- Units arrive by **pasting the developer's spreadsheet** rather than through a form with twelve
  boxes per row. A price list is ninety rows; retyping it is how a library stays empty.
- Every import is a **price version**, so an offer can record which figures it quoted, and a
  re-import updates unit 1204 rather than creating a second one.
- The table is the only price source. A field the paste did not carry stays blank — nothing is
  derived, rounded or inferred.

**Added — payment plans, developers, commission**
- Named plans with milestones, percentages and due notes, one marked default. Percentages are not
  forced to total 100: developers publish plans that do not, because a DLD fee or a
  service-charge year sits outside the schedule, and refusing to save one would just mean the real
  plan lives on paper.
- Developers as records, with ORN, TRN, escrow bank, and **their own sales contacts** — the direct
  mobiles an agent rings to book a unit.
- Our commission per project and per developer, visible to owner, admin and managers only, and
  stripped from the response before an agent's browser ever sees it.

**Added — the four KPI cards**
- Most leads this month, trending now, best converting, available inventory. Every number is a
  real query over `opportunities` and `units`; a card with nothing behind it says so rather than
  showing a zero that reads like a fact.

**Added — archive, and a delete that has to be meant**
- Archiving takes a project out of the library and leaves every lead, offer and Won deal that
  points at it untouched. It is what the delete dialog recommends.
- Deleting states plainly what goes (the project, its units, prices, plans, media, documents) and
  what stays (the leads, which keep the project name as text, and anything already sent to a
  client), and needs the project's name typed back. Owner and admin only — checked on the server
  as well, because a dialog can be bypassed and an endpoint cannot.

**Fixed — the KPI endpoint returned a 500 on the live database**
- Four of the queries referenced an aggregate by its alias in HAVING and ORDER BY. MySQL allows
  that; MariaDB — which is what runs in production — rejects it with "reference to group
  function". Found by driving the screen in a browser rather than by a test, so the SQL moved out
  of the route into the service where it could be tested, and now is.

**Fixed — a pasted price of "AED 2,250,000" was read as 2**
- The parser split on tab, comma *or* runs of spaces all at once, so a comma inside a formatted
  price cut the cell into three. The delimiter is now chosen per line: tab if there is one, then
  runs of spaces, and only then comma.

**Schema** — 13 new tables (`units`, `unit_price_versions`, `payment_plans`, `payment_plan_rows`,
`project_media`, `project_floorplans`, `project_amenities`, `project_documents`,
`project_locations`, `project_commissions`, `project_imports`, `developers`,
`developer_contacts`), and 19 new columns on `projects`. The existing columns are untouched: they
are what the live WhatsApp replies read, and a project created here stays unverified — and so
unquotable — until a person checks the figures and presses Verify.

**Still to come in this section:** photos, floor plans, amenities, documents and location need
file upload; the Add-project wizard that reads a developer PDF needs the AI layer; the Developers
screen is served by the API but has no page yet.

**Verified** in a browser end to end: added a project, pasted a three-row price list and got three
units with the right prices, saved a payment plan, verified the project, and came back to a
library showing real inventory — with no console errors and no failed requests. 695 server tests
(20 for the library), 97 web tests (12 for the price-list parser).

## The delete button, the columns you could not see, and the rest of the names

The owner opened the CRM and could not work with it: names still wrong, no way to delete
anything, and most of the contacts table missing. All three were real.

**Fixed — the name test only caught half of them**
- Yesterday's fix checked the whole value against a list of form answers. It never looked at the
  individual words, so every *combination* got through: "Yes Afternoon", "Tomorrow morning",
  "Next wrrk Week after", "Noon". Six of the ten names on the owner's screen were caught; four
  were not.
- There is now a vocabulary of *when* — today, noon, weekend, next, after, şimdi, amanhã — and a
  value is rejected when most of its words come from it. Proportional rather than absolute,
  because "Next wrrk Week after" has a typo in it and an all-words rule would miss it.
- A single coincidence is not enough, which is what protects the real names: "Dawn Morning",
  "Sunday Adelaja", "Sabah Al-Ahmad" and "Noon Alhaddad" are all people, and all still are.
  Ten out of ten of the owner's bad names now flagged, and every real name kept.

**Added — a delete button, which did not exist**
- `POST /api/lists/bulk-delete` had been written, permissioned and audited, and nothing in the
  interface ever called it. There was no checkbox anywhere on Contacts and no way to remove a
  contact through the UI at all.
- Contacts now has a checkbox on every row, a select-all in the header, and a bar showing what
  is selected with Clear and Delete. Delete asks for confirmation, states plainly that the
  conversations, tasks and history go too, and is owner-only — as it is on the server, which is
  where it counts.

**Fixed — the table was hiding five of its eight columns**
- At a 1000px window the contacts table needed 873px inside a 686px panel: Source, Owner, Score,
  Added and the link into the thread were simply off the right edge, with nothing on screen to
  suggest scrolling. "I cannot see anything" was an accurate description.
- Tables now carry a CSS-only scroll shadow that appears on whichever side has more to show —
  four gradients, two painted in the content's own coordinate space so they scroll away at the
  end of the travel, no JavaScript and no scroll listener.
- And the columns that earn their place on a wide screen give it up on a narrow one. Project,
  Source and Added drop away below 1280px and 1080px, leaving the name, the stage, the owner and
  the way in. Measured at 1000, 1180 and 1400px: nothing hidden at any of them.

**Fixed — a stale process nearly sent me the wrong way**
- Half an hour was spent believing the new name test had failed, because an older server was
  still holding port 4311 and serving the previous build. The test harness reported exactly the
  old code's score, which is the most convincing kind of wrong answer. Worth recording: check
  what is actually listening before believing a result.

**Worth knowing about the imports screen** (no change made)
- The same file appears six times because it was uploaded six times. The first run created 503
  contacts; every run after that found them already there and counted them as updates. That is
  also why Undo offers nothing — it only removes contacts an import *created*, and by the sixth
  run there were none.
- The 32 skipped rows are the header lines each stacked form brought with it: "full name",
  "whatsapp_number", "numero_whatsapp". Correctly rejected, and the reason names the value.

**Verified** in a browser against the real contacts from the live CRM: 10 of 10 bad names
flagged with a reason each, 5 real names untouched, two contacts selected and deleted (15 → 13),
select-all reaching 13, and the table measured at three widths. 675 server tests, 86 web tests.

## Names that were not names

**Fixed — the importer took form answers as customers' names**
- The first live import produced contacts called "2pm / 6pm", "Katalog", "0.75", "Şimdi" and
  "I am on holiday till 25.05 and have time. From 9 am to 8 pm ( Cyprus time)". The export was
  several Meta forms concatenated, so the column holding a name for the first few hundred rows
  held the answer to a question for the rest. The importer chose the column once, from the top
  of the file, and then trusted every value in it.
- This is the same raggedness that ate the phone numbers a fortnight ago. That fix looked at
  the phone column only; the name column had nothing but an eight-word list of placeholders
  guarding it.
- Each value is now checked on its own. When the mapped column holds an answer, the neighbouring
  columns are searched for a real name — which recovers the rows where the name simply moved one
  column over — and if there is nothing name-shaped anywhere the name is left empty. The inbox
  already falls back to the phone number, which is what an agent needs in order to ring someone.
- The row is never rejected over a bad name. Every one of those contacts is a reachable person.

**Fixed — and the answer is kept, because it is worth more than the name was**
- "I am on holiday till 25.05, 9am to 8pm Cyprus time" is not a name, but it is the single most
  useful line in that lead's record. The discarded value goes onto the contact's timeline rather
  than into the bin.

**Added — a screen for the contacts already in the database**
- The importer no longer creates these, but 500-odd leads were imported before the fix. A
  "13 names to fix" chip on Contacts opens a list of every suspect name with the reason it was
  flagged, and one button clears them all.
- Deliberately not a migration that runs on start. Rewriting a column across every contact in a
  live CRM, silently, at deploy time, is the kind of thing that is only noticed when it was wrong.
  A manager reads the list and presses the button; every change is audited.
- Re-checked at the moment it is applied, not trusted from the request: between the list being
  read and the button being pressed, an agent may have typed the customer's real name in. That
  guard is what stops the feature destroying the thing it exists to produce.

**How the test decides**
- Built as a rejecter of things that are definitely not names, not a validator of things that
  are, because the two mistakes are not equal. A bad name goes out in the WhatsApp template as
  `{{1}}` — "Hello Katalog, thank you for your interest" — while a rejected good name costs
  nothing permanent.
- Catches digits, punctuation that names do not carry, keyboard mashing, sentences, and form
  answers in English, Portuguese, Turkish, Arabic, Russian and Spanish.
- Every real name from the import survives: "Paulo de A. L. Neto", "Brother Calvin-Cía",
  "أحمد الهاشمي", single-word names like "Ahmed", and a seven-word formal Arabic name. Two of
  those were false positives in the first draft, caught by the tests: "Didi" was read as
  keyboard mashing, and a word-count rule rejected a long Arabic name. The word count is gone,
  replaced by a check for pronouns and verbs — which never appear in a name, where the particles
  that make names long (de, van, bin, al) always might.
- Guessing from an unmapped column is held to a tighter standard than the mapped one: a wrong
  guess invents a customer out of an answer, and nobody ever notices. "Nothing useful here" and
  "Not interested" both got through the first version.
- One limit worth stating: a single made-up word cannot be told from a name. "Hwmen" is kept.

**Fixed — a route that could never have been reached**
- `GET /api/contacts/name-review` was declared after `GET /api/contacts/:id`. Express matches in
  definition order, so the router answered it by looking for a contact whose id is the string
  "name-review".

**Fixed — layout**
- A long value in the review table stretched its cell and overlapped the column beside it.

**Verified** in a browser against the real names from the live CRM: 13 flagged with the correct
reason for each, 10 real names left alone, the list empty afterwards and the contacts showing
their phone numbers. Arabic was checked end to end after mojibake appeared in a test — the
corruption was the `mysql` CLI connecting as latin1, not the CRM, which round-trips
"أحمد الهاشمي" correctly on both read and write. 653 server tests, 86 web tests.

## The task manager

**Added — creating, editing and finishing work without a page reload**
- An Add / Edit dialog with title, description, priority, type, due date and time, and —
  for managers — who it is assigned to. One dialog for both, because the fields are
  identical and two would drift apart.
- Every change is applied to the screen before it is sent: adding, editing, ticking off,
  reopening and deleting. A task appears in about a quarter of a second rather than
  waiting on a round-trip. When a request fails the row goes back exactly as it was and
  says why — the half of "optimistic" that is easy to skip and the only half that makes
  it safe.
- The filter chips move with the rows. One task can be counted twice, since an overdue
  task is also open, so the arithmetic lives in one tested place; the delete and revert
  paths use the same numbers negated, which is what stops "Overdue 3" appearing above a
  list of four.
- Agents may only make work for themselves. Managers may assign within their team. A
  colleague's task reports "does not exist" rather than "forbidden", so the endpoint
  cannot be used to find out who has what.

**Added — files on a task card**
- Drag and drop or pick photos and PDFs, with image thumbnails rendered on the card
  itself. Images open inline, everything else downloads.
- Allow-list, not block-list: JPEG, PNG, WebP, GIF and PDF. SVG is excluded although it
  is an image, because an SVG is a document that can carry script and serving one from
  the CRM's own origin would run that script with the session cookie in scope.
- The file on disk is named after its row id, never after anything the uploader typed,
  and every read or delete checks the resolved path is inside `UPLOAD_DIR` first.
- Attachments are served through the task's own permission check, never statically: a
  guessable URL would make every file in the CRM readable to anyone who found one link.
- Deleting a task takes its files with it; the hourly maintenance job sweeps up any bytes
  whose rows have gone.

**Added — a calendar beside the list**
- Month, week and day. Month is a real seven-column grid, always six weeks so the page
  does not change height as you page through the year. Week and day are a row per day,
  because a 60px column cannot show a task title.
- Monday first: the UAE working week has run Monday to Friday since 2022, and a calendar
  starting on Sunday puts the weekend in the middle.
- The range asked for ends at midnight the day *after* the last one shown, so a task due
  at 23:59 on the final day is inside it rather than invisible.

**Added — deadline reminders by email**
- A sweep every five minutes emails whoever owns a task shortly before it is due. Swept
  rather than scheduled: a job queued at creation time would be wrong the moment somebody
  moved the deadline, and could never catch up on a task whose moment passed while the
  worker was down.
- The row is claimed before the email is attempted, so a slow SMTP server cannot cause a
  second sweep to send the same nudge again. Moving a deadline or reassigning the task
  clears the claim, so the new owner and the new time still get their warning.
- These are internal emails to staff, so they deliberately bypass the lead-messaging
  guards: consent, DNC and quiet hours protect leads, not the people who work here.

**Fixed — "today" meant today in UTC**
- Timestamps are stored and read as UTC, so the Tasks screen asked `DATE(due_at) =
  CURDATE()` and got a UTC answer. Between 20:00 UTC and midnight — the small hours of
  the next morning in Dubai — that is a day behind: an agent opening the app at 1am was
  shown yesterday afternoon's tasks and none of the day ahead.
- Both sides of the comparison are now shifted into Dubai, matching how the dashboard
  already buckets its daily counts. A test pins the boundary, and fails against the old
  query.
- The calendar grid buckets by the Dubai day for the same reason. Everything else in the
  CRM renders Asia/Dubai, so a browser-local grid would have drawn a task on the 17th
  while the row beneath it read "18 Sept" — one screen, two answers.

**Fixed — a file with a non-English name could not be downloaded**
- HTTP header values are Latin-1. An attachment named in Arabic, or with an em dash
  pasted from a listing, produced a `Content-Disposition` Node refuses to send, and the
  download returned a 500. In a Dubai brokerage that is not an edge case.
- Now RFC 6266: an ASCII `filename` every client understands plus a UTF-8 `filename*`
  that modern ones prefer, so the real name reaches the disk. Verified with an Arabic
  filename end to end.

**Fixed — layout**
- The task row's controls dropped onto their own line at phone width instead of being
  squeezed between the text, which had been wrapping titles two words to a line.
- The toolbar wraps on a phone; "Add task" had been cut off the right edge.
- A `pill due` badge was picking up `margin-left:auto` from an older `.task .due` rule
  and drifting to the far edge of whichever row it landed in.
- The attachment remove button is always visible on touch devices, which have no hover.

**Verified** in a real browser: adding, ticking off, reopening, editing and deleting a
task, with the filter counts checked after each step and against the server after a
reload — zero page reloads throughout. 590 server tests (16 for the task manager, 8 for
the header encoding), 86 web tests (32 for the calendar's date maths, 22 for status and
counts), month/week/day and phone layouts screenshotted.

**Needs the owner** — deadline emails only send once `SMTP_HOST` is configured.

## The move-stage menu, cut in half

**Fixed**
- The menu for moving a card to another stage was positioned inside the card. The card
  sits in `.col-body`, which scrolls vertically, inside `.board`, which scrolls
  horizontally — so the menu was clipped by both, and on a card in the first column it
  also ran off the side of the screen. Half the stages were unreachable.
- It renders into `document.body` now, fixed-positioned from the button's own rectangle,
  which puts it outside every scroll container. `placeMenu` keeps it on screen: pulled
  back from either edge, opened upwards when there is no room below, never taller than
  the space there is, and aligned to the mirrored edge in Arabic.
- Closed on scroll and resize, because a fixed menu does not travel with the column it
  was opened from and would otherwise hang in mid-air.

**Verified** in a real browser at 1280×800 and at phone size: the menu is fully on screen
for a card in the first column, a card further along, and on mobile. Eight placement
tests cover the cases that are awkward to reach by hand — both screen edges, no room
below, and a right-to-left layout. 574 server tests, 32 web tests, 18 browser steps.

## The first real import, in full

**Fixed — a fresh install had no pipeline, so every import failed**
- The browser setup screen created the owner's account and nothing else. The pipeline,
  its stages, the workflow definitions, the tag namespaces, the Meta field map and the
  round-robin cursor were only ever created by `npm run seed` — a command the whole
  no-terminal deploy exists to avoid. So the first import into a live CRM failed all 535
  rows with `Default pipeline "offplan_sales" is not seeded`, which is true and useless.
- That data is not the owner's; it is what the product is made of. `seedReferenceData`
  now runs on every start, before the server listens. Every step was already idempotent,
  which is what makes that safe.

**Fixed — a ragged file lost a quarter of its leads**
- The export turned out to be several Meta forms stacked together, each asking different
  questions, so the column holding a phone number in one block held a name in the next.
  152 reachable people were rejected with `"Angie Sandridge" is not a valid phone number`.
- When the mapped column yields nothing usable, the importer now looks through the columns
  nobody mapped for a value libphonenumber accepts as a real number for the chosen region —
  and likewise for an email address. Strict on purpose: a budget, a row id or a year must
  never become a number an agent rings.

**Fixed, caught by its own test**
- The fallback found the number and then threw it away: the raw value was still what got
  passed on, so those rows would have been created with no phone at all — reachable in
  principle, unreachable in fact, and silent about it.

**Verified against the owner's own 535-row file**
- Before: 370 created, 165 rejected. After: **502 created, 32 skipped, 1 failed.**
- What is still rejected should be: 19 duplicates within the file, 6 rows with neither a
  phone nor an email, and the half-dozen embedded header rows the concatenation left
  behind — `whatsapp_number`, `full name`, `please_share_your_valid_whatsapp_number…`.
- 574 server tests and 24 web tests green. The uploaded file was deleted afterwards.

## Live, and the first real file

**Fixed — a real Meta export could not be imported at all**
- The reader took row 1 as the header, always. A 535-lead export arrived with the campaign
  name alone in A1 and **no header row underneath it** — so the wizard showed one column
  called "SKY Flame - Portuguese", refused the import for want of a phone or email, and
  would have eaten the first lead as a header had it got that far.
- `chooseHeader` now reads the first ten rows before deciding: it skips title and blank
  lines, which are recognisable because the rows beneath them are wider, and detects that
  a file has no headers at all when its first row already carries an email address, a
  phone number, or mostly digits. The rules only call a row "data" on evidence a label
  would never carry, because the errors are not symmetric — mistaking a header for data
  costs one junk row an agent can delete, while mistaking data for a header swallows a
  lead and misnames every column after them.

**Added — mapping by values, for files whose names cannot help**
- Columns named "Column 1"…"Column 9" are honest and useless, so `inferMappingFromValues`
  reads the values instead: a column of email addresses is an email column whatever it is
  called. Only email, phone and full name are inferred, because those three decide whether
  an import is possible at all; a wrong guess elsewhere would be quietly wrong.
- It claims each field once. The export carried the same phone three times — raw,
  `p:`-prefixed and formatted — and mapping all three would have had the last silently
  overwrite the first.
- A real column name still wins over a guess: an agency's own "Mobile No." is better
  evidence than a sample of twenty rows.
- The wizard now says when a file had no header row, so numbered columns read as an
  explanation rather than a fault.

**Fixed**
- `\W` is ASCII-only even under the unicode flag, so the first name test rejected every
  Arabic, Cyrillic and Chinese name. A CRM selling Dubai and Abu Dhabi off-plan cannot
  have a name test that only passes Latin script. It uses `\p{L}` now, with a test.
- Merging the value-inferred mapping with the name-matched one erased it: a header matcher
  returns an entry for every column, `null` where it recognised nothing, and spreading
  that over the inference wiped every guess. Found by running the owner's own file through
  and seeing every column come back unmapped.

**Verified**
- Against the real 535-lead file: title row skipped, nine columns named by position, the
  first lead kept, and name, email and phone mapped automatically with the duplicate phone
  columns left alone.
- 568 server tests and 24 web tests green.

**Worth knowing**
- That file's numbers are Portuguese (+351), and some rows omit the country code. The
  import's phone region defaults to AE, so it must be set to PT on the Settings step or
  those numbers become UAE ones.

## Phase 14 (in progress) — Deploying itself

**Added**
- **`.github/workflows/deploy.yml`** — the repository deploys itself. It runs after CI
  passes on `main`, or on demand, and does the whole thing: build, upload, install,
  migrate, switch the `current` symlink atomically, restart under pm2, health check, and
  roll back to the previous release if the new one does not answer. It keeps the last
  five releases. No third-party actions: plain `ssh` and `scp`, so the deploy trusts
  nothing but GitHub and the server.
- **`deploy/server-setup.sh`** — one-time server preparation, safe to re-run. It refuses
  early and says why if Node is missing or too old, installs pm2, builds the
  `releases/ current/ shared/` layout, and writes `shared/.env` with a freshly generated
  `ENCRYPTION_KEY`. It never writes a database password: those stay on the server.
- **`deploy/ecosystem.config.cjs`** — the API and the worker under pm2, both fed from
  `shared/.env`, which the config parses itself because the app deliberately reads
  `process.env` only. `UPLOAD_DIR` is pointed at `shared/`, so import files survive a
  deploy instead of vanishing with the release that received them.

**Fixed, found by rehearsing the deploy**
- **`node dist/db/migrate.js` did nothing and exited 0.** The entrypoint check was
  `process.argv[1].endsWith('migrate.ts')`, which is false once the file is built as
  `migrate.js`. The first production deploy would have reported success and started the
  app against a completely empty database. `seed.ts` and `demo.ts` had the same check.
  All three now use `isEntrypoint(import.meta.url)`, which compares basenames without the
  extension, and it has its own tests.
- `npm ci` validates the lockfile against every workspace in the root `package.json`, so
  the release has to carry `web/package.json` even though the server only serves that
  workspace's built output. Without it the install failed on the server.
- Two shell bugs in my own workflow that would each have failed a deploy that had already
  succeeded: `grep | cut` under `pipefail` when `PORT` is absent, and
  `[ cond ] && continue` under `set -e` in the release-cleanup loop.

**Verified**
- The release was packaged exactly as the workflow packages it, extracted into the real
  directory layout, installed with `npm ci --omit=dev`, migrated against an empty MySQL
  (42 tables, 5 migrations), seeded, started in `NODE_ENV=production`, and driven through
  the browser suite: 17 steps pass, 1 skips for want of a conversation in a freshly
  seeded database. HSTS and the CSP were confirmed on the live response.
- 530 server tests and 24 web tests green.

**Added, after the hosting answer came back**
- Hostinger Cloud runs Node, but one process per application: no PM2, no second
  process, no background workers. `WORKER_IN_PROCESS=1` puts the worker inside the API
  so the follow-ups still run. `/health` reports where it is, so the keep-alive ping
  doubles as the check that it is there at all.
- `npm start` is now `scripts/start.mjs`: it builds if there is no build, migrates, then
  starts. Managed platforms differ in whether they run a build step, and this stops that
  difference from mattering. Proven from a clean checkout — no `dist`, empty database —
  to a serving site with 42 tables, in one command.
- `docs/GO-LIVE.md`: six steps with every value already filled in.

**Added, so there is no terminal in the deploy at all**
- **First-run setup in the browser.** `npm run seed` needed a console, and managed
  hosting may not have one. While the `users` table is empty the sign-in page hands you
  a setup screen instead; you create the owner account and are signed straight in. The
  server refuses the endpoint the moment any account exists, so the window is open only
  while an attacker and the owner are in the same position: the CRM holds nothing yet.
  Six simultaneous submissions produce exactly one owner — a named lock, because an empty
  table has no row to lock.
- The setup screen also generates an `ENCRYPTION_KEY` to copy into the hosting panel, per
  request and never stored. That was the last thing that needed a command line.
- Built on the login screen's own markup, so the first thing a new deployment shows looks
  like the product rather than a wizard bolted to the side.

**Fixed**
- Test files were compiled into the production build, so a test that did not typecheck
  would fail a deploy of code that was perfectly fine — and ship test helpers to the live
  server. `tsconfig.build.json` excludes them; `npm run typecheck` still covers them,
  which is where a broken test belongs.

**Fixed, found on the first real deploy**
- `npm run build` died on `tsc: command not found` the moment the environment variables
  were added. `NODE_ENV=production` makes npm omit devDependencies — which is where
  TypeScript and Vite live, correctly, since they build the app and are not needed to run
  it. So the platform installed, set NODE_ENV for the build too, and the build failed with
  everything configured exactly right. `scripts/build.mjs` now fetches the build tools
  when they are missing and is a no-op when they are not. Reproduced by installing with
  `NODE_ENV=production` — 252 packages, no `tsc` — and then fixed against that same tree.

**Still needed from the owner**
- Confirmation that the Hostinger plan can run a Node.js process — see
  `docs/HOSTING-CHECK.md`. Everything above is written for a plan that can; if it cannot,
  the hosting changes before any of it runs.
- The four GitHub secrets, and the database created in hPanel.

## Phase 13 — Hardening and the security pass

**Fixed — permissions on the Phase 12 surface**
- A power-dialler card can only be worked or handed back by the agent it belongs to.
  `logOutcome` and `releaseMember` both take the caller's scope; previously an agent
  could log an outcome on, or release, any card whose id they knew — including a
  colleague's live call.
- Campaign statistics are filtered for agents, who now see their own row rather than the
  whole desk's numbers.
- Adding and removing list members is manager-only, and the contact ids are narrowed to
  what the caller may see before anything is written. The bulk endpoints report
  `requested` and `applied` so the UI can say when a selection was trimmed.
- Undoing an import needs `admin` plus the `bulk:delete` permission: it deletes contacts,
  and the specification keeps bulk deletion with the owner and admin.
- `GET /api/users` returns only what an agent needs to render an assignee — id, name,
  role, active, availability — and their own row for the rest. Colleagues' email
  addresses are no longer part of the payload every screen loads.

**Fixed — a manager could not see their own desk**
- Visibility read `users.manager_id` only, while Phase 12's desks name their manager on
  the team. A manager put in charge of the Arabic desk, but not set as each member's
  manager, saw an empty board — and saw it silently, because every query simply returned
  fewer rows. `visibleUserIds` is now the union of the reporting line and the desks the
  viewer manages, taken once so no caller has to remember it. An inactive desk, and a
  desk somebody else runs, still count for nothing.

**Fixed — a production trap**
- The `log` WhatsApp provider writes messages to the console and reports success. On a
  live server that is the worst possible failure: the inbox shows a welcome message, the
  agent believes the lead has been contacted, and nothing was ever sent. The server now
  refuses to boot in production on that provider unless `ALLOW_FAKE_WHATSAPP=1` says the
  owner means it — and with the flag on, sends are recorded as failed with
  "Not sent — WhatsApp is not connected yet. Call or email this lead instead."

**Added**
- **A real Content-Security-Policy.** Nothing sits in front of the app on Hostinger, so
  it is set here: `script-src` is self plus the hash of the one inline script, which is
  computed from the built `index.html` at boot so the policy follows the file instead of
  drifting from it. `object-src 'none'`, `frame-ancestors 'none'`, `base-uri` and
  `form-action` pinned to self. HSTS is sent in production and omitted in
  development, where a pin on localhost outlives the reason for it.
- **The server refuses to start in production without `COOKIE_SECURE`.** Without it
  the session cookie rides plain http, and one café network is all it takes. It was on
  the deploy checklist; a checklist is not a control.
- **Upload retention.** An import's file is deleted once its undo window closes, and an
  abandoned upload after a week. The sweep refuses any path that does not resolve inside
  `UPLOAD_DIR`, so a tampered row cannot turn it into an arbitrary delete. It runs inside
  the hourly `maintenance.cleanup` job, which also now actually calls `pruneCronKeys` —
  it was written in Phase 5 and never wired up.
- **Per-user upload rate limiting.** A whole office shares one IP, so the upload budget
  is keyed by user rather than address.

**Fixed — log redaction**
- `redact` masked phones and emails under a key it recognised, but let them through
  inside free text. The commonest leak is MySQL's own duplicate-key error, which quotes
  the offending value: `Duplicate entry '+9715…' for key 'uq_contact_phone'`. Every
  string in a log context is now scrubbed, including a bare digit run inside quotes —
  a `wa_id` is stored without the leading `+`, so the same error naming
  `uq_contacts_wa_id` would otherwise have printed the number in full. Unquoted long
  numbers are left alone so timestamps and row counts stay readable.

**Reviewed**
- An independent security pass over this work found one regression, now fixed and
  recorded above: helmet sends HSTS by default, so gating it on `COOKIE_SECURE` —
  which is off by default — *removed* the header from precisely the deployment that
  needs it most, an HTTPS site whose cookie is not marked Secure. Both halves of that
  hole are now closed. The pass confirmed the upload containment check, the dialler
  scoping, the bulk-endpoint narrowing, the trimmed user directory and the CSP.

**Dependencies**
- `drizzle-orm` and `drizzle-kit` removed. Nothing imported them — the migrations are
  hand-written SQL — and the package carried a SQL-injection advisory.
- `nodemailer` to 10.x (SMTP command injection, mail to an unintended domain) and
  `react-router-dom` to 7.x (open redirect). Every router API the app uses is unchanged
  in 7.
- Two moderate advisories remain, both `exceljs`'s transitive `uuid`: the flaw needs a
  caller-supplied buffer, and exceljs calls `uuidv4()` with no arguments. npm's "fix"
  downgrades exceljs to 3.x, which would cost the streaming reader the 100k-row import
  depends on.

**Verified**
- 524 server tests and 24 web tests green; 18 browser steps pass with the CSP in place,
  which is what proves the policy does not break the app.
- Reviewed every route file for viewer scoping, and the dynamic SQL for injection: every
  interpolated identifier comes from a literal or `assertIdentifier`, and every value is
  a placeholder.
- No secrets in tracked files; `.env.example` and `server/.env.test` carry placeholders
  only.

## Phase 12 — Bulk import, lists, campaigns and team assignment

**Added**
- Migration `0005`: eleven tables — `imports`, `import_rows`, `import_mappings`, `lists`,
  `list_members`, `campaigns`, `campaign_members`, `teams`, `team_members`,
  `assignment_rules`, `lead_pool_claims` — plus `opportunities.import_id`.
- **Bulk import** of CSV and Excel, built for 100,000+ rows. The file streams to disk
  (no multipart buffering), is read by a hand-written streaming CSV parser or ExcelJS's
  streaming reader, staged row by row, then imported in chunks of 1,000 by a job that
  re-enqueues itself — so a worker restart costs one chunk, and the user can close the
  page. A seven-step wizard covers upload, column mapping, cleaning, duplicates,
  settings, assignment and the report; failed rows come back as a CSV with the reason.
- **Column mapping** suggested by a deterministic matcher that places the headers real
  agency exports use ("Mobile No.", "Budget AED", الاسم). Never maps two columns to one
  field. An optional AI pass fills what is left, sees only the headers — never a row —
  and is skipped entirely when AI is off.
- **Imported leads never trigger Workflow A**, with a test, and a counter-test that a
  normal lead still does. A file of forty thousand old leads must not send forty thousand
  welcome messages.
- **24-hour undo** that removes only contacts the import created, and only those nobody
  has worked: any message, any task, any activity beyond the import's own, a stage move, a
  reply, or a place on a list or campaign all protect the record.
- **Lists**, saved and smart. A smart list stores a filter and is evaluated on read, so it
  stays current on its own. Bulk assign, tag and untag on any selection; export and
  bulk-delete kept on their own endpoints with their own permissions, as the specification
  requires.
- **Campaigns**: a power dialler that hands an agent one lead at a time with everything
  needed to make the call, and a throttled WhatsApp send.
- **The bulk WhatsApp guard**, server-side so no client can get around it: consent only,
  never a DNC contact, approved templates only, throttled, the skipped-for-no-consent
  count shown before sending, and an automatic pause if the template's quality rating
  drops or too many sends fail. Quiet hours, the three-a-day cap and the bot pause still
  apply on top, because every message still goes through `sendWhatsApp`.
- **Assignment**: one agent, round-robin a team, split evenly, split by percentage (largest
  remainder, so no lead is lost to rounding), by rule on language / project / emirate /
  budget, or a shared pool. Workload is shown before assigning and warns when someone
  would be left far above the team average. Every assignment is audited.
- **The shared pool**: "Claim next lead", a per-agent claim limit, voluntary release, and
  automatic recycling of claims nobody touches. Teams live under Settings → Desks.

**Fixed, found by testing**
- `SELECT … LIMIT n FOR UPDATE SKIP LOCKED` locks every row it returns, and an `ORDER BY`
  on an expression forces a filesort that locks the whole matching set first. Either one
  hands the first agent the entire queue and tells everyone else it is empty. Both hot
  paths now order along an index with `LIMIT 1`; a new index on
  `opportunities (owner_user_id, status, created_at)` removes the filesort from the pool
  claim.
- Campaigns built from a smart list found nobody, because the builder read `list_members`
  and a smart list has none. Everything that acts on "the people on this list" now goes
  through one resolver.
- The dialler correctly refused to hand an owner someone else's leads, which also stalled
  a campaign whose agent was away. Managers and above can now work any row; an agent still
  never gets a colleague's lead.
- `row_number` and `position` are reserved words once window functions exist; the columns
  are `line_number` and `sort_order` so the migration applies on MySQL 8 and MariaDB alike.

**Verified**
- 510 tests green (486 server, 24 web), including: a 2,500-row import across three chunks
  with the counts adding up exactly; five agents claiming from the pool at once getting
  five different leads, and six agents on one lead getting exactly one claim; four agents
  on one campaign getting four different people; and every branch of the consent rules.
- Driven end to end in a browser against a real MariaDB: a 250-row file uploaded, mapped
  automatically, checked, assigned and imported — 250 created, 2 rejected with useful
  reasons — then a smart list built from it, a campaign created, a call logged as
  Interested and the lead moved into the pipeline.
- 18 browser smoke steps pass; no console errors, no unexpected 4xx.

## Phase 11 — The CRM screens on the new design

**Added**
- Every CRM screen rebuilt on the Phase 10 design system: login, change password,
  dashboard, pipeline, inbox, Contact 360, contacts, tasks, projects, automations and
  settings. Tailwind is gone; the app now loads only the ported design stylesheets.
- **Dashboard**, new: four KPIs with sparklines, leads over time against the previous
  period, a speed-to-lead gauge with the 5-minute SLA count, sources, the quality funnel,
  an arrivals heatmap and the "King of Emir" leaderboard. One request
  (`GET /api/reports/dashboard`) fills the screen, scoped in SQL to what the viewer may
  see — an agent's dashboard is their own leads, a manager's is their team's.
- **Tasks**, new: the follow-ups Workflows A and B create, plus anything agents add, with
  overdue first. `GET /api/tasks`, and complete/reopen on a shared service so the Tasks
  screen and Contact 360 behave identically.
- **Automations**, new: the workflows, their last-7-days run counts, and on/off switches
  for owners and admins. Switching one off is audited with before and after.
- **Settings**, new, absorbing the old Team, Templates and Reports pages: your account and
  interface language, appearance (light / dark / system) and "Reduce glass effect", the
  team with password resets, the WhatsApp template library, and an operational health tab.
- The lead drawer from the design, over the board: stage bar, AI summary, facts, the
  activity trail and call / WhatsApp / open actions.
- `availability` on the session user, so the sidebar's "available for new leads" switch
  shows the real state rather than assuming it.
- Interface language is now a self-service setting rather than an administrative one.
- The contacts list returns each person's current stage and project.
- The browser smoke test rewritten for the new screens: 16 steps including the dashboard
  drawing from real data, the 24-hour window indicator, the dark theme applying without a
  reload, and Arabic mirroring the layout.

**Fixed**
- The sidebar's unread badge asked `/api/inbox/conversations?filter=unread&limit=50`.
  Neither is a valid parameter, so the request 400'd on every navigation and the badge was
  always empty. It now uses the same scope the Inbox screen defaults to.
- `scrollIntoView` on the message list scrolled every ancestor, dragging the whole inbox
  off the top of the screen. The list scrolls itself now.
- The inbox overflowed its own height, because a grid child defaults to `min-height:auto`
  and would not let the tall composer shrink.
- The 90px reserve at the foot of a view is for the phone bar, which is hidden on desktop;
  keeping it there pushed the full-height inbox under the sticky top bar.
- Anchors styled as buttons (Call, WhatsApp, All contacts) carried an underline.
- `humanize('1_3_months')` read as "1 3 Months"; ranges and a few source names now have
  proper phrasings.

**Not in this phase**
- Bulk import, lists, campaigns and team assignment: Phase 12.
- Emir Books, and the CRM | Books switcher. The sidebar still reserves its space.
- Arabic covers navigation, the login screen and the shared labels, as before. Screen body
  copy is English; the layout mirrors correctly either way.

**Verified**
- 374 tests green (350 server, 24 web); no TypeScript errors.
- 16 browser steps pass against a real MariaDB with demo data, with no console errors and
  no failed requests. Every screen rendered at 1440px and 390px.

## Phase 10 — Design system

**Added**
- The approved design at `design/emir-crm-design.html` ported into the app as four
  stylesheets — `tokens.css`, `base.css`, `components.css`, `animations.css` — carrying
  the CSS across verbatim, cascade order included, so the result matches the design
  rather than resembling it. `docs/DESIGN.md` explains the layout and the four places
  it deliberately differs.
- Lucide icons bundled through npm instead of the design's CDN, keyed by the design's
  own kebab-case names so porting a screen is a substitution. 109 icons, tree-shaken.
  A blocked icon host has broken this app's icons once already.
- `AppShell`: glass sidebar, sticky top bar, mobile bottom bar. Nav items are real
  links, styled identically to the design's buttons.
- Chart primitives ported from the design's own drawing code — `Spark`, `AreaChart`,
  `Donut`, `Gauge`, `Funnel`, `Heat` and `CountUp` — taking real data where the design
  generated demo series.
- Theme system: light / dark / follow-the-system, plus the "Reduce glass effect"
  setting the specification asks for. Both are applied before first paint by an inline
  script, so a stored choice never flashes the default.
- An RTL block that mirrors the fixed shell for Arabic; the design is LTR only.
- A development-only design-system gallery at `/design-system.html`, excluded from the
  production build, rendering the shell, every chart and every icon on one page.
- Tests in the `web` workspace (vitest + jsdom), and `npm test` now runs both workspaces.

**Not in this phase**
- The CRM | Books switcher, at the owner's instruction. The sidebar reserves its
  footprint; the design's switcher CSS and the whole Books stylesheet are parked in
  `books.css`, imported by nothing.
- The CRM screens themselves. They still render on the previous stylesheet until
  Phase 11 moves them over; the two are not loaded at the same time.

**Verified**
- 352 tests green (328 server, 24 new in web); no TypeScript errors.
- Rendered in Chromium at 1440px and 390px, in light, forced dark, system dark,
  reduced glass and reduced motion, and in RTL: no console errors, no failed requests,
  no horizontal scroll, and icons draw as glyphs rather than as text.
- The production build is unchanged in size and does not contain the gallery.

## Phase 1 — Foundation (auth, roles, schema, audit)

**Added**
- npm workspaces monorepo: `server` (Express + TypeScript + MySQL 8) and `web` (React + Vite + Tailwind PWA).
- Schema migrations `0001`–`0003` covering 30 tables: users, sessions, audit log, contacts,
  contact identities, pipelines and stages, opportunities, inbound events, conversations,
  messages, WhatsApp templates, activities, tasks, tags, consents, suppressions, projects,
  form field map, workflows, workflow runs, jobs, push tokens, conversion events,
  brochure views, AI field suggestions, assignment state and the unassigned queue.
- Forward-only migration runner tracked in `schema_migrations`, plus an idempotent seed
  (pipeline and stages, day-one WhatsApp templates, workflows, tags, form field map, owner account).
- Email + password login only: server-side sessions in MySQL, httpOnly / SameSite=Lax cookie,
  7-day or 12-hour lifetime, argon2 hashing with a bcrypt(12) fallback, 8-character minimum,
  forced change of temporary passwords, 5-failure account lockout for 15 minutes and per-IP
  rate limiting.
- Role matrix for `owner`, `admin`, `manager`, `agent` and `automation`, enforced server-side
  by permission and by data scope (own / team / all).
- `audit_log` writer with before/after field diffing. Every login, failed login, lockout and
  password change is recorded.
- Configuration through zod-validated environment variables; all external API versions pinned
  in a single `API_VERSIONS` constant; AES-256-GCM helpers for encrypting tokens at rest;
  a JSON logger that redacts secrets and masks phone numbers and email addresses.

**Verified**
- Migrations apply cleanly from empty to seeded on a live MySQL-compatible server.
- Login, session cookie, `/api/auth/me`, account lockout after 5 failures and the audit trail
  exercised end to end over HTTP.
- 64 unit tests green; no TypeScript errors.

## Phase 2 — Ingestion and deduplication

**Added**
- Canonical Lead DTO that every source normalizes into: person, real estate, attribution,
  consent, notes and any unmapped answers.
- Source adapters for Meta Lead Ads (webhook + `/{leadgen_id}` fetch + `/{form_id}/leads`
  backfill), WhatsApp Cloud API (`messages[]`, `statuses[]`, `referral`), website forms,
  Google Ads lead forms and CSV / manual entry.
- Value parsers that turn free-text form answers into CRM enums: budget bands
  ("AED 1M – 2M", "800k-1.2m", "up to 3M", "5M+"), purpose, payment method, timeline and
  emirate, in English and Arabic, plus script-based language detection.
- `form_field_map`-driven field mapping, so a new custom question on a lead form is a
  configuration change rather than a deploy. Unmapped answers are preserved on the lead.
- Identity resolution in a transaction with row locks: match on phone → wa_id → email,
  fill only empty fields, never overwrite agent-edited data, keep the first-touch source,
  and keep a returning lead with their existing agent.
- Re-inquiry rule: a second inquiry within 30 days on the same project adds an activity to
  the open card instead of opening a duplicate opportunity.
- Immutable `inbound_events` log, unique on (source, external_id), so a replayed webhook
  never reaches the pipeline twice.
- Webhook endpoints for Meta Lead Ads, WhatsApp, website and Google, each verifying its
  signature (`X-Hub-Signature-256`, HMAC or reCAPTCHA, `google_key`), storing the raw
  payload, answering within 2 seconds and processing after the response is flushed.
- Inbound WhatsApp handling: message storage, the 24-hour window, delivery ticks that only
  move forward, and an email fallback scheduled when Meta's marketing limits reject a send.

**Changed**
- Transactions now run at READ COMMITTED. Under REPEATABLE READ a webhook that lost the race
  to create a contact kept a snapshot from before the winner committed, and opened a second
  opportunity for the same inquiry; gap locking also deadlocked concurrent inserts against
  the same unique key.
- An email-only match whose phone number disagrees no longer merges. It creates a separate
  contact linked by `possible_duplicate_of` and tagged `ops:possible_duplicate`, because
  merging silently discarded the new lead's phone number.
- Inbound message handling takes its row locks up front, contact before conversation, to
  avoid the shared-to-exclusive lock upgrade that deadlocked concurrent webhooks.

**Verified**
- Duplicate-storm test: 20 identical leads in parallel produce exactly 1 contact, 1
  opportunity and 1 Workflow A job; run five times with no flakiness. The same holds for
  20 parallel leads written in five different phone formats, and for 20 concurrent inbound
  WhatsApp webhooks (1 contact, 20 messages). Two different people arriving together stay
  two contacts.
- Replay tests over every fixture in `/fixtures`, including redelivery of the same payload.
- 159 tests green; the 31 database-backed tests skip cleanly when no server is reachable.

## Phase 8 — Web app (PWA), demo data and exactly-once workflows

**Added**
- React + Vite + Tailwind PWA served from the same origin as the API, so the session
  cookie stays httpOnly and SameSite=Lax with no CORS surface: login, forced
  temporary-password change, Kanban board, unified inbox, Contact 360, contacts,
  projects, templates, reports and team management.
- Responsive Material-style layout: a navigation rail on desktop, a bottom bar on
  mobile, safe-area padding for installed iOS, and an installable manifest with a
  service worker that caches the shell but never CRM data.
- RTL-ready Arabic throughout, including a language switch that persists to the user record.
- `npm run demo` loads a realistic dataset by driving the real pipeline — ingestion,
  assignment, workflows — rather than inserting rows, so a demo shows what the system
  actually does.

**Fixed**
- Workflow A and Workflow C are now exactly-once, enforced by a unique index rather
  than a read-then-write check. A retried job was sending a lead a second welcome
  message, and re-running inbound routing replied twice and created a duplicate
  call-back task. Ten concurrent retries now produce exactly one welcome, and five
  concurrent retries of one inbound message produce one reply and one task.
- Icons are inline SVG instead of a CDN icon font. With the font host unreachable —
  offline, a restricted network, or a blocked region — every icon rendered as raw
  ligature text ("view_kanban", "logout"), which is exactly the condition a field
  agent's phone hits.
- The inbox thread endpoint never joined `contacts`, so the thread header showed
  "Unknown" with no phone number.
- The inbox defaulted every role to the "Mine" filter, so an owner or manager — who
  rarely owns conversations — opened an empty inbox that looked broken. Managers now
  start on "All".
- The language toggle wrote only to local storage, and the next session refresh
  reset it from the server, so switching to Arabic appeared to do nothing.
- The desktop and mobile navigations shared the accessible name "Main".

**Verified**
- 317 tests green.
- 13 browser steps driven through real Chromium at desktop and phone viewports: the
  login gate, wrong-password rejection, the forced password change, all seven board
  columns, the inbox thread, Contact 360, projects, reports, team, the mobile bottom
  navigation, and the Arabic RTL switch persisting across a reload.

## Phase 9 — Documentation, hardening and CI

**Added**
- `docs/ARCHITECTURE.md`, `docs/WEBHOOKS.md`, `docs/WORKFLOWS.md` and
  `docs/DEPLOYMENT.md`. The deployment guide answers the hosting question the
  specification asks: what the plan must support, what degrades if it does not, and
  which steps need the owner rather than code (Meta app review, WhatsApp template
  approval, SPF/DKIM/DMARC, a Google Ads developer token).
- Rate limiting on the unauthenticated surface — login, webhooks and brochure links —
  as a cheap layer in front of the existing per-account lockout and per-IP budget.
- A runtime identifier guard on the few dynamic column lists. Every user-supplied
  value already goes through a placeholder and every interpolated column name already
  comes from a fixed allowlist, but nothing enforced that; now a later edit that feeds
  request keys into a patch object fails loudly instead of opening a hole.
- GitHub Actions CI: typecheck, the full suite against a real MySQL 8 service
  container, and the production build.

- `e2e/ui.mjs` (`npm run e2e`), the browser smoke test, kept in the repository so the
  team can rerun it. It is idempotent: the owner's temporary password only works once,
  so the sign-in step falls back to the replaced password and skips the gate rather
  than failing on a second run.

**Verified**
- 328 tests green, and green again with no database reachable (59 skip cleanly).
- Clean install from an empty server: 4 migrations, 31 tables, seed, build, run.
- The compiled production build serves the API and the SPA from one origin.
- 13 browser steps pass, twice in a row against the same environment.
