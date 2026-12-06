# What Emir needs to do

Things only you can do, because they need a password, a key or an account I
don't have. Everything else is built and working.

Each item says **why it matters** and **exactly what to click**. Do them in
order — the first three are the urgent ones.

---

## ✅ 0. Deploying — nothing to do, it already works

**This section used to say none of the work was live. That was wrong, and I am
leaving the correction here rather than quietly deleting it.**

Your CRM deploys itself. Hostinger's own GitHub integration is connected to
this repository and watches the branch, so every push is on the site in about
75 seconds with no key, no button and no step for you:

- **hPanel → Websites → mycrm.emirdulovic.com → Deployments**
- Connected with GitHub · Auto-deployment on
- Branch `claude/new-session-krd7bx`, root `./`, Node 20.x
- **Redeploy** on that page re-runs the last one if you ever need it

**What I got wrong.** The repository also contains a GitHub Actions deploy
(`.github/workflows/deploy.yml`) that fires on a branch called `main`. There is
no `main`, so it has never run — and I read that as "nothing has ever
deployed", when in truth Hostinger was doing it all along by a different
route. That workflow is unused and inert. Ignore it; it needs no SSH keys and
no repository secrets, because nothing uses it.

**What this means in practice:** anything I push is live immediately for
everybody on the team. There is no staging and no approval step. That is why
every change is tested before it is pushed.

---

## 🔴 1. Put in the Claude API key (do this first)

Homes AI runs on Claude, not Gemini, since 16 November. **The old Gemini key
`AQ.Ab8RN6JG…` was shown in a screenshot, so it is public — delete it at
https://aistudio.google.com/apikey and never use it again.** Nothing in the
CRM calls Gemini any more, so deleting it breaks nothing.

Then get the Claude key:

1. Go to **https://console.anthropic.com** and sign in
2. Add a payment card, then **API keys → Create key** → copy it (it starts
   `sk-ant-`). Like every key, it is shown once — do not paste it into a chat
3. Go to **hPanel → Websites → crm.homes.me → Advanced → Node.js**
4. In **Environment variables**, add `CLAUDE_API_KEY` and paste the value
5. Set `AI_PROVIDER` to `claude` — the key alone does not switch Homes AI on,
   and with `AI_PROVIDER` unset every AI feature stays off
6. Click **Save**, then **Restart**
7. Open **Settings → Homes AI** and press **Test the key**. It says *Working*
   or exactly what went wrong

You can skip the hosting panel entirely and just paste the key at
**Settings → Homes AI** instead — it is stored encrypted and never shown
again. A key set in the hosting panel always wins over that one.

---

## 🔴 2. Change the database password

The database password was also visible in a screenshot.

1. **hPanel → Databases → MySQL Databases**
2. Next to your database user, click **Change password**
3. Let it generate a strong one, and **copy it**
4. **hPanel → Websites → crm.homes.me → Advanced → Node.js → Environment variables**
5. Update `DB_PASSWORD` with the new password
6. **Save**, then **Restart**

⚠️ Do steps 2 and 5 within a minute of each other — between them the CRM
cannot reach the database.

---

## ✅ 3. Point the CRM at its new address — done

The CRM now lives at **crm.homes.me**, but it still tells Meta, Google and
your website to use the old address.

1. **hPanel → Websites → crm.homes.me → Advanced → Node.js → Environment variables**
2. Set `APP_URL` to exactly: `https://crm.homes.me`
3. **Save**, then **Restart**

Then update each of these five places. In every case you are replacing
`https://mycrm.emirdulovic.com` with `https://crm.homes.me` and keeping the
rest of the address the same.

| Where | Address to paste |
|---|---|
| Meta → your app → Webhooks → Page → `leadgen` | `https://crm.homes.me/webhooks/meta/leadgen` |
| Meta → WhatsApp → Configuration → Webhook | `https://crm.homes.me/webhooks/whatsapp` |
| Google Ads → Lead form → Webhook URL | `https://crm.homes.me/webhooks/google` |
| property-investment.ae → form settings | `https://crm.homes.me/api/webhooks/property-investment` |

Keep the old address `mycrm.emirdulovic.com` pointing at the CRM for now, so
anything you forget keeps working.

---

## 🟠 4. Make sure backups are running

The CRM now takes a backup of everything automatically, every time it starts,
just before it changes anything. You only need to check it is working.

1. **hPanel → Websites → crm.homes.me → Advanced → Node.js**
2. Click **Runtime logs**
3. Look for a line that starts `[start] backup` — it shows the file and its size

**If you instead see `⚠ NO BACKUP TAKEN`,** the dump tool is missing. Fix it:

1. **hPanel → Advanced → SSH Access** and connect
2. Run: `which mysqldump`
3. If nothing comes back, run: `sudo apt-get install -y mysql-client`
4. Restart the CRM from hPanel

