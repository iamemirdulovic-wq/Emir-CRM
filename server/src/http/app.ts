import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { env } from '../config/env.js';
import { newId } from '../lib/ids.js';
import { logger } from '../lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { rateLimit } from './middleware/rate-limit.js';
import { clientIp, sessionTokenFrom } from './middleware/auth.js';
import { cspForIndex } from './csp.js';
import { authRouter } from './routes/auth.js';
import { setupRouter } from './routes/setup.js';
import { publicLeadsRouter } from './routes/public-leads.js';
import { notificationsRouter } from './routes/notifications.js';
import { addLeadRouter } from './routes/add-lead.js';
import { myLeadsRouter } from './routes/my-leads.js';
import { v2Router } from './routes/v2.js';
import { callResultsRouter } from './routes/call-results.js';
import { notesRouter } from './routes/notes.js';
import { webhookRouter } from './routes/webhooks.js';
import { contactsRouter } from './routes/contacts.js';
import { pipelineRouter } from './routes/pipeline.js';
import { inboxRouter } from './routes/inbox.js';
import { usersRouter } from './routes/users.js';
import { attendanceRouter } from './routes/attendance.js';
import { projectsRouter } from './routes/projects.js';
import { libraryRouter } from './routes/library.js';
import { aiRouter } from './routes/ai.js';
import { templatesRouter } from './routes/templates.js';
import { reportsRouter } from './routes/reports.js';
import { tasksRouter } from './routes/tasks.js';
import { automationsRouter } from './routes/automations.js';
import { importsRouter } from './routes/imports.js';
import { noteNamesRouter } from './routes/note-names.js';
import { listsRouter } from './routes/lists.js';
import { campaignsRouter } from './routes/campaigns.js';
import { incomingRouter } from './routes/incoming.js';
import { teamsRouter } from './routes/teams.js';
import { brochureRouter } from './routes/brochure.js';
import { offersRouter } from './routes/offers.js';
import { integrationsRouter } from './routes/integrations.js';
import { startHeartbeat } from '../realtime/hub.js';
import { emailRouter } from './routes/email.js';
import { emailPublicRouter } from './routes/email-public.js';
import { activityRouter } from './routes/activity.js';
import { profilesRouter, publicProfileRouter } from './routes/profiles.js';
import { cardRouter } from './routes/card.js';
import { wallRouter } from './routes/wall.js';
import { searchRouter } from './routes/search.js';
import { companyRouter } from './routes/company.js';
import { prefsRouter } from './routes/prefs.js';
import { onboardingRouter } from './routes/onboarding.js';
import { backupOpsRouter } from './routes/backup-ops.js';

/**
 * Webhook routes need the exact bytes that were signed, so we stash the raw
 * body while JSON parsing.
 */
const rawBodySaver = (req: Request, _res: Response, buf: Buffer): void => {
  if (buf?.length) req.rawBody = Buffer.from(buf);
};

