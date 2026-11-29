import { randomId } from './crypto';

const enc = new TextEncoder();
export const SESSION_MS = 30 * 60_000;
/** How far back a visit may have started and still be continued from a same-site referrer. */
const LOOKBACK_MS = 3 * 60 * 60_000;

const saltCache = new Map<string, string>();

function monthOf(now: number) {
  return new Date(now).toISOString().slice(0, 7);
}

/**
 * The part of an IP address that identifies a connection: the whole IPv4 address, or the /64 prefix of
 * an IPv6 one. Browsers rotate the rest of an IPv6 address (privacy extensions) from one connection to
 * the next, which would otherwise turn one person into several visitors.
 */
export function ipKey(ip: string): string {
  const s = ip.trim().toLowerCase().replace(/%.*$/, '');
  if (!s.includes(':')) return s;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return mapped[1];
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

/** This month's salt, created on first use. Salts older than last month are deleted. */
async function monthSalt(db: D1Database, now: number): Promise<string> {
  const month = monthOf(now);
  const hit = saltCache.get(month);
  if (hit) return hit;
  const lastMonth = monthOf(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() - 1, 1));
  // INSERT OR IGNORE then read back in one batch, so concurrent isolates agree on one salt for the month.
  const [, , row] = await db.batch<{ salt: string }>([
    db.prepare('INSERT OR IGNORE INTO salts (month, salt) VALUES (?, ?)').bind(month, randomId(32)),
    db.prepare('DELETE FROM salts WHERE month < ?').bind(lastMonth),
    db.prepare('SELECT salt FROM salts WHERE month = ?').bind(month),
  ]);
  const salt = row.results[0]!.salt;
  saltCache.clear();
  saltCache.set(month, salt);
  return salt;
}

/**
 * The visitor's id, with nothing stored in the browser: a keyed hash of the site, IP address (IPv6 by
 * its /64 prefix) and user agent. The key changes every month, so the same person gets a new id each
 * month and the IP address itself is never stored.
 */
export async function visitorId(db: D1Database, siteId: string, ip: string, ua: string, now: number): Promise<string> {
  const salt = await monthSalt(db, now);
  const key = await crypto.subtle.importKey('raw', enc.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${siteId}|${ipKey(ip)}|${ua}`)));
  return Array.from(sig.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface VisitHints {
  /** The visit id the tracker got back for the current page (kept in page memory only). */
  sid?: string;
  /** A full page load that came from another page of the site (same-site referrer). */
  from?: { path: string; browser: string | null; os: string | null; device: string | null; country: string | null; city: string | null };
}

/**
 * The visitor and visit an event belongs to. Usually the hashed visitor and their visit from the last
 * 30 minutes, or a new visit. The IP can change mid-visit (IPv4/IPv6 alternation, VPN, mobile network),
 * which changes the hash, so two hints keep a visit together:
 * - the visit id the tracker got back for the current page, for its pings, goals and SPA pageviews;
 * - on a full page load from another page of the site, the one visit that just left that page with the
 *   same browser and location (only when exactly one matches, so two people are never merged).
 */
export async function resolveVisit(
  db: D1Database,
  siteId: string,
  hashedVid: string,
  now: number,
  hints: VisitHints = {},
): Promise<{ vid: string; sid: string; existing: boolean }> {
  const since = now - SESSION_MS;
  if (hints.sid) {
    const known = await db
      .prepare('SELECT visitor_id FROM sessions WHERE site_id = ? AND id = ? AND last_seen_at > ?')
      .bind(siteId, hints.sid, since)
      .first<{ visitor_id: string }>();
    if (known) return { vid: known.visitor_id, sid: hints.sid, existing: true };
  }

  const open = await db
    .prepare('SELECT id FROM sessions WHERE site_id = ? AND visitor_id = ? AND last_seen_at > ? ORDER BY last_seen_at DESC LIMIT 1')
    .bind(siteId, hashedVid, since)
    .first<{ id: string }>();
  if (open) return { vid: hashedVid, sid: open.id, existing: true };

  const f = hints.from;
  if (f) {
    const { results } = await db
      .prepare(
        // started_at bounds the lookup to recent visits (sessions_site_time index), so it never reads every
        // visit of the site. A visit still open but begun more than LOOKBACK_MS ago is rare enough to miss.
        `SELECT id, visitor_id FROM sessions
         WHERE site_id = ? AND started_at > ? AND exit_page = ? AND last_seen_at > ?
           AND browser IS ? AND os IS ? AND device IS ? AND country IS ? AND city IS ?
         LIMIT 2`,
      )
      .bind(siteId, now - LOOKBACK_MS, f.path, since, f.browser, f.os, f.device, f.country, f.city)
      .all<{ id: string; visitor_id: string }>();
    if (results.length === 1) return { vid: results[0].visitor_id, sid: results[0].id, existing: true };
  }
  return { vid: hashedVid, sid: randomId(12), existing: false };
}

/** For tests. */
export function resetSaltCache() {
  saltCache.clear();
}