**Where the backups are kept:** a folder called `crm-backups`, next to the CRM
folder on the server. The last 14 are kept.

**Nothing to do for the nightly copy (since Dec 7, 2026).** Every night at
2:00 AM the CRM also makes a locked copy of everything, and a separate service
on Cloudflare takes it off the server by 6:30 AM: one a day for two weeks, one
a week for two months. If a night's copy is missing, an email says so and why.
Nothing needs a password or a setting from you. `docs/BACKUPS.md` has the
detail, including how to restore.

---

## 🟠 5. Make sure the CRM is set to stay running

**Good news: there is no cron job to set up.** The 5-minute lead timer, the
reminders, the follow-up alerts and the imports all run inside the CRM itself.
As long as the app is running, they run.

That makes one setting important: the app must restart by itself if it ever
stops. Please check it:

1. **hPanel → Websites → crm.homes.me → Advanced → Node.js**
2. Check the app shows **Running**
3. In **Environment variables**, check `WORKER_IN_PROCESS` is `1`. **This is
   the one that matters most on this page.** Your hosting runs a single process
   per app, and the timers live inside a worker — with this off the CRM looks
   completely normal and silently never sends a welcome message, never fires a
   follow-up and never checks the 5-minute rule. If it is missing, add it as
   `1`, **Save**, **Restart**
4. If there is an **Application mode** setting, make sure it is **Production**
5. If there is an **Auto restart** or **Always on** switch, turn it **on**

**How to check it took, in your browser.** Open
**https://crm.homes.me/health** — it answers with one line of text. You want to
see `"worker":"in-process"`. If it says `"worker":"separate"` the timers are not
running, and step 3 is why. (`"off"` means `WORKER_ENABLED` has been set to 0.)
This is also the quickest way to tell whether the CRM is up at all, and it is
the page the deploy itself checks before it keeps a new release.

If the app is ever stopped for a while, nothing is lost. When it starts again
it catches up on the leads whose time ran out and sends you **one** summary
("7 leads bounced while the system was offline"), not seven separate alerts.

---

## 🟠 6. Fill in your company details, then re-submit the WhatsApp templates

**New:** the company's name, TRN, ORN, licence, address and logo are now
yours to set, in **Settings → Company**. They used to be written into the code,
so changing them needed me. They appear at the bottom of every WhatsApp
template, in the signature of every follow-up email, and on every offer and
business card.

1. Open the CRM → **Settings → Company**
2. Fill in the registered name, TRN, ORN, licence number and expiry, address,
   phone, WhatsApp, email and website
3. Drop your logo in on the right — PNG or JPG, under 2 MB
4. Press **Save the company details**

Anything missing or odd is listed under **Worth fixing** on the same screen.

**Then the templates.** Your company name changed to **Emigeo Homes Real
Estate**, and the 16 approved WhatsApp templates still say the old name.
Changing it in Settings updates what the CRM would submit next time — it
cannot change a template Meta has already approved, because Meta approves the
footer as part of the template.

1. **business.facebook.com → WhatsApp Manager → Message templates**
2. For each template, click **⋯ → Edit**, change the company name, **Submit**
3. Approval usually takes a few hours

Until they're approved, the old templates keep working — nothing breaks.

---

## 🟡 7. Connect email sending (needed for everything the CRM sends)

Until this is done the CRM sends nothing at all — not the "this lead is yours"
email to an agent, not the sign-in links, not a sales offer to a client. Each
of those fails quietly, which is why the Dashboard now lists them.

**We use Resend.** Brevo was the first choice and is still a fine service, but
its signup requires an SMS code to a mobile and the code never arrived on a
UAE number — a dead end with nothing on our side to fix. Resend needs no
phone. Free covers 3,000 emails a month, which is far more than ten agents
send.

The CRM talks to it over SMTP, not the API. That matters: client email can go
either way, but the CRM's own alerts only go over SMTP, so setting an API key
alone would leave every internal alert silently dead.

### 1. Sign up

**https://resend.com/signup** — sign in with Google or GitHub.

### 2. Prove `homes.me` is yours

This is the step that decides whether email lands in the inbox or in spam.
Skip it and nothing else matters.

1. **Domains → Add Domain** → `homes.me`
2. Resend shows three or four DNS records
3. Add each one exactly as shown **in Cloudflare**, not in Hostinger (see below)
4. Back in Resend, press **Verify**

DNS can take an hour. Usually minutes.

