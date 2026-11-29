import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { AUTH_COOKIE, currentUser, requireUser } from './auth';
import { botStats, collectBot, MAX_BODY as BOT_MAX_BODY } from './bots';
import { handleEvent } from './collect';
import { rememberOwnerDevice } from './owner';
import { forgetSite, type AppEnv, type Site } from './env';
import { convertForeignPayments } from './fx';
import { passwordsMatch, randomId, signToken } from './lib/crypto';
import { mcpOther, mcpPost } from './mcp';
import { authorizePage, authorizeSubmit, authServerMetadata, protectedResourceMetadata, registerClient, revoke, token } from './oauth';
import { createPersonalToken, listTokens, revokeGrant } from './tokens';
import { handleDodoWebhook, handleGoalApi, handlePaymentApi, handlePolarWebhook, handleStripeWebhook, importPolarOrders, learnDodoProducts, rematchPayments, syncAllPolar } from './payments';
import { breakdown, customers, funnel, makeCtx, overview, realtime, sparklines, visitorProfile, visitors, type FunnelStep } from './stats';

const app = new Hono<AppEnv>();
const AUTH_DAYS = 30;
const MAX_FAILURES = 10;
const LOCKOUT_MS = 15 * 60_000;

// Basic hardening for everything the Worker answers (API and app pages). Static files get the same headers
// from public/_headers. The tracking script and endpoint stay embeddable on any site.
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  const path = c.req.path;
  if (path.startsWith('/api/') || path.startsWith('/rt/') || path === '/mcp' || path.startsWith('/oauth/')) {
    // Stats, settings and secrets must never sit in a shared or browser cache.
    if (path !== '/api/event' && path !== '/rt/event' && path !== '/rt/script.js' && !c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store');
    }
  } else {
    // The dashboard can't be framed by another site (clickjacking).
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  }
});

// ---------- public: tracking, webhooks, server-side API

app.use('/api/event', cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'], maxAge: 86400 }));
app.post('/api/event', handleEvent);
app.post('/api/webhooks/dodo/:siteId', handleDodoWebhook);
app.post('/api/webhooks/polar/:siteId', handlePolarWebhook);
app.post('/api/webhooks/stripe/:siteId', handleStripeWebhook);
app.post('/api/v1/payments', handlePaymentApi);
app.post('/api/v1/goals', handleGoalApi);
// Crawler requests reported by the site's own server (most crawlers never run JavaScript).
app.post('/api/v1/bots', bodyLimit({ maxSize: BOT_MAX_BODY, onError: (c) => c.json({ error: 'Payload too large' }, 413) }), collectBot);

// ---------- AI assistants: MCP server and the OAuth flow that hands out its tokens
// Bearer tokens only (no cookies), so any origin may call these: browser-based MCP clients need CORS.

const aiCors = cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'Mcp-Protocol-Version', 'Mcp-Session-Id', 'Last-Event-ID'],
  exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
  maxAge: 86400,
});
app.use('/mcp', aiCors);
app.use('/.well-known/*', aiCors);
for (const p of ['/oauth/token', '/oauth/register', '/oauth/revoke']) app.use(p, aiCors);

app.post('/mcp', mcpPost);
app.on(['GET', 'DELETE', 'PUT', 'PATCH'], '/mcp', mcpOther);
// Some clients append the resource path to the well-known URLs (RFC 9728 / RFC 8414 path forms).
app.get('/.well-known/oauth-protected-resource', protectedResourceMetadata);
app.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata);
app.get('/.well-known/oauth-authorization-server', authServerMetadata);
app.get('/.well-known/oauth-authorization-server/mcp', authServerMetadata);
app.get('/.well-known/openid-configuration', authServerMetadata);
app.post('/oauth/register', registerClient);
app.get('/oauth/authorize', authorizePage);
app.post('/oauth/authorize', authorizeSubmit);
app.post('/oauth/token', token);
app.post('/oauth/revoke', revoke);

// Personal tokens and connected apps, managed from the dashboard.
app.use('/api/tokens', requireUser);
app.use('/api/tokens/*', requireUser);
app.get('/api/tokens', listTokens);
app.post('/api/tokens', createPersonalToken);
app.delete('/api/tokens/:id', revokeGrant);

// The same script and endpoint under /rt/, for serving RevTrail from your own site through a route
// (e.g. example.com/rt/*), so ad blockers and a Content-Security-Policy see first-party requests.
app.post('/rt/event', handleEvent);
// Responses from ASSETS have immutable headers; copying them lets the hardening middleware add its own.
const asset = async (res: Promise<Response>) => {
  const r = await res;
  return new Response(r.body, r);
};
app.get('/rt/script.js', (c) => asset(c.env.ASSETS.fetch(new Request(new URL('/js/script.js', c.req.url), c.req.raw))));

// ---------- login

