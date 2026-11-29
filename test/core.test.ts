import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { classify } from '../src/shared/sources';
import { belongsTo, normalizePath } from '../src/worker/collect';
import type { Env, Site } from '../src/worker/env';
import { passwordsMatch, verifyPolarWebhook, verifyStandardWebhook, verifyStripeWebhook } from '../src/worker/lib/crypto';
import { dodoProductOfLink, polarOrderPayment } from '../src/worker/payments';
import { bucketLabels, granularitiesForSpan, resolveRange, startOfDay, tzOffset } from '../src/worker/lib/time';
import { datacenterReason } from '../src/worker/lib/network';
import { isBot, parseUA } from '../src/worker/lib/ua';

describe('classify', () => {
  it('maps t.co to X / social', () => {
    expect(classify({ referrerDomain: 't.co' })).toMatchObject({ source: 'X', channel: 'Organic Social' });
  });
  it('maps Google to organic search', () => {
    expect(classify({ referrerDomain: 'google.co.in' })).toMatchObject({ source: 'Google', channel: 'Organic Search' });
  });
  it('recognises AI assistants, including utm_source=chatgpt.com', () => {
    expect(classify({ referrerDomain: null, utmSource: 'chatgpt.com' })).toMatchObject({ source: 'ChatGPT', channel: 'AI' });
  });
  it('lets ref/utm tags win over the referrer', () => {
    expect(classify({ referrerDomain: 'google.com', ref: 'producthunt' })).toMatchObject({ source: 'Product Hunt' });
    expect(classify({ referrerDomain: null, ref: 'my-newsletter-42' })).toMatchObject({ source: 'my-newsletter-42', channel: 'Referral' });
  });
  it('detects paid and email by medium', () => {
    expect(classify({ referrerDomain: 'google.com', utmMedium: 'cpc' }).channel).toBe('Paid');
    expect(classify({ referrerDomain: null, utmSource: 'buttondown', utmMedium: 'email' }).channel).toBe('Email');
  });
  it('falls back to Direct', () => {
    expect(classify({ referrerDomain: null })).toMatchObject({ source: 'Direct/None', channel: 'Direct' });
  });
  it('does not confuse mail.google.com with Google search', () => {
    expect(classify({ referrerDomain: 'mail.google.com' })).toMatchObject({ source: 'Gmail', channel: 'Email' });
  });
});

