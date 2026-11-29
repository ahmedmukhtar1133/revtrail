<img src="docs/logo.svg" width="64" height="64" alt="RevTrail logo">

# RevTrail

**Open-source, cookieless revenue analytics. See which tweet, article, search or AI answer actually made you money.**

RevTrail is a self-hosted DataFast alternative for indie hackers and small SaaS teams. It tracks visitors like Plausible or
Umami, then links every payment from **Polar**, **Dodo Payments** or **Stripe** to the visit that brought the buyer, so your dashboard shows
revenue by source, not just traffic. It sets no cookies, needs no consent banner, and runs free on your own Cloudflare account.

![RevTrail dashboard: visitors and revenue over time, revenue by channel, pages, countries and a customer journey list](docs/dashboard.png)

## Why RevTrail

| | RevTrail | DataFast | Plausible | Umami | Google Analytics |
| --- | --- | --- | --- | --- | --- |
| Revenue by traffic source | Yes | Yes | Revenue goals (custom events) | Revenue report (custom events) | Ecommerce setup |
| Polar integration | Built in | Yes | No (send events yourself) | No (send events yourself) | No |
| Dodo Payments integration | Built in | Yes | No (send events yourself) | No (send events yourself) | No |
| Stripe integration | Built in | Yes | No (send events yourself) | No (send events yourself) | Ecommerce setup |
| Live visitor map | Yes | Yes | No | No | Realtime report |
| Cookies / consent banner | None | Cookies | None | None | Cookies, banner |
| Open source | MIT | No | AGPL | MIT | No |
| Hosting cost | Free (Cloudflare free plan) | Paid | Paid, or your server | Paid, or your server | Free |
| Your data stays on your account | Yes | No | Self-hosted only | Self-hosted only | No |

## What you get

- **Revenue first:** visitors, revenue, conversion rate, revenue per visitor, bounce rate, session time and who is online now,
  each compared with the previous period.
- **Where buyers come from:** channel, referrer (X, Google, ChatGPT, Perplexity, Reddit, Hacker News...), campaign and keyword
  from `utm_*` tags, and short `?ref=` tags.
- **Who paid:** a Journey list of every customer with their source, amount and time to convert, plus each visitor's full
  timeline: visit, pages, clicks, payment.
- **Location and tech:** country, region, city, browser, OS and device.
- **Behaviour:** pages, entry pages, outbound clicks, button clicks and custom goals, and funnels.
- **Filters everywhere:** click any row to filter the whole dashboard, for example "only visitors from the launch tweet".
- **Live map:** press `M` for a real-time globe of who is on the site, with a feed of pages, goals and payments as they
  happen.
- **Several websites, one login,** each with a traffic and revenue sparkline on the overview page.
- **Your own visits don't count:** any browser you opened the dashboard in is left out of the stats.
- **Remembers your view:** period, filters and tabs stay as you left them.
- **AI install prompt:** each site's settings page has a prompt you paste into Claude Code or Cursor to install tracking and
  checkout attribution in your codebase.
- **Ask your AI about it:** RevTrail is an MCP server, so Claude, ChatGPT and Cursor can read your stats and revenue
  (read-only).
- **Crawler traffic:** see which AI and search crawlers read which pages, reported from your own server.
- **One currency:** payments in other currencies are converted to the site's currency at the day's rate.
- **Light and dark,** and a dashboard that works on a phone.

## Privacy: no cookies, no banner

RevTrail stores nothing in your visitors' browsers. The server recognises a visitor by a keyed hash of the site, their IP
address and their browser's user agent. The key is random and changes every calendar month; old keys are deleted, so last
month's visitor ids can no longer be linked to anyone, and the IP address itself is never stored. A visit ends after 30
minutes without activity. IPv6 addresses count by their /64 prefix, because browsers change the rest of the address from
one connection to the next.