async function isLoggedIn(c: Context<AppEnv>) {
  return !!(await currentUser(c));
}

app.post('/api/auth/login', async (c) => {
  if (!c.env.ADMIN_PASSWORD || !c.env.SESSION_SECRET) {
    return c.json({ error: 'Set ADMIN_PASSWORD and SESSION_SECRET (see README).' }, 500);
  }
  // Lock an IP out after too many wrong passwords, so a public dashboard can't be brute-forced. The attempt
  // is recorded and counted in one atomic batch BEFORE the password is checked: checking first and recording
  // afterwards would let a burst of parallel guesses all slip under the limit.
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  const now = Date.now();
  const [, , attempts] = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM login_failures WHERE ts < ?').bind(now - LOCKOUT_MS),
    c.env.DB.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(ip, now),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?').bind(ip, now - LOCKOUT_MS),
  ]);
  if (((attempts.results[0] as { n: number } | undefined)?.n ?? 0) > MAX_FAILURES) {
    return c.json({ error: 'Too many wrong attempts. Try again in 15 minutes.' }, 429);
  }
  const { password } = await c.req.json<{ password?: string }>().catch(() => ({ password: undefined }));
  if (!password || !(await passwordsMatch(password, c.env.ADMIN_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 500));
    return c.json({ error: 'Wrong password' }, 401);
  }
  await c.env.DB.prepare('DELETE FROM login_failures WHERE ip = ?').bind(ip).run();
  const expires = Date.now() + AUTH_DAYS * 86_400_000;
  setCookie(c, AUTH_COOKIE, await signToken(c.env.SESSION_SECRET, `admin.${expires}`), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: AUTH_DAYS * 86_400,
  });
  return c.json({ ok: true });
});

app.post('/api/auth/logout', (c) => {
  deleteCookie(c, AUTH_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/auth/me', async (c) => {
  const loggedIn = await isLoggedIn(c);
  if (loggedIn) c.executionCtx.waitUntil(rememberOwnerDevice(c).catch(() => {}));
  return c.json({ loggedIn });
});

// ---------- dashboard API (login required)

const requireAuth = async (c: Context<AppEnv>, next: Next) => {
  if (!(await isLoggedIn(c))) return c.json({ error: 'unauthorized' }, 401);
  await next();
};
app.use('/api/sites', requireAuth);
app.use('/api/sites/*', requireAuth);

const loadSite = async (c: Context<AppEnv>, next: Next) => {
  const site = await c.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(c.req.param('id')).first<Site>();
  if (!site) return c.json({ error: 'site not found' }, 404);
  c.set('site', site);
  await next();
};
app.use('/api/sites/:id', loadSite);
app.use('/api/sites/:id/*', loadSite);

function cleanDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
}

function validTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const mask = (secret: string | null | undefined) => (secret ? '••••••••' : null);
const publicSite = (s: Site) => ({
  ...s,
  dodo_webhook_secret: mask(s.dodo_webhook_secret),
  polar_webhook_secret: mask(s.polar_webhook_secret),
  stripe_webhook_secret: mask(s.stripe_webhook_secret),
  polar_access_token: mask(s.polar_access_token),
});

app.get('/api/sites', async (c) => {
  const now = Date.now();
  const [sites, stats] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM sites ORDER BY created_at'),
    c.env.DB.prepare(
      `SELECT site_id, COUNT(DISTINCT visitor_id) AS visitors,
              COUNT(DISTINCT CASE WHEN last_seen_at > ? THEN visitor_id END) AS online
       FROM sessions WHERE bot IS NULL AND started_at > ? GROUP BY site_id`,
    ).bind(now - 5 * 60_000, now - 86_400_000),
  ]);
  const by = new Map((stats.results as any[]).map((r) => [r.site_id, r]));
  return c.json(
    (sites.results as unknown as Site[]).map((s) => ({
      ...publicSite(s),
      visitors24h: by.get(s.id)?.visitors ?? 0,
      online: by.get(s.id)?.online ?? 0,
    })),
  );
});

// Every site's totals and sparkline for the all-websites view.
app.use('/api/sites-overview', requireAuth);
app.get('/api/sites-overview', async (c) => {
  const rows = await c.env.DB.prepare('SELECT id FROM sites').all<{ id: string }>();
  return c.json(await sparklines(c.env.DB, rows.results.map((r) => r.id), c.req.query('period') ?? '30d'));
});