describe('user agents', () => {
  it('parses common browsers', () => {
    expect(parseUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')).toEqual({ browser: 'Mobile Safari', os: 'iOS', device: 'Mobile' });
    expect(parseUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36 Edg/129.0')).toEqual({ browser: 'Edge', os: 'Windows', device: 'Desktop' });
    expect(parseUA('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36').browser).toBe('Chrome');
  });
  it('flags bots', () => {
    expect(isBot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isBot('Mozilla/5.0 HeadlessChrome/120')).toBe(true);
    expect(isBot('')).toBe(true);
    expect(isBot('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/129 Safari/537.36')).toBe(false);
  });
});

describe('domains and paths', () => {
  it('accepts subdomains only', () => {
    expect(belongsTo('app.shipkit.dev', 'shipkit.dev')).toBe(true);
    expect(belongsTo('www.shipkit.dev', 'shipkit.dev')).toBe(true);
    expect(belongsTo('evilshipkit.dev', 'shipkit.dev')).toBe(false);
  });
  it('normalises paths', () => {
    expect(normalizePath('/pricing/')).toBe('/pricing');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('/caf%C3%A9')).toBe('/café');
  });
});

describe('time ranges', () => {
  const now = Date.UTC(2026, 9, 23, 12, 0); // 23 Oct 2026 12:00 UTC
  it('computes timezone offsets', () => {
    expect(tzOffset('Asia/Kolkata', now)).toBe(330 * 60_000);
    expect(tzOffset('UTC', now)).toBe(0);
  });
  it('starts "today" at local midnight', () => {
    const r = resolveRange({ period: 'today' }, 'Asia/Kolkata', 0, now);
    expect(r.from).toBe(Date.UTC(2026, 9, 22, 18, 30));
    expect(r.granularity).toBe('hour');
  });
  it('last 30 days covers 30 local days', () => {
    const r = resolveRange({ period: '30d' }, 'UTC', 0, now);
    expect(r.from).toBe(startOfDay(now, 'UTC') - 29 * 86_400_000);
    expect(bucketLabels(r, 0)).toHaveLength(30);
  });
  it('custom ranges include the whole last day', () => {
    const r = resolveRange({ period: 'custom', from: '2026-10-01', to: '2026-10-07' }, 'UTC', 0, now);
    expect(r.to - r.from).toBe(7 * 86_400_000);
  });
  it('weekly buckets start on Monday', () => {
    const r = resolveRange({ period: '30d', granularity: 'week' }, 'UTC', 0, now);
    for (const l of bucketLabels(r, 0)) expect(new Date(l + 'T00:00:00Z').getUTCDay()).toBe(1);
  });
  it('limits granularities to the selected time span', () => {
    const hour = 3_600_000;
    const day = 24 * hour;
    expect(granularitiesForSpan(24 * hour)).toEqual(['hour']);
    expect(granularitiesForSpan(7 * day)).toEqual(['hour', 'day']);
    expect(granularitiesForSpan(30 * day)).toEqual(['day', 'week']);
  });
  it('falls back to a sensible granularity when the query requests an invalid one', () => {
    expect(resolveRange({ period: '24h', granularity: 'day' }, 'UTC', 0, now).granularity).toBe('hour');
    expect(resolveRange({ period: '7d', granularity: 'week' }, 'UTC', 0, now).granularity).toBe('day');
    expect(resolveRange({ period: '30d', granularity: 'month' }, 'UTC', 0, now).granularity).toBe('day');
  });
  it('last 24h includes the bucket for the current, still-open hour', () => {
    // `now` is mid-hour (12:00 here lands exactly on the hour, so push it to :34 to force the point).
    const mid = now + 34 * 60_000; // 23 Oct 2026 12:34 UTC
    const r = resolveRange({ period: '24h' }, 'UTC', 0, mid);
    const labels = bucketLabels(r, 0);
    expect(labels.at(-1)).toBe('2026-10-23T12:00');
  });
  it('still excludes the next bucket when `to` lands exactly on a boundary', () => {
    const r = resolveRange({ period: 'yesterday' }, 'UTC', 0, now);
    const labels = bucketLabels(r, 0);
    expect(labels).toHaveLength(24);
    expect(labels.at(-1)).toBe('2026-10-22T23:00');
  });
});

describe('password comparison', () => {
  it('matches equal passwords and rejects different ones, any length', async () => {
    expect(await passwordsMatch('correct-horse-battery', 'correct-horse-battery')).toBe(true);
    expect(await passwordsMatch('short', 'a-lot-longer-than-that')).toBe(false);
    expect(await passwordsMatch('', '')).toBe(true);
  });
});

describe('Standard Webhooks (Dodo)', () => {
  const key = Buffer.from('super-secret-key-bytes');
  const secret = 'whsec_' + key.toString('base64');
  const body = '{"type":"payment.succeeded"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', key).update(`msg_1.${ts}.${body}`).digest('base64');
  it('accepts a valid signature (also among several)', async () => {
    expect(await verifyStandardWebhook(secret, { id: 'msg_1', timestamp: ts, signature: `v1,${sig}` }, body)).toBe(true);
    expect(await verifyStandardWebhook(secret, { id: 'msg_1', timestamp: ts, signature: `v1,old v1,${sig}` }, body)).toBe(true);
  });
  it('rejects tampering and stale timestamps', async () => {
    expect(await verifyStandardWebhook(secret, { id: 'msg_1', timestamp: ts, signature: `v1,${sig}` }, body + ' ')).toBe(false);
    expect(await verifyStandardWebhook(secret, { id: 'msg_1', timestamp: String(Number(ts) - 3600), signature: `v1,${sig}` }, body)).toBe(false);
  });
  it('uses the complete Polar legacy secret and only accepts version 1 signatures', async () => {
    const legacySignature = createHmac('sha256', secret).update(`msg_1.${ts}.${body}`).digest('base64');
    const headers = { id: 'msg_1', timestamp: ts, signature: `v1,${legacySignature}` };
    expect(await verifyStandardWebhook(secret, headers, body)).toBe(false);
    expect(await verifyStandardWebhook(secret, headers, body, Date.now(), true)).toBe(true);
    expect(await verifyStandardWebhook(secret, { ...headers, signature: `v2,${legacySignature}` }, body, Date.now(), true)).toBe(false);
  });
});

describe('verifyPolarWebhook', () => {
  const body = '{"type":"order.paid"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sign = (key: Buffer) => createHmac('sha256', key).update(`msg_1.${ts}.${body}`).digest('base64');
  it('accepts a Standard Webhooks secret (made from 8 September 2026)', async () => {
    const secret = 'whsec_' + Buffer.from('new-polar-key').toString('base64');
    const sig = sign(Buffer.from('new-polar-key'));
    expect(await verifyPolarWebhook(secret, { id: 'msg_1', timestamp: ts, signature: `v1,${sig}` }, body)).toBe(true);
  });
  it('accepts an older secret, keyed by the whole whsec_ string', async () => {
    const secret = 'whsec_legacyPolarSecret';
    const sig = sign(Buffer.from(secret));
    expect(await verifyPolarWebhook(secret, { id: 'msg_1', timestamp: ts, signature: `v1,${sig}` }, body)).toBe(true);
  });
  it('rejects a wrong secret', async () => {
    const sig = sign(Buffer.from('someone-else'));
    expect(await verifyPolarWebhook('whsec_legacyPolarSecret', { id: 'msg_1', timestamp: ts, signature: `v1,${sig}` }, body)).toBe(false);
  });
});