export function createApp(): Express {
  const app = express();
  const cfg = env();

  if (cfg.TRUST_PROXY) app.set('trust proxy', true);
  app.disable('x-powered-by');

  /*
   * The app shell is served from this process, so the security headers have to
   * come from here too — there is no CDN or edge in front of it on Hostinger.
   */
  const webDist = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'web', 'dist');
  const indexPath = join(webDist, 'index.html');
  const csp = cspForIndex(existsSync(indexPath) ? indexPath : null);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      /*
       * Six months, so a stray plain-http link cannot downgrade a session.
       *
       * Gated on the environment, never on COOKIE_SECURE: helmet sends HSTS by
       * default, so keying it to a flag that is off by default would *remove*
       * the header from exactly the deployment that needs it most — an HTTPS
       * site whose session cookie is not marked Secure. Off in development,
       * where a pin on localhost outlives the reason for it.
       */
      hsts: cfg.NODE_ENV === 'production' ? { maxAge: 15552000, includeSubDomains: true } : false,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    next();
  });

  app.use(express.json({ limit: '2mb', verify: rawBodySaver }));
  app.use(express.urlencoded({ extended: true, limit: '1mb', verify: rawBodySaver }));
  app.use(cookieParser());

  app.use((req, res, next) => {
    req.requestId = newId();
    res.setHeader('x-request-id', req.requestId);
    const startedAt = Date.now();
    res.on('finish', () => {
      const durationMs = Date.now() - startedAt;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'debug';
      logger[level]('request', {
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs,
      });
    });
    next();
  });

  /*
   * Also the keep-alive target. Managed hosting idles an application that sees
   * no traffic, and an idled application is one whose follow-ups never fire, so
   * a scheduled ping here is part of the deployment rather than a nicety. It
   * reports where the worker is running so that ping can tell.
   */
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'emir-crm',
      time: new Date().toISOString(),
      worker: cfg.WORKER_ENABLED ? (cfg.WORKER_IN_PROCESS ? 'in-process' : 'separate') : 'off',
    });
  });

  /*
   * Rate limits on the unauthenticated surface. Login also has a per-account
   * lockout and a per-IP failure budget in the database; this is the cheap
   * outer layer that sheds a flood before it reaches MySQL.
   */
  app.use('/api/auth/login', rateLimit({ max: 20, windowMs: 5 * 60 * 1000, message: 'Too many sign-in attempts. Please wait a few minutes.' }));
  // Meta bursts hard on retry; generous, but bounded.
  app.use('/webhooks', rateLimit({ max: 600, windowMs: 60 * 1000 }));
  // The same budget on the /api alias below. Without this line the alias is an
  // unauthenticated endpoint with no ceiling, which is the whole reason the
  // limit on the line above exists.
  app.use('/api/webhooks', rateLimit({ max: 600, windowMs: 60 * 1000 }));
  app.use('/b', rateLimit({ max: 120, windowMs: 60 * 1000 }));

  // Unauthenticated by necessity, and only while the users table is empty.
  /*
   * The public form on homes.me. Tight limits: a real page produces a handful
   * of submissions a minute at most, and anything far above that is not a
   * buyer. Per address, because there is no session to go on.
   */
  app.use('/api/public', rateLimit({
    max: 10,
    windowMs: 60 * 1000,
    message: 'Too many submissions. Please wait a minute and try again.',
  }));
  app.use('/api/public', publicLeadsRouter);
  /* The script tag the website embeds, served from the same router. */
  app.use('/embed', publicLeadsRouter);

  /*
   * The off-site backup copier (deploy/backup-worker). Signed requests only,
   * no session: see routes/backup-ops.ts. A handful of calls a night.
   */
  app.use('/api/ops/backup', rateLimit({ max: 30, windowMs: 60 * 1000 }));
  app.use('/api/ops/backup', backupOpsRouter);

  app.use('/api/setup', setupRouter);
  app.use('/api/auth', authRouter);
  /*
   * An agent browsing leads, bounded. The number is far above a working day —
   * opening a lead, its thread and its tasks is several requests, and a
   * manager scrolling a board makes more — so this never gets in the way of
   * the job. It is here to stop a script walking the whole database through
   * the same endpoints an agent is allowed to use.
   */
  app.use(
    ['/api/contacts', '/api/lists'],
    rateLimit({
      max: 120,
      windowMs: 60 * 1000,
      /*
       * Per person, not per IP: the whole office shares one office IP, so an
       * IP bucket would have five agents sharing one allowance. This runs
       * before the router's own auth, so the session cookie is what
       * identifies them — hashed, so a live token is not left sitting in a
       * map in memory.
       */
      keyFor: (req) => {
        const token = sessionTokenFrom(req);
        if (!token) return clientIp(req) ?? 'unknown';
        return createHash('sha256').update(token).digest('hex').slice(0, 32);
      },
      message: 'That is a lot of requests at once. Give it a moment and try again.',
    }),
  );
  app.use('/api/contacts', contactsRouter);
  app.use('/api/pipeline', pipelineRouter);
  app.use('/api/inbox', inboxRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/projects', projectsRouter);
  /*
   * The library sits on its own path rather than under /api/projects: that
   * router is what the live WhatsApp replies read, and keeping the editing
   * surface separate means a change here cannot take the auto-replies down.
   */
  app.use('/api/library', libraryRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/templates', templatesRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/automations', automationsRouter);
  app.use('/api/imports', importsRouter);
  /* Read-only, owner and admin: the leads whose name is a note from an
     import file rather than a person. Its own address so the import wizard's
     router stays what it is. */
  app.use('/api/note-names', noteNamesRouter);
  app.use('/api/lists', listsRouter);
  app.use('/api/campaigns', campaignsRouter);
  app.use('/api/leads', addLeadRouter);
  app.use('/api/my-leads', myLeadsRouter);
  /* Two routers share `/api/v2`. Express tries them in this order and a
     router passes on any path it does not declare, so the call-result
     addresses are reachable without adding to a file three people are
     editing. Nothing here declares a path `v2Router` also declares. */
  app.use('/api/v2', callResultsRouter);
  app.use('/api/v2', v2Router);
  app.use('/api/email', emailRouter);
  app.use('/api/activity', activityRouter);
  /* The photo first, and unauthenticated: it is on a business card that
     clients open and in the signature of every client email, exactly like the
     company logo. The authenticated router below handles everything else, so
     the only thing reachable without a session is the image itself. */
  app.use('/api/profiles', publicProfileRouter);
  app.use('/api/profiles', profilesRouter);
  app.use('/api/wall', wallRouter);
  /* What the command palette asks: leads and projects, both fenced. */
  app.use('/api/search', searchRouter);
  app.use('/api/prefs', prefsRouter);
  app.use('/api/onboarding', onboardingRouter);
  /* The company as it introduces itself to a client. Its logo route is
     public, because it is in the footer of every email we send. */
  app.use('/api/company', companyRouter);
  /* The public business card: no login, no bundle, no session. */
  app.use('/', cardRouter);
  /* No login on these two: a client clicks the unsubscribe link and a
     provider posts the webhook. Both prove themselves by signature. */
  app.use('/', emailPublicRouter);
  app.use('/api/notes', notesRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/incoming', incomingRouter);
  app.use('/api/teams', teamsRouter);
  app.use('/api/offers', offersRouter);
  app.use('/api/integrations', integrationsRouter);
  app.use('/webhooks', webhookRouter);
  /*
   * The same webhooks under /api as well. Every other integration in this
   * system was given a /webhooks address, and property-investment.ae was
   * specified an /api/webhooks one; mounting both costs a line and means
   * neither side has to be told it used the wrong URL.
   */
  app.use('/api/webhooks', webhookRouter);
  // Public: leads open this straight from WhatsApp.
  app.use('/b', brochureRouter);

  // Keeps SSE connections alive through proxies that time out idle streams.
  startHeartbeat();

  /*
   * Serve the built SPA from the same origin as the API. That is what lets the
   * session cookie be httpOnly and SameSite=Lax without any CORS surface.
   * In development Vite proxies to this server instead.
   */
  if (existsSync(webDist)) {
    app.use(
      express.static(webDist, {
        index: false,
        setHeaders: (res, path) => {
          // Hashed asset filenames can be cached hard; index.html cannot.
          if (path.includes(`${'/assets/'}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );

    // Client-side routing: anything that is not an API or webhook path renders
    // the app shell.
    app.get(/^(?!\/(api|webhooks|b|health)\b).*/, (_req, res, next) => {
      if (!existsSync(indexPath)) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexPath);
    });
    logger.info('serving the web app', { from: webDist });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