An IP address can also change in the middle of a visit (a phone moving from Wi-Fi to mobile data, or a VPN). Two hints keep
the visit together: the tracker sends back the visit id it got for the current page, held in page memory, and a click to
another page of your site continues the one visit that just left that page with the same browser and city. If two visits
match, RevTrail starts a new visit, so two people are never merged.

The tracking script keeps the visitor id in memory only, to tag checkout links on the page. Personal data in URLs, such as
`?email=` on a thank-you page, is stripped in the browser before anything is sent.

What this means in practice: a buyer who clicked your tweet and paid within the same month is credited to the tweet; one who
comes back after the month turns is counted as a new visitor. Payments are still recorded either way.

For the live map, a visit stores the city-level coordinates Cloudflare provides, rounded to about 1 km. To leave out your
own visits, RevTrail keeps a keyed hash of the IP address and browser you use the dashboard from, for 30 days.

## Deploy for free (about 10 minutes)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up), [Node.js 20+](https://nodejs.org) and Git.

```bash
git clone https://github.com/ahmedmukhtar1133/revtrail.git
cd revtrail
npm install
npx wrangler login
npx wrangler d1 create revtrail          # copy the printed database_id into wrangler.jsonc
npx wrangler secret put ADMIN_PASSWORD   # the dashboard password
npx wrangler secret put SESSION_SECRET   # any long random text: openssl rand -hex 32
npm run deploy
```

`npm run deploy` builds the dashboard, creates the database tables and deploys. Open the printed URL, log in, add your website
and copy its script tag. To use your own domain, such as `analytics.example.com`, add it in Cloudflare under Workers & Pages,
revtrail, Settings, Domains & Routes.

**Updating later:** `git pull && npm run deploy` (keep your `database_id` edit in `wrangler.jsonc`).

### What the Cloudflare free plan covers

| Free limit | What it means here |
| --- | --- |
| 100,000 Worker requests a day | About 100k tracked events a day across all sites |
| 100,000 D1 rows written a day | About 10k pageviews a day |
| 5 million D1 rows read a day | Hundreds of dashboard loads a day at 10k visitors a month |
| 5 GB D1 storage | Years of data at side-project traffic |

If you outgrow it, Cloudflare's Workers Paid plan is $5 a month.

## Install the script

```html
<script defer data-website-id="SITE_ID" src="https://YOUR-REVTRAIL-HOST/js/script.js"></script>
```

- **Goals:** `<button data-rt-goal="signup_click">`, or `window.revtrail('goal', 'signup', { plan: 'pro' })`
- **Identify signed-in users:** `window.revtrail('identify', { user_id, email, name })`
- **Ignore your own visits:** open `https://yoursite.com/?rt_ignore=true` once in each browser you use
- **Single-page apps** (Next.js, React Router, Astro view transitions) are tracked automatically
- **Ad blockers:** serve the script and the `/api/event` endpoint from your own domain (a Cloudflare route or a framework
  rewrite) and point `data-api` at it. Settings shows how.

## Revenue attribution with Polar

1. In Polar, Settings, Webhooks, add `https://YOUR-HOST/api/webhooks/polar/SITE_ID` (format Raw) and subscribe to `order.paid`
   and `order.refunded`. Paste the webhook secret into the site's settings in RevTrail.
2. That's it for checkout links on your pages: the script adds the visitor to every Polar checkout link as `reference_id`,
   which Polar keeps on the checkout. For checkouts you create in code, send `window.revtrail.attribution().rt_visitor_id`
   to your server and set it as `metadata.reference_id`.
3. Recommended: set the checkout's success URL to a page on your site with the checkout id, such as
   `https://yoursite.com/thanks?checkout_id={CHECKOUT_ID}`. A visit to it links the order to the exact visitor even when the
   reference is lost.
4. Import past orders: create a Polar organization access token with the `orders:read` scope and paste it into the site's
   settings. Orders from before the webhook was connected are imported at once, and a daily cron picks up any order or refund
   the webhook missed. Imported orders go through the same matching, so ones that predate the script stay unattributed.