**Where homes.me's DNS actually lives.** Not in hPanel. homes.me sits at
Cloudflare, in the account `It@freedom.tm` (George's), zone
`c8e750298c491378ae40237a9295d1b0`, on the nameservers archer and paige
`.ns.cloudflare.com`. It is locked at Cloudflare Registrar until 28 Dec 2026
and cannot use other nameservers, so it cannot be moved to Hostinger either.

That means this one step needs either the Cloudflare login or George. Send him
the records Resend shows and ask him to add them to the homes.me zone; it is a
five minute job for whoever has access. Everything else in this section is
yours alone and needs nobody.

### 3. Make a key

**API Keys → Create API Key** → name it `CRM` → copy it. It starts with `re_`
and is shown once.

### 4. Tell the CRM

**hPanel → Websites → mycrm.emirdulovic.com → Advanced → Node.js → Environment
variables**, add:

- `SMTP_HOST` = `smtp.resend.com`
- `SMTP_PORT` = `587`
- `SMTP_USER` = `resend`
- `SMTP_PASSWORD` = *(the `re_…` key)*
- `MAIL_FROM` = `noreply@homes.me`
- `FEATURE_EMAIL_SENDING` = `true`

`SMTP_USER` is the literal word **resend** for every account — not your email
address. That is not a typo.

`MAIL_FROM` is the address the CRM's own alerts come from: "a lead arrived",
"this lead is yours", sign-in links, task reminders. Nobody should reply to
those, which is why it is a noreply address. **Client email is different and
is not affected.** An email an agent writes to a buyer goes from that agent's
own address so the client can reply to a person.

Then **Save**, then **Restart**.

### 5. Check it

In the CRM: **Settings → Health → Send me a test email**. It sends one email to
your own address and says plainly what happened — including the mail server's
own error if it failed, which is what tells you whether the key or the domain
is the problem.

If the test email lands in spam, the domain is not verified yet. Go back to
step 2.

---

## 🟡 8. Turn on phone alerts (Firebase)

So an agent gets the lead alert on their phone even when the CRM is closed.

This is seven values copied out of a free Firebase project. There is no key to
generate yourself — Firebase makes them, you paste them. **`docs/NOTIFICATIONS.md`
has the same steps with a table of exactly where each value sits in Firebase**;
this is the short version.

1. Create a free project at **https://console.firebase.google.com**
2. In it, add a **Web app** (the `</>` icon). Firebase shows you a snippet —
   from it you need `apiKey`, `appId` and `messagingSenderId`
3. **Project settings → Cloud Messaging → Web Push certificates →
   Generate key pair**, and copy the public key
4. **Project settings → Service accounts → Generate new private key**. A `.json`
   file downloads; open it and you need `client_email` and `private_key`
5. **hPanel → Websites → crm.homes.me → Advanced → Node.js → Environment
   variables**, add all seven:

   | Name | Where it came from |
   |---|---|
   | `FCM_PROJECT_ID` | Project ID |
   | `FCM_WEB_API_KEY` | `apiKey` from step 2 |
   | `FCM_WEB_APP_ID` | `appId` from step 2 |
   | `FCM_MESSAGING_SENDER_ID` | `messagingSenderId` from step 2 |
   | `FCM_VAPID_KEY` | the public key from step 3 |
   | `FCM_CLIENT_EMAIL` | `client_email` from the file in step 4 |
   | `FCM_PRIVATE_KEY` | `private_key` from that file — the whole thing, `-----BEGIN` to `-----END` |

6. **Save**, then **Restart**
7. **There is no step 7.** Earlier versions of this file said to add
   `crm.homes.me` under "Authorized domains". That was wrong and it sent Emir
   looking for a setting that does not apply. Authorized domains belongs to
   **Firebase Authentication**, which this CRM does not use — the login is our
   own email and password (see CLAUDE.md). Web push needs only the VAPID key
   and the service worker, and `web/src/lib/push.ts` imports
   `firebase/messaging` and nothing else. Six values and a restart is the
   whole job.

The first four are public by design — they ship to every phone that opens the
CRM. **`FCM_PRIVATE_KEY` is the real secret:** keep it off chat, screenshots and
the repository.

Until this is done, agents still get every alert — in the bell inside the CRM
and by email. Nothing is lost; it just will not light up a locked phone.

(There is a `scripts/make-vapid-keys.mjs` in the repo. It is for a different,
Firebase-free way of doing push that the CRM does not use. Ignore it — a key
pair from it would do nothing.)

---

## 🟡 9. Show which city agents log in from (optional — skip it)

For one column on the Team Activity report. Free, but it is a download and a
file on the server rather than a key you paste, so it is the one item here I'd
leave until everything else is running.

1. Sign up at **https://www.maxmind.com/en/geolite2/signup**
2. **Download Files → GeoLite2 City → Download GZIP**, and unzip it. Inside is
   a file called `GeoLite2-City.mmdb`
3. Put that file on the server — **hPanel → Files → File Manager** is the
   easiest way — somewhere beside the CRM folder, not inside it
4. **hPanel → Advanced → SSH Access**, connect, then run:
   `cd /home/USERNAME/domains/crm.homes.me/public_html && npm install maxmind`
5. **Environment variables**, add `MAXMIND_DB_PATH` = the full path to that
   `.mmdb` file
6. **Save**, then **Restart**

Without it, sign-ins are simply recorded without a city and every screen reads
naturally — no "Unknown", no gap. The report, the devices list and the alerts
all work exactly the same.

---

## 🟢 10. Switch attendance on (two minutes, in the office)

Nobody is asked to check in until you do this, so the Dashboard looks exactly
as it does today until you finish step 4.

**Do this sitting in the office, on the office Wi-Fi.**

1. **Settings → Attendance.** At the top it shows the address the CRM sees you
   arriving from right now
2. Press **Add this one**
3. Connect your laptop or phone to the **second office Wi-Fi**, reload the
   page, and press **Add this one** again. If the number is the same, both
   lines share one connection and once is enough
4. Tick **Ask everyone to check in**

That is it. From the next morning everyone sees a **I am here** button at the
top of their Dashboard, and you get the **Attendance** screen in the sidebar.

**Hours** are already set to yours — 10:00 to 19:00, Saturday 11:00 to 15:00,
Sunday closed, and someone counts as late after 10 minutes. All of it is on
that same page if you want to change it.

**If the address ever changes** — a router restart or a line change can do it,
and on an ordinary UAE broadband line it will eventually — people will suddenly
see *Working outside* instead of *I am here*. The fix is the same two taps:
open the page in the office and press **Add this one**. Delete the old number
with the ✕ beside it.

**What it is and is not.** It stops somebody tapping *I'm here* from home. It
is not a lock — a VPN into the office would still get through. Every check-in
records the address it came from, so a day that looks wrong can be checked.

---

## 🟡 11. Put the lead form on homes.me

So enquiries from your website land in the CRM automatically.

1. In the CRM: **Settings → Integrations → Website** and click **Copy snippet**
2. Send that snippet to whoever manages homes.me, and ask them to paste it on
   the contact page where the form should appear

The snippet carries its own key, so no one else can post leads into your CRM.

---

## ⚪ 12. Things that are built but switched off

These are finished and waiting for a key. Nothing is broken; agents don't see
them at all until they're on.

There is no on/off switch to flip for any of them — **each one turns itself on
the moment its keys are in the environment, and stays off and silent until
then.** That is deliberate: a switch that says "on" while the keys are missing
is how a CRM ends up showing an agent a welcome message that was never sent.

| Feature | Turns on when you set | Which needs |
|---|---|---|
| Meta lead ads | `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | Meta app review |
| Reporting lead quality back to Meta | `META_DATASET_ID`, `META_CAPI_ACCESS_TOKEN` | the same Meta app |
| Google lead forms | `GOOGLE_LEAD_FORM_KEY` | nothing — you choose the value |
| Google offline conversions | the five `GOOGLE_ADS_*` values | a Google Ads developer token |
| WhatsApp inside the CRM | `WHATSAPP_PROVIDER` = `cloud`, plus `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_ACCESS_TOKEN` | WhatsApp Business API approval |
| Homes AI | `AI_PROVIDER` = `claude`, plus `CLAUDE_API_KEY` | a paid Anthropic account |
| Client email and campaigns | see step 7 | a Brevo account |
| Phone alerts | see step 8 | a Firebase project |

Until WhatsApp is connected, the CRM records what it *would* have sent and
labels it **"Not sent — WhatsApp is not connected yet"**, so an agent is never
misled into thinking a lead has been contacted. (That behaviour is itself
deliberate and needs `ALLOW_FAKE_WHATSAPP` = `1`, which is how the live site
runs today.)

Emir AI also has a spending limit, `AI_MONTHLY_CAP_USD`, which starts at **5
dollars a month** and is checked before each request rather than after. Raise
it in the environment variables when you want more.

### Searching for a GIF on the team wall — not built

To be straight about this one, because it is the one thing from 4 November
that is not finished: an agent can **post** a GIF by picking the file, the
same way they post a photo, and it animates. What there is no button for is
**searching** a GIF library from inside the composer.

That needs a free account with Giphy or Tenor and an API key. I did not open
an account in your name. When you want it: make the account, put the key in
the hosting panel, and tell me — the search box is about an hour's work once
the key exists.

---

## One last thing — check nothing broke on 29 October

Between **17:22 and 19:01 on 29 Oct 2026**, a deployment I made may have taken
the CRM offline for about an hour and a half. Please check:

1. **hPanel → Websites → crm.homes.me → Advanced → Node.js → Runtime logs**
2. Scroll to that time and look for repeated errors

If agents reported the CRM being down that evening, that was the cause, and it
is fixed now. I'm sorry about it.
