import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import type { Db, Queryable } from '../db/client';
import { TwiggyError } from './errors';
import { createProfile, type ProfileInput } from './profile';

const SESSION_COOKIE = 'twiggy_session';
export { SESSION_COOKIE };

function jwtSecret() {
  const s = process.env.AUTH_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'dev-only-insecure-secret-change-me');
  if (!s) throw new Error('AUTH_SECRET must be set in production');
  return new TextEncoder().encode(s);
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export async function signup(db: Db, input: { email: string; password: string; name?: string } & ProfileInput, opts: { isEval?: boolean } = {}) {
  const email = input.email.trim().toLowerCase();
  const hash = await bcrypt.hash(input.password, 10);
  return db.tx(async (q) => {
    const exists = await q.query('SELECT 1 FROM users WHERE email=$1', [email]);
    if (exists.length) throw new TwiggyError('EMAIL_TAKEN', 'An account with this email already exists.');
    const [u] = await q.query<{ id: string }>('INSERT INTO users (email,password_hash,name,is_eval) VALUES ($1,$2,$3,$4) RETURNING id', [
      email, hash, input.name ?? '', !!opts.isEval,
    ]);
    await createProfile(q, u.id, input);
    return u.id;
  });
}

export async function login(db: Db, email: string, password: string) {
  const [u] = await db.query<{ id: string; password_hash: string }>('SELECT id,password_hash FROM users WHERE email=$1', [email.trim().toLowerCase()]);
  // Always run a compare to keep timing uniform whether or not the user exists.
  const ok = await bcrypt.compare(password, u?.password_hash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
  if (!u || !ok) throw new TwiggyError('INVALID_CREDENTIALS', 'Email or password is incorrect.');
  return u.id;
}

export async function createSessionJwt(userId: string) {
  return new SignJWT({ sub: userId }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('7d').sign(jwtSecret());
}

export async function verifySessionJwt(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret(), { algorithms: ['HS256'] });
    return typeof payload.sub === 'string' && payload.aud === undefined ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Short-lived bearer that Genie (server-side) uses to call /mcp on behalf of a cookie-authenticated user. */
export async function createMcpAccessJwt(userId: string) {
  const jwt = await new SignJWT({ sub: userId }).setProtectedHeader({ alg: 'HS256' }).setAudience('twiggy-mcp').setIssuedAt().setExpirationTime('10m').sign(jwtSecret());
  return `twgjwt_${jwt}`;
}

async function verifyMcpAccessJwt(token: string) {
  try {
    const { payload } = await jwtVerify(token.slice(7), jwtSecret(), { algorithms: ['HS256'], audience: 'twiggy-mcp' });
    return typeof payload.sub === 'string' ? { userId: payload.sub, expiresAt: payload.exp ?? 0 } : null;
  } catch {
    return null;
  }
}

export async function issueApiToken(q: Queryable, userId: string, name = 'mcp', ttlDays = 30) {
  const token = 'twg_' + crypto.randomBytes(32).toString('base64url');
  await q.query(`INSERT INTO api_tokens (user_id,token_hash,prefix,name,expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' days')::interval)`, [
    userId, sha256(token), token.slice(0, 10), name, String(ttlDays),
  ]);
  return token;
}

export async function verifyApiToken(db: Db, token: string): Promise<{ userId: string; expiresAt: number } | null> {
  if (token.startsWith('twgjwt_')) return verifyMcpAccessJwt(token);
  if (!token.startsWith('twg_')) return null;
  const [row] = await db.query<{ id: string; user_id: string; expires_at: Date }>(
    'SELECT id,user_id,expires_at FROM api_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now()',
    [sha256(token)],
  );
  if (!row) return null;
  void db.query('UPDATE api_tokens SET last_used_at=now() WHERE id=$1', [row.id]).catch(() => undefined);
  return { userId: row.user_id, expiresAt: Math.floor(new Date(row.expires_at).getTime() / 1000) };
}

export async function listApiTokens(db: Db, userId: string) {
  return db.query('SELECT id,prefix,name,expires_at,last_used_at,created_at FROM api_tokens WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC', [userId]);
}

export async function revokeApiToken(db: Db, userId: string, id: string) {
  await db.query('UPDATE api_tokens SET revoked_at=now() WHERE id=$1 AND user_id=$2', [id, userId]);
}