Revenue is the order's net amount: Polar is the merchant of record and pays the tax, so tax is not your revenue. Refunds are
subtracted, and subscription renewals are recognised.

## Revenue attribution with Dodo Payments

1. In Dodo, Developer, Webhooks, add `https://YOUR-HOST/api/webhooks/dodo/SITE_ID` and subscribe to `payment.succeeded` and
   `refund.succeeded`. Paste the signing secret into the site's settings.
2. Dodo payment links on your pages are tagged automatically. For checkout sessions created in code, send
   `window.revtrail.attribution().rt_visitor_id` to your server and add it to the session's metadata as `rt_visitor_id`.
3. Recommended: set the return URL to a page on your site; Dodo adds `?payment_id=` to it, which links the payment to the
   visitor even without metadata.

Dodo sends every payment in an account to every webhook. When one Dodo account sells on several of your sites, RevTrail
learns which product belongs to which site from the checkout links on each site's pages and from returning buyers. A payment
for a product it can't place yet waits in that site's settings, where one click counts it.

## Revenue attribution with Stripe

1. In Stripe, Developers, Webhooks, add `https://YOUR-HOST/api/webhooks/stripe/SITE_ID` and select
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid` and `charge.refunded`. Paste the
   signing secret into the site's settings.
2. Stripe payment links (`buy.stripe.com`) on your pages are tagged automatically with `client_reference_id`. For Checkout
   Sessions created in code, send `window.revtrail.attribution().rt_visitor_id` to your server and add it to the session's
   metadata as `rt_visitor_id`.
3. Recommended: end the success URL with `?session_id={CHECKOUT_SESSION_ID}`, which links the payment to the visitor even
   without metadata. Subscription renewals arrive as `invoice.paid` and are counted as renewals.

## Any other payment provider

Send payments from your backend with the site's API key:

```bash
curl -X POST https://YOUR-HOST/api/v1/payments -H "Authorization: Bearer rt_..." -H "Content-Type: application/json" \
  -d '{"transaction_id":"txn_1","amount":29.99,"currency":"USD","visitor_id":"<window.revtrail.attribution().rt_visitor_id>","email":"jane@acme.com"}'
```

## How a payment finds its visitor

A payment is credited to the buyer's last visit that came from a real source (last non-direct touch), so "clicked a tweet,
came back directly a week later and paid" is credited to the tweet. RevTrail tries, in order:

1. The visitor id carried by the checkout (`reference_id` for Polar, `client_reference_id` or metadata for Stripe, metadata
   for Dodo and the API)
2. A visit to your return page with that payment's id (`?checkout_id=`, `?session_id=` or `?payment_id=`)
3. An earlier payment by the same customer (renewals)
4. An email you passed to `identify()`
5. Timing: used only when exactly one visitor clicked a checkout link in the 3 hours before the payment

The Journey tab shows how each payment was matched, and **Try matching again** re-runs this for older payments.

## Currencies

Totals are only correct when every amount is in one currency, so a payment in another currency is converted to the site's
currency at that day's ECB reference rate (from frankfurter.dev, with open.er-api.com as a fallback; only currency codes and a
date are sent). The amount the buyer paid is kept and shown next to the converted one. A refund of a converted payment uses
the payment's own rate, so a full refund nets to exactly zero. Changing a site's currency converts what is already there.

## Use it from AI assistants (MCP)

RevTrail is also an [MCP](https://modelcontextprotocol.io) server, so Claude, ChatGPT, Cursor and other AI tools can answer
questions like "which sources made the most money this month?" or "where do visitors drop off between /pricing and
checkout?". On the websites page, **Connect AI** has the setup for each app. The server URL is `https://YOUR-HOST/mcp`.

