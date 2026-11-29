import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { ipKey, resetSaltCache, resolveVisit, visitorId } from '../src/worker/lib/visitor';

/** The real schema in an in-memory SQLite, behind a minimal D1 stand-in. Needs Node 22.5+. */
function d1(): { db: DatabaseSync; d1: D1Database } {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql: string, params: any[] = []) => ({
    bind: (...p: any[]) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => ({ results: db.prepare(sql).all(...params) }),
    _all: () => ({ results: db.prepare(sql).all(...params) }),
  });
  return { db, d1: { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) } as unknown as D1Database };
}

const SITE = 'site1';
const UA = 'Mozilla/5.0 (Macintosh) Safari/605.1.15';
const NOW = Date.UTC(2026, 10, 30, 12);

function addSession(db: DatabaseSync, s: { id: string; vid: string; started: number; seen: number; exit?: string; country?: string; city?: string }) {
  db.prepare(
    `INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, entry_page, exit_page, source, channel, browser, os, device, country, city)
     VALUES (?, ?, ?, ?, ?, '/', ?, 'Direct', 'Direct', 'Safari', 'macOS', 'Desktop', ?, ?)`,
  ).run(SITE, s.id, s.vid, s.started, s.seen, s.exit ?? '/', s.country ?? 'PK', s.city ?? 'Lahore');
}

const from = (path: string) => ({ path, browser: 'Safari', os: 'macOS', device: 'Desktop', country: 'PK', city: 'Lahore' });

beforeEach(() => resetSaltCache());

describe('ipKey', () => {
  it('keeps IPv4 whole and shortens IPv6 to its /64 prefix', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('2001:db8:abcd:12:1111:2222:3333:4444')).toBe('2001:db8:abcd:12::/64');
    expect(ipKey('2001:DB8:abcd:12::9')).toBe('2001:db8:abcd:12::/64');
    expect(ipKey('::ffff:198.51.100.4')).toBe('198.51.100.4');
    expect(ipKey('fe80::1%en0')).toBe('fe80:0:0:0::/64');
  });
});

describe('visitorId', () => {
  it('stays the same across IPv6 privacy addresses and for the whole month', async () => {
    const { d1: db } = d1();
    const a = await visitorId(db, SITE, '2001:db8:abcd:12:aaaa::1', UA, NOW);
    const b = await visitorId(db, SITE, '2001:db8:abcd:12:bbbb::2', UA, NOW - 20 * 86_400_000);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toBe(a);
  });

  it('changes with the month, the site, the network and the browser', async () => {
    const { d1: db } = d1();
    const base = await visitorId(db, SITE, '203.0.113.7', UA, NOW);
    expect(await visitorId(db, SITE, '203.0.113.7', UA, Date.UTC(2026, 11, 2))).not.toBe(base);
    expect(await visitorId(db, 'site2', '203.0.113.7', UA, NOW)).not.toBe(base);
    expect(await visitorId(db, SITE, '203.0.113.8', UA, NOW)).not.toBe(base);
    expect(await visitorId(db, SITE, '203.0.113.7', UA + ' x', NOW)).not.toBe(base);
  });

  it('keeps one salt per month and drops those older than last month', async () => {
    const { db, d1: d } = d1();
    await visitorId(d, SITE, '203.0.113.7', UA, Date.UTC(2026, 8, 5));
    resetSaltCache();
    await visitorId(d, SITE, '203.0.113.7', UA, Date.UTC(2026, 9, 5));
    resetSaltCache();
    await visitorId(d, SITE, '203.0.113.7', UA, Date.UTC(2026, 10, 5));
    expect(db.prepare('SELECT month FROM salts ORDER BY month').all().map((r) => r.month)).toEqual(['2026-10', '2026-11']);
  });
});

describe('resolveVisit', () => {
  it("continues the visitor's open visit, or starts a new one", async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'open1', vid: 'v1', started: NOW - 600_000, seen: NOW - 60_000 });
    addSession(db, { id: 'old1', vid: 'v2', started: NOW - 7_200_000, seen: NOW - 3_600_000 });
    expect(await resolveVisit(d, SITE, 'v1', NOW)).toEqual({ vid: 'v1', sid: 'open1', existing: true });
    const fresh = await resolveVisit(d, SITE, 'v2', NOW);
    expect(fresh).toMatchObject({ vid: 'v2', existing: false });
    expect(fresh.sid).not.toBe('old1');
  });

  it('keeps the visit the tracker named when the IP changed mid-visit', async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'sess1', vid: 'vOld', started: NOW - 600_000, seen: NOW - 60_000 });
    expect(await resolveVisit(d, SITE, 'vNewHash', NOW, { sid: 'sess1' })).toEqual({ vid: 'vOld', sid: 'sess1', existing: true });
  });

  it('ignores a named visit that has ended or belongs to another site', async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'ended', vid: 'vOld', started: NOW - 7_200_000, seen: NOW - 3_600_000 });
    const r = await resolveVisit(d, SITE, 'vNew', NOW, { sid: 'ended' });
    expect(r).toMatchObject({ vid: 'vNew', existing: false });
    expect(await resolveVisit(d, 'site2', 'vNew', NOW, { sid: 'ended' })).toMatchObject({ vid: 'vNew', existing: false });
  });

  it('continues the one visit that just left the referring page', async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'onPricing', vid: 'vOld', started: NOW - 600_000, seen: NOW - 30_000, exit: '/pricing' });
    expect(await resolveVisit(d, SITE, 'vNew', NOW, { from: from('/pricing') })).toEqual({ vid: 'vOld', sid: 'onPricing', existing: true });
  });

  it('never merges two people: two candidates, or another city, start a new visit', async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'a', vid: 'vA', started: NOW - 600_000, seen: NOW - 30_000, exit: '/pricing' });
    addSession(db, { id: 'b', vid: 'vB', started: NOW - 500_000, seen: NOW - 20_000, exit: '/pricing' });
    expect(await resolveVisit(d, SITE, 'vNew', NOW, { from: from('/pricing') })).toMatchObject({ vid: 'vNew', existing: false });
    addSession(db, { id: 'c', vid: 'vC', started: NOW - 600_000, seen: NOW - 30_000, exit: '/docs', city: 'Karachi' });
    expect(await resolveVisit(d, SITE, 'vNew', NOW, { from: from('/docs') })).toMatchObject({ vid: 'vNew', existing: false });
  });

  it('only looks at visits that started in the last 3 hours', async () => {
    const { db, d1: d } = d1();
    addSession(db, { id: 'long', vid: 'vOld', started: NOW - 4 * 3_600_000, seen: NOW - 30_000, exit: '/pricing' });
    expect(await resolveVisit(d, SITE, 'vNew', NOW, { from: from('/pricing') })).toMatchObject({ vid: 'vNew', existing: false });
  });
});
