import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv, Env } from './env';
import { verifyToken } from './lib/crypto';

/**
 * RevTrail has one account: the admin who knows ADMIN_PASSWORD. Sessions (the login cookie) and API
 * tokens (MCP) both act as the subject "admin".
 */
export interface User {
  id: string;
  name: string;
}

export const AUTH_COOKIE = 'rt_auth';
export const OWNER: User = { id: 'admin', name: 'Admin' };

/** The subject a session or API token acts as. */
export const subjectOf = (_env: Env, _user: User) => 'admin';

export async function userFromSubject(_env: Env, subject: string): Promise<User | null> {
  return subject === 'admin' ? OWNER : null;
}

/** The signed-in admin, from the login cookie ("admin.<expires>"), or null. */
export async function currentUser(c: Context<AppEnv>): Promise<User | null> {
  if (!c.env.SESSION_SECRET) return null;
  const value = await verifyToken(c.env.SESSION_SECRET, getCookie(c, AUTH_COOKIE));
  if (!value) return null;
  const [subject, expires] = value.split('.');
  if (!(Number(expires) > Date.now())) return null;
  return userFromSubject(c.env, subject);
}

export const requireUser = async (c: Context<AppEnv>, next: Next) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  c.set('user', user);
  await next();
};

/** Where sign-in may send people back to: only our own OAuth consent page (never another site). */
export const safeNext = (next: string | null | undefined): next is string => !!next && next.startsWith('/oauth/authorize?');