- **Claude (web and desktop):** Settings, Connectors, Add custom connector, paste the URL, Connect, Allow access.
- **ChatGPT:** Settings, Apps & Connectors, Advanced, turn on Developer mode, Create, paste the URL, choose OAuth.
- **Claude Code:** `claude mcp add --transport http revtrail https://YOUR-HOST/mcp`, then `/mcp` and Authenticate.
- **Cursor:** `{"mcpServers": {"revtrail": {"url": "https://YOUR-HOST/mcp"}}}` in `~/.cursor/mcp.json`.
- **Anything else:** create a personal token under Connect AI and send `Authorization: Bearer rtp_...`.

Apps connect with OAuth (dynamic client registration and PKCE): you sign in to the dashboard and approve the app. Access is
read-only. Every connected app and token is listed under Connect AI and can be disconnected at any time. Tokens are stored
only as a SHA-256 hash.

Tools: `list_sites`, `get_overview`, `get_breakdown` (by source, campaign, page, country, goal and more, sortable by revenue),
`get_realtime`, `list_customers`, `list_visitors`, `get_visitor`, `list_funnels` and `get_funnel`. They take the same periods
and filters as the dashboard. It runs in the same Worker and database; results are capped at 100 rows and each token at 150
calls per 5 minutes, so it stays inside the free plan.

## Crawler traffic

Most crawlers (GPTBot, ClaudeBot, PerplexityBot, Googlebot, Bingbot...) never run JavaScript, so the script can't see them.
To count them, report requests from your server, in the background so pages aren't slowed down:

```js
await fetch('https://YOUR-HOST/api/v1/bots', {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.REVTRAIL_SITE_API_KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ url: request.url, user_agent: request.headers.get('user-agent') || '' }),
});
```

Up to 100 reports fit in one call as `{ "hits": [...] }`. Ordinary browsers are ignored. RevTrail stores a request count per
15 minutes for each crawler and page and keeps it for about 13 months. IP addresses, query strings and full user agents are
not stored. The panel at
the bottom of the dashboard splits them into AI answers, indexing and training. Crawler names come from the user agent, which
can be faked. Details in [docs/bot-analytics.md](docs/bot-analytics.md).

## Tracking a specific post or listing

Most platforms hide which exact post sent a visitor; X shows only `t.co`, and apps such as Slack, Discord and email clients
often send no referrer at all. Tag the links you share, one tag per platform or per post:

```
https://yoursite.com/?ref=launch-tweet
https://yoursite.com/?utm_source=x&utm_medium=social&utm_campaign=launch
```

Settings has a link builder for this. For SEO, Google never shares the search keyword, but the **Entry page** for the
**Google** referrer tells you which article people found.

## Accuracy notes

- **Ad blockers** block some analytics domains. Serve RevTrail from your own domain. Payments are always recorded by the
  webhook, even when a buyer's browser blocked tracking.
- **Shared networks:** visitors behind the same IP address with the same browser version count as one visitor.
- **Bots** are filtered by user agent and the `navigator.webdriver` flag.
- **Currencies:** see [Currencies](#currencies). Dodo settlement amounts are used when they match your site's currency.

## Local development

```bash
npm install
npx wrangler d1 migrations apply revtrail --local
npx wrangler dev --port 8787 --var ADMIN_PASSWORD:change-me --var SESSION_SECRET:dev   # API on :8787
npx vite                                                                               # dashboard on :5173
npm test                 # unit tests
node scripts/smoke.mjs   # end-to-end test against the running dev server
```

## Tech

Cloudflare Workers, D1 (SQLite), Hono, React, Vite, Tailwind and Recharts. The tracker is a single dependency-free script of
about 3 KB gzipped.

## Built by Deskworthy

RevTrail is built and maintained by [Deskworthy](https://deskworthy.app?ref=github&utm_campaign=revtrail), a small studio making fast, focused
desktop apps for the Mac. We run RevTrail on our own site to see which posts and listings actually sell our apps. If it helps
you too, have a look at what we make.

## License

[MIT](LICENSE)