app.post('/api/sites', async (c) => {
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const domain = cleanDomain(b.domain ?? '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return c.json({ error: 'Enter a domain like example.com' }, 400);
  if (b.timezone && !validTimezone(b.timezone)) return c.json({ error: 'Unknown timezone' }, 400);
  const tz = b.timezone || 'UTC';
  const site: Site = {
    id: randomId(8),
    name: (b.name || domain).slice(0, 100),
    domain,
    timezone: tz,
    currency: (b.currency || 'USD').toUpperCase().slice(0, 3),
    api_key: 'rt_' + randomId(16),
    dodo_webhook_secret: null,
    polar_webhook_secret: null,
    polar_access_token: null,
    polar_synced_at: null,
    created_at: Date.now(),
  };
  await c.env.DB.prepare(
    'INSERT INTO sites (id, name, domain, timezone, currency, api_key, dodo_webhook_secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(site.id, site.name, site.domain, site.timezone, site.currency, site.api_key, null, site.created_at)
    .run();
  return c.json(publicSite(site));
});

app.get('/api/sites/:id', (c) => c.json(publicSite(c.get('site'))));

app.patch('/api/sites/:id', async (c) => {
  const site = c.get('site');
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const next = { ...site };
  if (typeof b.name === 'string' && b.name.trim()) next.name = b.name.trim().slice(0, 100);
  if (typeof b.domain === 'string') {
    const d = cleanDomain(b.domain);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return c.json({ error: 'Enter a domain like example.com' }, 400);
    next.domain = d;
  }
  if (typeof b.timezone === 'string') {
    if (!validTimezone(b.timezone)) return c.json({ error: 'Unknown timezone' }, 400);
    next.timezone = b.timezone;
  }
  if (typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency)) next.currency = b.currency.toUpperCase();
  if (typeof b.dodo_webhook_secret === 'string' && !b.dodo_webhook_secret.includes('•')) {
    next.dodo_webhook_secret = b.dodo_webhook_secret.trim() || null;
  }
  if (typeof b.polar_webhook_secret === 'string' && !b.polar_webhook_secret.includes('•')) {
    next.polar_webhook_secret = b.polar_webhook_secret.trim() || null;
  }
  if (typeof b.stripe_webhook_secret === 'string' && !b.stripe_webhook_secret.includes('•')) {
    next.stripe_webhook_secret = b.stripe_webhook_secret.trim() || null;
  }
  const newToken = typeof b.polar_access_token === 'string' && !b.polar_access_token.includes('•');
  if (newToken) next.polar_access_token = b.polar_access_token!.trim() || null;
  await c.env.DB.prepare(
    'UPDATE sites SET name = ?, domain = ?, timezone = ?, currency = ?, dodo_webhook_secret = ?, polar_webhook_secret = ?, polar_access_token = ?, stripe_webhook_secret = ? WHERE id = ?',
  )
    .bind(
      next.name,
      next.domain,
      next.timezone,
      next.currency,
      next.dodo_webhook_secret,
      next.polar_webhook_secret,
      next.polar_access_token,
      next.stripe_webhook_secret ?? null,
      site.id,
    )
    .run();
  forgetSite(site.id);
  // Revenue is stored in the site's currency, so a new currency converts what's already there.
  if (next.currency !== site.currency) c.executionCtx.waitUntil(convertForeignPayments(c.env.DB, next).catch(() => 0));
  // A new token imports past orders straight away, so earlier revenue shows up without another click.
  if (newToken && next.polar_access_token) {
    try {
      const imported = await importPolarOrders(c.env.DB, next);
      return c.json({ ...publicSite({ ...next, polar_synced_at: imported.synced_at }), imported });
    } catch (e) {
      return c.json({ ...publicSite(next), import_error: (e as Error).message });
    }
  }
  return c.json(publicSite(next));
});

app.post('/api/sites/:id/rotate-key', async (c) => {
  const key = 'rt_' + randomId(16);
  await c.env.DB.prepare('UPDATE sites SET api_key = ? WHERE id = ?').bind(key, c.get('site').id).run();
  return c.json({ api_key: key });
});

app.delete('/api/sites/:id', async (c) => {
  const id = c.get('site').id;
  await c.env.DB.batch(
    // Everything stored for the site, including crawler requests and payment routing records.
    ['events', 'sessions', 'visitors', 'payments', 'funnels', 'payment_claims', 'pending_payments', 'dodo_products', 'bot_hits'].map((t) =>
      c.env.DB.prepare(`DELETE FROM ${t} WHERE site_id = ?`).bind(id),
    ).concat(c.env.DB.prepare('DELETE FROM sites WHERE id = ?').bind(id)),
  );
  forgetSite(id);
  return c.json({ ok: true });
});

// ---------- stats

app.get('/api/sites/:id/overview', async (c) => {
  // Payments recorded before conversion existed, or while exchange rates were unreachable.
  await convertForeignPayments(c.env.DB, c.get('site')).catch(() => 0);
  return c.json(await overview(makeCtx(c)));
});

// Crawler requests reported by the site's server.
app.get('/api/sites/:id/bots', botStats);

app.get('/api/sites/:id/realtime', async (c) => c.json(await realtime(c.env.DB, c.get('site'))));
app.get('/api/sites/:id/breakdown', async (c) => {
  try {
    return c.json(await breakdown(makeCtx(c), c.req.query('dim') ?? 'source', Number(c.req.query('limit')) || 100));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

app.post('/api/sites/:id/import/polar', async (c) => {
  try {
    return c.json(await importPolarOrders(c.env.DB, c.get('site')));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});
// Dodo payments that couldn't be placed on a site yet, grouped by product.
app.get('/api/sites/:id/pending-payments', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT product_id, COUNT(*) AS count, SUM(json_extract(payload, '$.amount')) AS amount, MAX(json_extract(payload, '$.currency')) AS currency
     FROM pending_payments WHERE site_id = ? GROUP BY product_id ORDER BY MAX(ts) DESC`,
  )
    .bind(c.get('site').id)
    .all();
  return c.json(r.results);
});
app.post('/api/sites/:id/pending-payments', async (c) => {
  const b = await c.req.json<{ product_id?: string }>().catch(() => ({}) as { product_id?: string });
  if (!b.product_id || !/^pdt_[\w-]+$/.test(b.product_id)) return c.json({ error: 'product_id is required' }, 400);
  await learnDodoProducts(c.env.DB, c.get('site'), [b.product_id]);
  return c.json({ ok: true });
});
app.post('/api/sites/:id/rematch', async (c) => c.json(await rematchPayments(c.env.DB, c.get('site'))));
app.get('/api/sites/:id/customers', async (c) => c.json(await customers(makeCtx(c))));
app.get('/api/sites/:id/visitors', async (c) => c.json(await visitors(makeCtx(c))));
app.get('/api/sites/:id/visitors/:vid', async (c) =>
  c.json(await visitorProfile(c.env.DB, c.get('site'), c.req.param('vid'))),
);

app.get('/api/sites/:id/funnels', async (c) => {
  const res = await c.env.DB.prepare('SELECT * FROM funnels WHERE site_id = ? ORDER BY created_at').bind(c.get('site').id).all();
  return c.json(res.results.map((f: any) => ({ ...f, steps: JSON.parse(f.steps) })));
});

app.post('/api/sites/:id/funnels', async (c) => {
  const b = await c.req.json<{ name?: string; steps?: FunnelStep[] }>().catch(() => ({}) as { name?: string; steps?: FunnelStep[] });
  const steps = (b.steps ?? [])
    .filter((s) => (s.type === 'page' || s.type === 'goal') && typeof s.value === 'string' && s.value.trim())
    .slice(0, 10)
    .map((s) => ({ type: s.type, value: s.value.trim().slice(0, 200) }));
  if (!b.name?.trim() || steps.length < 2) return c.json({ error: 'A funnel needs a name and at least 2 steps' }, 400);
  const id = randomId(8);
  await c.env.DB.prepare('INSERT INTO funnels (id, site_id, name, steps, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, c.get('site').id, b.name.trim().slice(0, 100), JSON.stringify(steps), Date.now())
    .run();
  return c.json({ id, name: b.name.trim(), steps });
});

app.delete('/api/sites/:id/funnels/:fid', async (c) => {
  await c.env.DB.prepare('DELETE FROM funnels WHERE id = ? AND site_id = ?').bind(c.req.param('fid'), c.get('site').id).run();
  return c.json({ ok: true });
});

app.get('/api/sites/:id/funnels/:fid/stats', async (c) => {
  const f = await c.env.DB.prepare('SELECT * FROM funnels WHERE id = ? AND site_id = ?')
    .bind(c.req.param('fid'), c.get('site').id)
    .first<{ steps: string }>();
  if (!f) return c.json({ error: 'funnel not found' }, 404);
  return c.json(await funnel(makeCtx(c), JSON.parse(f.steps)));
});

app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

// Unexpected failures answer in JSON so the dashboard can say what went wrong. The common one on the free
// plan is D1's daily row-read limit: every query fails until it resets at midnight UTC.
app.onError((err, c) => {
  console.error(err);
  if (/daily row (read|write) limit/i.test(err.message)) {
    return c.json({ error: "The database hit Cloudflare's free daily limit. It resets at 00:00 UTC, or upgrade to Workers Paid." }, 503);
  }
  return c.json({ error: 'Something went wrong. Try again in a moment.' }, 500);
});

// Everything else is the dashboard (static files).
app.all('*', (c) => asset(c.env.ASSETS.fetch(c.req.raw)));

export default {
  fetch: app.fetch,
  // Daily (wrangler triggers.crons): pull Polar orders the webhook missed.
  async scheduled(_event: ScheduledController, env: AppEnv['Bindings'], ctx: ExecutionContext) {
    ctx.waitUntil(syncAllPolar(env.DB));
  },
} satisfies ExportedHandler<AppEnv['Bindings']>;