describe('directories and chat apps', () => {
  it('names the listings and chat apps Deskworthy links from', () => {
    expect(classify({ referrerDomain: null, ref: 'fazier' })).toMatchObject({ source: 'Fazier', channel: 'Referral' });
    expect(classify({ referrerDomain: 'alternativeto.net' })).toMatchObject({ source: 'AlternativeTo' });
    expect(classify({ referrerDomain: null, ref: 'discord' })).toMatchObject({ source: 'Discord', channel: 'Organic Social' });
  });
});

describe('polarOrderPayment', () => {
  const site = { id: 's1', currency: 'USD' } as Site;
  it('counts revenue without tax and reads the visitor from reference_id', () => {
    const p = polarOrderPayment(
      {
        id: 'ord_1',
        created_at: '2026-10-23T20:53:10Z',
        total_amount: 2688,
        tax_amount: 188,
        net_amount: 2500,
        currency: 'usd',
        billing_reason: 'purchase',
        customer_id: 'cus_1',
        customer: { email: 'Jane@Acme.com', name: 'Jane' },
        checkout_id: 'CHK_1',
        metadata: { sku: 'all_apps', reference_id: 'v123' },
      },
      site,
    );
    expect(p).toMatchObject({ id: 'ord_1', amount: 2500, visitorId: 'v123', email: 'jane@acme.com', checkoutId: 'chk_1', renewal: false });
    expect(p.ts).toBe(Date.parse('2026-10-23T20:53:10Z'));
  });
  it('falls back to total minus tax and spots renewals', () => {
    const p = polarOrderPayment({ id: 'ord_2', total_amount: 1200, tax_amount: 200, billing_reason: 'subscription_cycle' }, site);
    expect(p).toMatchObject({ amount: 1000, currency: 'USD', visitorId: null, renewal: true });
  });
});

describe('stripe webhooks', () => {
  const secret = 'whsec_test_secret';
  const body = '{"type":"checkout.session.completed"}';
  const now = 1_790_000_000_000;
  const t = String(now / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  it('accepts a valid signature, also among several v1 values', async () => {
    expect(await verifyStripeWebhook(secret, `t=${t},v1=${sig}`, body, now)).toBe(true);
    expect(await verifyStripeWebhook(secret, `t=${t},v1=deadbeef,v1=${sig}`, body, now)).toBe(true);
  });
  it('rejects tampering, a missing header and stale timestamps', async () => {
    expect(await verifyStripeWebhook(secret, `t=${t},v1=${sig}`, body + ' ', now)).toBe(false);
    expect(await verifyStripeWebhook(secret, null, body, now)).toBe(false);
    expect(await verifyStripeWebhook(secret, `t=${t},v1=${sig}`, body, now + 10 * 60_000)).toBe(false);
  });
});

describe('dodo products', () => {
  it('reads the product of a checkout link', () => {
    expect(dodoProductOfLink('https://checkout.dodopayments.com/buy/pdt_abc123?quantity=1')).toBe('pdt_abc123');
    expect(dodoProductOfLink('https://polar.sh/checkout/x')).toBeNull();
  });
});

describe('datacenter traffic', () => {
  it('flags hosting providers by ASN or name', () => {
    expect(datacenterReason(16509, 'Amazon.com, Inc.')).toMatch(/^datacenter: AS16509/);
    expect(datacenterReason(45090, 'Tencent Building, Kejizhongyi Avenue')).not.toBeNull();
    expect(datacenterReason(99999, 'Hetzner Online GmbH')).not.toBeNull();
    expect(datacenterReason('15169', 'Google LLC')).not.toBeNull();
  });
  it('leaves homes, offices, mobile networks and relays alone', () => {
    expect(datacenterReason(3320, 'Deutsche Telekom AG')).toBeNull();
    expect(datacenterReason(16591, 'Google Fiber Inc.')).toBeNull();
    expect(datacenterReason(13335, 'Cloudflare, Inc.')).toBeNull();
    expect(datacenterReason(36183, 'Akamai Technologies, Inc.')).toBeNull();
    expect(datacenterReason(undefined, undefined)).toBeNull();
  });
});
